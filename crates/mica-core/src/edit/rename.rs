//! Safe rename planning and execution with ambiguity refusal and link rewriting.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::audit::{AmbiguousLink, audit_vault};
use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId, Span, is_http_cover_url, is_preset_cover};
use crate::parse::extract_frontmatter;
use crate::query::{NoteFilter, OutgoingLink, list_notes, outgoing_links};
use crate::resolve::{LinkResolution, strip_md_suffix};
use crate::store::{MoveOp, NoteWrite, VaultStore};

use super::body::{link_span_matches, rewrite_link_span};
use super::frontmatter::{FrontmatterPatch, update_cover_path, update_frontmatter};
use super::index_warning;

/// One link occurrence scheduled for target rewriting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedLinkEdit {
    pub source_id: NoteId,
    pub kind: LinkKind,
    pub span: Span,
    pub old_target: String,
    pub new_target: String,
}

/// Dry-run plan for renaming a note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenamePlan {
    pub from: NoteId,
    pub to: NoteId,
    pub link_edits: Vec<PlannedLinkEdit>,
    pub ambiguous_blockers: Vec<AmbiguousLink>,
}

/// Outcome of executing a rename.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenameReport {
    pub from: NoteId,
    pub to: NoteId,
    pub rewritten_links: usize,
    pub updated_notes: Vec<NoteId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
}

struct PendingWrite {
    id: NoteId,
    content: String,
    expected_hash: Option<String>,
}

pub(super) fn validate_non_overlapping(edits: &[PlannedLinkEdit]) -> Result<(), MicaError> {
    for pair in edits.windows(2) {
        if pair[1].span.end > pair[0].span.start {
            return Err(MicaError::InvalidOperation(format!(
                "span edits overlap at {}..{}",
                pair[1].span.end, pair[0].span.start
            )));
        }
    }
    Ok(())
}

/// Compute what renaming `from` to `to` would rewrite without touching disk.
pub fn plan_rename(
    index: &VaultIndex,
    store: &VaultStore,
    from: &NoteId,
    to: &NoteId,
) -> Result<RenamePlan, MicaError> {
    validate_endpoints(store, from, to)?;

    let report = audit_vault(index, store)?;
    let ambiguous_blockers: Vec<AmbiguousLink> = report
        .ambiguous_links
        .into_iter()
        .filter(|link| link.candidates.contains(from))
        .collect();

    let note_ids: BTreeSet<NoteId> = list_notes(index, &NoteFilter::default())?
        .into_iter()
        .map(|summary| summary.id)
        .collect();
    let stem_unique = stem_is_unique_after_rename(&note_ids, from, to);

    let mut link_edits = Vec::new();
    plan_incoming_edits(index, from, to, stem_unique, &note_ids, &mut link_edits)?;
    if from.parent_dir() != to.parent_dir() {
        plan_moved_outgoing_edits(index, from, to, &mut link_edits)?;
    }
    link_edits.sort_by(|left, right| {
        left.source_id
            .cmp(&right.source_id)
            .then_with(|| left.span.start.cmp(&right.span.start))
    });
    Ok(RenamePlan {
        from: from.clone(),
        to: to.clone(),
        link_edits,
        ambiguous_blockers,
    })
}

/// Execute a rename: refuse ambiguity, rewrite links in memory, move and write atomically.
pub fn rename_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    from: &NoteId,
    to: &NoteId,
) -> Result<RenameReport, MicaError> {
    rename_note_with_patch(store, index, from, to, None)
}

