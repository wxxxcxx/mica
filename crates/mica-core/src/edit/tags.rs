//! Vault-wide tag operations: rename, merge and delete across frontmatter and
//! inline `#tag` occurrences.

use std::cmp::Reverse;
use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{NoteId, ParsedNote, TagOccurrence};
use crate::parse::parse_note;
use crate::query::strip_tag_prefix;
use crate::store::{NoteWrite, VaultStore};

use super::frontmatter::{FrontmatterPatch, update_frontmatter};
use super::index_warning;

/// Per-note summary of planned or applied tag edits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagEditSummary {
    pub note_id: NoteId,
    pub frontmatter_changed: bool,
    pub inline_edits: usize,
}

/// Dry-run plan for a vault-wide tag operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagOpPlan {
    pub op: String,
    pub from: Vec<String>,
    pub to: Option<String>,
    pub affected_notes: Vec<TagEditSummary>,
}

/// Outcome of executing a vault-wide tag operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagOpReport {
    pub op: String,
    pub from: Vec<String>,
    pub to: Option<String>,
    pub updated_notes: Vec<NoteId>,
    pub frontmatter_updates: usize,
    pub inline_updates: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
}

/// Validate and normalize a tag name, stripping whitespace and an optional
/// leading `#` while preserving case.
pub fn normalize_tag_name(raw: &str) -> Result<String, MicaError> {
    let tag = strip_tag_prefix(raw);
    if tag.is_empty() {
        return Err(MicaError::InvalidOperation(
            "tag name must not be empty".to_string(),
        ));
    }
    if tag.starts_with('/') || tag.ends_with('/') {
        return Err(MicaError::InvalidOperation(format!(
            "tag must not start or end with '/': {tag}"
        )));
    }
    if tag.chars().all(|ch| ch.is_numeric()) {
        return Err(MicaError::InvalidOperation(format!(
            "tag must not be all digits: {tag}"
        )));
    }
    if let Some(bad) = tag
        .chars()
        .find(|ch| !(ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/')))
    {
        return Err(MicaError::InvalidOperation(format!(
            "tag contains invalid character '{bad}': {tag}"
        )));
    }
    Ok(tag.to_string())
}

struct OpSpec {
    op: &'static str,
    sources: Vec<String>,
    target: Option<String>,
}

impl OpSpec {
    fn new(op: &'static str, sources: Vec<String>, target: Option<String>) -> Self {
        Self {
            op,
            sources,
            target,
        }
    }

    fn contains_source(&self, tag: &str) -> bool {
        self.sources.iter().any(|source| source == tag)
    }
}

struct PendingTagWrite {
    id: NoteId,
    content: String,
    expected_hash: Option<String>,
    summary: TagEditSummary,
}

/// Compute what renaming `from` to `to` would rewrite without touching disk.
pub fn plan_rename_tag(
    index: &VaultIndex,
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<TagOpPlan, MicaError> {
    let from = normalize_tag_name(from)?;
    let to = normalize_tag_name(to)?;
    let spec = OpSpec::new("rename", vec![from], Some(to));
    plan_op(index, store, &spec)
}

/// Execute a vault-wide tag rename across frontmatter and inline `#tag` occurrences.
pub fn rename_tag(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    from: &str,
    to: &str,
) -> Result<TagOpReport, MicaError> {
    let from = normalize_tag_name(from)?;
    let to = normalize_tag_name(to)?;
    let spec = OpSpec::new("rename", vec![from], Some(to));
    execute_op(store, index, config, &spec)
}

/// Compute what merging `sources` into `target` would rewrite without touching disk.
pub fn plan_merge_tags(
    index: &VaultIndex,
    store: &VaultStore,
    sources: &[String],
    target: &str,
) -> Result<TagOpPlan, MicaError> {
    let spec = merge_spec(sources, target)?;
    plan_op(index, store, &spec)
}

/// Execute a vault-wide merge of `sources` into `target`.
pub fn merge_tags(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    sources: &[String],
    target: &str,
) -> Result<TagOpReport, MicaError> {
    let spec = merge_spec(sources, target)?;
    execute_op(store, index, config, &spec)
}

/// Compute what deleting `tag` would rewrite without touching disk.
pub fn plan_delete_tag(
    index: &VaultIndex,
    store: &VaultStore,
    tag: &str,
) -> Result<TagOpPlan, MicaError> {
    let tag = normalize_tag_name(tag)?;
    let spec = OpSpec::new("delete", vec![tag], None);
    plan_op(index, store, &spec)
}

/// Execute a vault-wide tag deletion across frontmatter and inline `#tag` occurrences.
pub fn delete_tag(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    tag: &str,
) -> Result<TagOpReport, MicaError> {
    let tag = normalize_tag_name(tag)?;
    let spec = OpSpec::new("delete", vec![tag], None);
    execute_op(store, index, config, &spec)
}

fn merge_spec(sources: &[String], target: &str) -> Result<OpSpec, MicaError> {
    if sources.is_empty() {
        return Err(MicaError::InvalidOperation(
            "merge requires at least one source tag".to_string(),
        ));
    }
    let mut normalized = Vec::with_capacity(sources.len());
    for source in sources {
        let source = normalize_tag_name(source)?;
        if !normalized.contains(&source) {
            normalized.push(source);
        }
    }
    let target = normalize_tag_name(target)?;
    Ok(OpSpec::new("merge", normalized, Some(target)))
}

fn candidate_ids(index: &VaultIndex, spec: &OpSpec) -> BTreeSet<NoteId> {
    let mut ids = BTreeSet::new();
    for source in &spec.sources {
        if let Some(note_ids) = index.tags().get(source) {
            ids.extend(note_ids.iter().cloned());
        }
    }
    ids
}

fn classify<'a>(parsed: &'a ParsedNote, spec: &OpSpec) -> (Vec<String>, Vec<&'a TagOccurrence>) {
    let matched_frontmatter = parsed
        .frontmatter
        .tags
        .iter()
        .filter(|tag| spec.contains_source(tag))
        .cloned()
        .collect();
    let inline = parsed
        .tags
        .iter()
        .filter(|occ| spec.contains_source(&occ.tag))
        .collect();
    (matched_frontmatter, inline)
}

fn plan_op(index: &VaultIndex, store: &VaultStore, spec: &OpSpec) -> Result<TagOpPlan, MicaError> {
    let mut affected_notes = Vec::new();
    for id in candidate_ids(index, spec) {
        let content = store.read_existing_note(&id)?;
        let parsed = parse_note(id.clone(), &content, None);
        let (matched_frontmatter, inline) = classify(&parsed, spec);
        let frontmatter_changed = !matched_frontmatter.is_empty();
        let inline_edits = inline.len();
        if frontmatter_changed || inline_edits > 0 {
            affected_notes.push(TagEditSummary {
                note_id: id,
                frontmatter_changed,
                inline_edits,
            });
        }
    }
    Ok(TagOpPlan {
        op: spec.op.to_string(),
        from: spec.sources.clone(),
        to: spec.target.clone(),
        affected_notes,
    })
}

fn execute_op(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    spec: &OpSpec,
) -> Result<TagOpReport, MicaError> {
    let _lock = store.lock_writes()?;
    index.sync(store)?;
    let mut pending = Vec::new();
    for id in candidate_ids(index, spec) {
        let content = store.read_existing_note(&id)?;
        let expected_hash = Some(VaultStore::hash_content(&content));
        let parsed = parse_note(id.clone(), &content, None);
        let (matched_frontmatter, inline) = classify(&parsed, spec);
        let frontmatter_changed = !matched_frontmatter.is_empty();
        let inline_edits = inline.len();
        if !frontmatter_changed && inline_edits == 0 {
            continue;
        }
        let after_inline = apply_inline_edits(&content, &inline, spec.target.as_deref());
        let updated = if frontmatter_changed {
            let patch = FrontmatterPatch {
                remove_tags: matched_frontmatter,
                add_tags: spec.target.iter().cloned().collect(),
                ..FrontmatterPatch::default()
            };
            update_frontmatter(&id, &after_inline, &patch, config.frontmatter_format)?
        } else {
            after_inline
        };
        pending.push(PendingTagWrite {
            id: id.clone(),
            content: updated,
            expected_hash,
            summary: TagEditSummary {
                note_id: id,
                frontmatter_changed,
                inline_edits,
            },
        });
    }

    let mut updated_notes = Vec::with_capacity(pending.len());
    let mut frontmatter_updates = 0usize;
    let mut inline_updates = 0usize;
    for write in &pending {
        if write.summary.frontmatter_changed {
            frontmatter_updates += 1;
        }
        inline_updates += write.summary.inline_edits;
        updated_notes.push(write.id.clone());
    }
    let writes: Vec<NoteWrite> = pending
        .into_iter()
        .map(|write| NoteWrite {
            id: write.id,
            content: write.content,
            create_only: false,
            expected_hash: write.expected_hash,
        })
        .collect();
    store.commit_transaction(None, writes)?;
    let index_warning = index.sync(store).err().map(|err| index_warning(&err));
    Ok(TagOpReport {
        op: spec.op.to_string(),
        from: spec.sources.clone(),
        to: spec.target.clone(),
        updated_notes,
        frontmatter_updates,
        inline_updates,
        index_warning,
    })
}

fn apply_inline_edits(
    content: &str,
    occurrences: &[&TagOccurrence],
    target: Option<&str>,
) -> String {
    let mut sorted: Vec<&TagOccurrence> = occurrences.to_vec();
    sorted.sort_by_key(|occ| Reverse(occ.span.start));
    let mut out = content.to_string();
    for occurrence in sorted {
        match target {
            Some(target) => {
                let replacement = format!("#{target}");
                out.replace_range(occurrence.span.start..occurrence.span.end, &replacement);
            }
            None => {
                let (start, end) = deletion_range(&out, occurrence.span.start, occurrence.span.end);
                out.replace_range(start..end, "");
            }
        }
    }
    out
}

fn deletion_range(content: &str, start: usize, end: usize) -> (usize, usize) {
    let before = &content[..start];
    let after = &content[end..];
    let drop_after = before.ends_with(' ') && after.starts_with(' ');
    let after_rest = if drop_after { &after[1..] } else { after };
    let line_end =
        after_rest.is_empty() || after_rest.starts_with('\n') || after_rest.starts_with('\r');
    let drop_before = before.ends_with(' ') && line_end;
    let new_start = if drop_before { start - 1 } else { start };
    let new_end = if drop_after { end + 1 } else { end };
    (new_start, new_end)
}
