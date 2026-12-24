//! Safe rename planning and execution with ambiguity refusal and link rewriting.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::audit::{AmbiguousLink, audit_vault};
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId, Span};
use crate::query::{NoteFilter, list_notes, outgoing_links};
use crate::resolve::LinkResolution;
use crate::store::VaultStore;

use super::body::rewrite_link_span;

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
    let mut pending: Vec<(NoteId, String)> = Vec::new();
    for (source_id, mut edits) in grouped {
        let (content, _) = store.read_note(&source_id)?;
        edits.sort_by_key(|edit| Reverse(edit.span.start));
        let mut updated = content;
        for edit in edits {
            updated = rewrite_link_span(&updated, edit.span, edit.kind, &edit.new_target)?;
        }
        let write_id = if &source_id == from {
            to.clone()
        } else {
            source_id
        };
        pending.push((write_id, updated));
    }

    store.move_note(from, to)?;
    let mut updated_notes = BTreeSet::new();
    for (write_id, content) in &pending {
        store.write_note_atomic(write_id, content)?;
        updated_notes.insert(write_id.clone());
    }
    index.sync(store)?;
    Ok(RenameReport {
        from: from.clone(),
        to: to.clone(),
        rewritten_links,
        updated_notes: updated_notes.into_iter().collect(),
    })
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
            let target = match &link.resolution {
                LinkResolution::Resolved { target, .. } => target,
                _ => continue,
            };
            if target != from {
                continue;
            }
            let new_target = match link.kind {
                LinkKind::Markdown => relative_link(effective_dir, to.as_str()),
                LinkKind::Wiki => wiki_target(&link.raw_target, to, stem_unique),
            };
            if new_target != link.raw_target {
                link_edits.push(PlannedLinkEdit {
                    source_id: source_id.clone(),
                    kind: link.kind,
                    span: link.span,
                    old_target: link.raw_target,
                    new_target,
                });
            }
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
        let target = match &link.resolution {
            LinkResolution::Resolved { target, .. } => target,
            _ => continue,
        };
        if target == from {
            continue;
        }
        let new_target = relative_link(to.parent_dir(), target.as_str());
        if new_target != link.raw_target {
            link_edits.push(PlannedLinkEdit {
                source_id: from.clone(),
                kind: link.kind,
                span: link.span,
                old_target: link.raw_target,
                new_target,
            });
        }
    }
    Ok(())
}

fn wiki_target(raw: &str, to: &NoteId, stem_unique: bool) -> String {
    let had_md = strip_md_suffix(raw).is_some();
    let full = if had_md {
        to.as_str().to_string()
    } else {
        strip_md_suffix(to.as_str())
            .unwrap_or(to.as_str())
            .to_string()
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

fn strip_md_suffix(value: &str) -> Option<&str> {
    let cut = value.len().checked_sub(3)?;
    if value.is_char_boundary(cut) && value[cut..].eq_ignore_ascii_case(".md") {
        Some(&value[..cut])
    } else {
        None
    }
}

/// Compute a vault-relative link from `from_dir` to `target` using `../` hops.
fn relative_link(from_dir: &str, target: &str) -> String {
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