/// Rename a note and optionally patch the moved note's frontmatter in the same transaction.
pub(crate) fn rename_note_with_patch(
    store: &VaultStore,
    index: &mut VaultIndex,
    from: &NoteId,
    to: &NoteId,
    target_patch: Option<(&VaultConfig, &FrontmatterPatch)>,
) -> Result<RenameReport, MicaError> {
    let _lock = store.lock_writes()?;
    index.sync(store)?;
    let plan = plan_rename(index, store, from, to)?;
    if !plan.ambiguous_blockers.is_empty() {
        return Err(MicaError::AmbiguousRename {
            from: from.clone(),
            blockers: plan.ambiguous_blockers,
        });
    }
    let rewritten_links = plan.link_edits.len();
    let mut grouped: BTreeMap<NoteId, Vec<PlannedLinkEdit>> = BTreeMap::new();
    for edit in plan.link_edits {
        grouped
            .entry(edit.source_id.clone())
            .or_default()
            .push(edit);
    }
    let moved_cover = {
        let content = store.read_existing_note(from)?;
        cover_rewrite_for_move(store, from, to, &content)?
    };
    if target_patch.is_some() || moved_cover.is_some() {
        grouped.entry(from.clone()).or_default();
    }
    let mut pending: Vec<PendingWrite> = Vec::new();
    for (source_id, mut edits) in grouped {
        let content = store.read_existing_note(&source_id)?;
        let expected_hash = Some(VaultStore::hash_content(&content));
        edits.sort_by_key(|edit| Reverse(edit.span.start));
        validate_non_overlapping(&edits)?;
        validate_planned_edits(&content, &edits)?;
        let mut updated = content;
        for edit in edits {
            updated = rewrite_link_span(&updated, edit.span, edit.kind, &edit.new_target)?;
        }
        let source_is_moved = &source_id == from;
        if source_is_moved && let Some(new_cover) = &moved_cover {
            updated = update_cover_path(to, &updated, new_cover.clone())?;
        }
        let target_id = if source_is_moved {
            to.clone()
        } else {
            source_id
        };
        if &target_id == to
            && let Some((config, patch)) = target_patch
        {
            updated = update_frontmatter(&target_id, &updated, patch, config.frontmatter_format)?;
        }
        pending.push(PendingWrite {
            id: target_id,
            content: updated,
            expected_hash,
        });
    }
    let updated_notes: Vec<NoteId> = pending
        .iter()
        .map(|write| write.id.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let writes: Vec<NoteWrite> = pending
        .into_iter()
        .map(|write| NoteWrite {
            id: write.id,
            content: write.content,
            create_only: false,
            expected_hash: write.expected_hash,
        })
        .collect();
    let move_op = MoveOp::Note {
        from: from.clone(),
        to: to.clone(),
    };
    store.commit_transaction(Some(&move_op), writes)?;
    let index_warning = index.sync(store).err().map(|err| index_warning(&err));
    Ok(RenameReport {
        from: from.clone(),
        to: to.clone(),
        rewritten_links,
        updated_notes,
        index_warning,
    })
}

/// Abort when a stale index span no longer matches the current file content.
pub(super) fn validate_planned_edits(
    content: &str,
    edits: &[PlannedLinkEdit],
) -> Result<(), MicaError> {
    for edit in edits {
        if !link_span_matches(content, edit.span, edit.kind, &edit.old_target) {
            return Err(MicaError::InvalidOperation(format!(
                "stale link span {}..{} in {}: expected target '{}'",
                edit.span.start,
                edit.span.end,
                edit.source_id.as_str(),
                edit.old_target
            )));
        }
    }
    Ok(())
}

fn validate_endpoints(store: &VaultStore, from: &NoteId, to: &NoteId) -> Result<(), MicaError> {
    if from == to {
        return Err(MicaError::InvalidOperation(
            "rename source and destination must differ".to_string(),
        ));
    }
    let from_path = store.resolve_write_path(from)?;
    let to_path = store.resolve_write_path(to)?;
    if !from_path.is_file() {
        return Err(MicaError::NoteNotFound(from.clone()));
    }
    if to_path.exists() {
        return Err(MicaError::NoteAlreadyExists(to.clone()));
    }
    Ok(())
}

fn stem_is_unique_after_rename(note_ids: &BTreeSet<NoteId>, from: &NoteId, to: &NoteId) -> bool {
    let target_stem = to.stem().to_lowercase();
    let count = note_ids
        .iter()
        .map(|id| if id == from { to } else { id })
        .filter(|id| id.stem().to_lowercase() == target_stem)
        .count();
    count == 1
}

fn plan_incoming_edits(
    index: &VaultIndex,
    from: &NoteId,
    to: &NoteId,
    stem_unique: bool,
    note_ids: &BTreeSet<NoteId>,
    link_edits: &mut Vec<PlannedLinkEdit>,
) -> Result<(), MicaError> {
    for source_id in note_ids {
        let effective_dir = if source_id == from {
            to.parent_dir()
        } else {
            source_id.parent_dir()
        };
        for link in outgoing_links(index, source_id)? {
            let Some(target) = resolved_target(&link) else {
                continue;
            };
            if target != from {
                continue;
            }
            let new_target = match link.kind {
                LinkKind::Markdown => relative_link(effective_dir, to.as_str()),
                LinkKind::Wiki => wiki_target(&link.raw_target, to, stem_unique),
            };
            push_edit(link_edits, source_id, link, new_target);
        }
    }
    Ok(())
}

fn plan_moved_outgoing_edits(
    index: &VaultIndex,
    from: &NoteId,
    to: &NoteId,
    link_edits: &mut Vec<PlannedLinkEdit>,
) -> Result<(), MicaError> {
    for link in outgoing_links(index, from)? {
        if link.kind != LinkKind::Markdown {
            continue;
        }
        let Some(target) = resolved_target(&link) else {
            continue;
        };
        if target == from {
            continue;
        }
        let new_target = relative_link(to.parent_dir(), target.as_str());
        push_edit(link_edits, from, link, new_target);
    }
    Ok(())
}

fn resolved_target(link: &OutgoingLink) -> Option<&NoteId> {
    match &link.resolution {
        LinkResolution::Resolved { target, .. } => Some(target),
        _ => None,
    }
}

fn push_edit(
    link_edits: &mut Vec<PlannedLinkEdit>,
    source_id: &NoteId,
    link: OutgoingLink,
    new_target: String,
) {
    if new_target == link.raw_target {
        return;
    }
    link_edits.push(PlannedLinkEdit {
        source_id: source_id.clone(),
        kind: link.kind,
        span: link.span,
        old_target: link.raw_target,
        new_target,
    });
}

pub(super) fn wiki_target(raw: &str, to: &NoteId, stem_unique: bool) -> String {
    let had_md = strip_md_suffix(raw).len() != raw.len();
    let full = if had_md {
        to.as_str().to_string()
    } else {
        strip_md_suffix(to.as_str()).to_string()
    };
    let short = if had_md {
        format!("{}.md", to.stem())
    } else {
        to.stem().to_string()
    };
    if raw.contains('/') || !stem_unique {
        full
    } else {
        short
    }
}

/// Compute a vault-relative link from `from_dir` to `target` using `../` hops.
pub(super) fn relative_link(from_dir: &str, target: &str) -> String {
    let from_segments: Vec<&str> = from_dir
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let target_segments: Vec<&str> = target.split('/').filter(|part| !part.is_empty()).collect();
    let mut common = 0;
    while common < from_segments.len()
        && common < target_segments.len()
        && from_segments[common] == target_segments[common]
    {
        common += 1;
    }
    let mut parts: Vec<&str> = vec![".."; from_segments.len().saturating_sub(common)];
    parts.extend(&target_segments[common..]);
    if parts.is_empty() {
        target.to_string()
    } else {
        parts.join("/")
    }
}

/// Compute a rewritten relative cover path when a note moves, or None if unchanged/external.
pub(super) fn cover_rewrite_for_move(
    store: &VaultStore,
    old_id: &NoteId,
    new_id: &NoteId,
    content: &str,
) -> Result<Option<String>, MicaError> {
    let extraction = extract_frontmatter(content);
    let Some(cover) = extraction
        .frontmatter
        .cover
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    if is_http_cover_url(cover) || is_preset_cover(cover) {
        return Ok(None);
    }
    let asset_rel = resolve_cover_asset_rel(store, old_id.parent_dir(), cover);
    let new_cover = relative_link(new_id.parent_dir(), &asset_rel);
    if new_cover == cover {
        Ok(None)
    } else {
        Ok(Some(new_cover))
    }
}

fn resolve_cover_asset_rel(store: &VaultStore, old_dir: &str, cover: &str) -> String {
    if old_dir.is_empty() {
        return join_lexical("", cover);
    }
    if store.root().join(old_dir).join(cover).is_file() {
        join_lexical(old_dir, cover)
    } else if store.root().join(cover).is_file() {
        join_lexical("", cover)
    } else {
        join_lexical(old_dir, cover)
    }
}

fn join_lexical(dir: &str, rel: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for segment in dir.split('/').chain(rel.split('/')) {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}
