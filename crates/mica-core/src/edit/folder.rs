//! Folder creation, folder move/rename planning and a unified move entry point.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::audit::{AmbiguousLink, audit_vault};
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId};
use crate::query::{NoteFilter, list_notes, outgoing_links};
use crate::resolve::LinkResolution;
use crate::store::{MoveOp, NoteWrite, VaultStore};

use super::body::rewrite_link_span;
use super::frontmatter::update_cover_path;
use super::index_warning;
use super::rename::{
    PlannedLinkEdit, cover_rewrite_for_move, plan_rename, relative_link, rename_note,
    validate_non_overlapping, validate_planned_edits, wiki_target,
};

/// Result of creating a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderReport {
    pub path: String,
}

/// One note path before and after a move.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteMovePair {
    pub from: NoteId,
    pub to: NoteId,
}

/// Dry-run plan for moving a note or a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MovePlan {
    pub from: String,
    pub to: String,
    pub is_folder: bool,
    pub moved_notes: Vec<NoteMovePair>,
    pub link_edits: Vec<PlannedLinkEdit>,
    pub ambiguous_blockers: Vec<AmbiguousLink>,
}

/// Outcome of executing a move.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveReport {
    pub from: String,
    pub to: String,
    pub is_folder: bool,
    pub moved_notes: Vec<NoteMovePair>,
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

/// Compute what moving folder `from` to `to` would rewrite without touching disk.
pub fn plan_move_folder(
    index: &VaultIndex,
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<MovePlan, MicaError> {
    let (from_norm, to_norm, _from_abs, _to_abs) = resolve_folder_move_target(store, from, to)?;
    let moved_map = moved_note_map(index, &from_norm, &to_norm)?;

    let report = audit_vault(index, store)?;
    let ambiguous_blockers: Vec<AmbiguousLink> = report
        .ambiguous_links
        .into_iter()
        .filter(|link| {
            link.candidates
                .iter()
                .any(|candidate| moved_map.contains_key(candidate))
        })
        .collect();

    let note_ids: Vec<NoteId> = list_notes(index, &NoteFilter::default())?
        .into_iter()
        .map(|summary| summary.id)
        .collect();
    let new_note_ids: BTreeSet<NoteId> = note_ids
        .iter()
        .map(|id| moved_map.get(id).cloned().unwrap_or_else(|| id.clone()))
        .collect();
    let mut link_edits = Vec::new();
    for source_id in &note_ids {
        let new_source_id = moved_map.get(source_id).unwrap_or(source_id);
        let source_dir = new_source_id.parent_dir();
        let source_moved = moved_map.contains_key(source_id);
        for link in outgoing_links(index, source_id)? {
            let Some(target) = resolved_target(&link) else {
                continue;
            };
            let new_target = if let Some(moved_target) = moved_map.get(target) {
                match link.kind {
                    LinkKind::Markdown => relative_link(source_dir, moved_target.as_str()),
                    LinkKind::Wiki => {
                        let unique = stem_is_unique(&new_note_ids, moved_target);
                        wiki_target(&link.raw_target, moved_target, unique)
                    }
                }
            } else if source_moved && link.kind == LinkKind::Markdown {
                relative_link(source_dir, target.as_str())
            } else {
                continue;
            };
            push_edit(&mut link_edits, source_id, link, new_target);
        }
    }
    link_edits.sort_by(|left, right| {
        left.source_id
            .cmp(&right.source_id)
            .then_with(|| left.span.start.cmp(&right.span.start))
    });
    Ok(MovePlan {
        from: from_norm,
        to: to_norm,
        is_folder: true,
        moved_notes: move_pairs(&moved_map),
        link_edits,
        ambiguous_blockers,
    })
}

/// Move folder `from` to `to`, rewriting links atomically after refusing ambiguity.
pub fn move_folder(
    store: &VaultStore,
    index: &mut VaultIndex,
    from: &str,
    to: &str,
) -> Result<MoveReport, MicaError> {
    let _lock = store.lock_writes()?;
    index.sync(store)?;
    let plan = plan_move_folder(index, store, from, to)?;
    if !plan.ambiguous_blockers.is_empty() {
        return Err(MicaError::AmbiguousRename {
            from: plan.ambiguous_blockers[0].source_id.clone(),
            blockers: plan.ambiguous_blockers,
        });
    }
    let moved_map: BTreeMap<NoteId, NoteId> = plan
        .moved_notes
        .iter()
        .map(|pair| (pair.from.clone(), pair.to.clone()))
        .collect();
    let rewritten_links = plan.link_edits.len();
    let pending = prepare_writes(store, plan.link_edits, &moved_map)?;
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
    let move_op = MoveOp::Folder {
        from: plan.from.clone(),
        to: plan.to.clone(),
    };
    store.commit_transaction(Some(&move_op), writes)?;
    crate::folders::rename_folder_icons(store, &plan.from, &plan.to)?;
    let index_warning = index.sync(store).err().map(|err| index_warning(&err));
    Ok(MoveReport {
        from: plan.from,
        to: plan.to,
        is_folder: true,
        moved_notes: plan.moved_notes,
        rewritten_links,
        updated_notes,
        index_warning,
    })
}

/// Plan moving either a folder or a single note depending on `from`.
pub fn plan_move_entry(
    index: &VaultIndex,
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<MovePlan, MicaError> {
    if store.existing_folder(from).is_some() {
        return plan_move_folder(index, store, from, to);
    }
    let (from_id, to_id) = resolve_note_endpoints(store, from, to)?;
    let plan = plan_rename(index, store, &from_id, &to_id)?;
    Ok(MovePlan {
        from: from_id.as_str().to_owned(),
        to: to_id.as_str().to_owned(),
        is_folder: false,
        moved_notes: vec![NoteMovePair {
            from: from_id,
            to: to_id,
        }],
        link_edits: plan.link_edits,
        ambiguous_blockers: plan.ambiguous_blockers,
    })
}

/// Move either a folder or a single note, rewriting links and syncing the index.
pub fn move_entry(
    store: &VaultStore,
    index: &mut VaultIndex,
    from: &str,
    to: &str,
) -> Result<MoveReport, MicaError> {
    let _lock = store.lock_writes()?;
    if store.existing_folder(from).is_some() {
        return move_folder(store, index, from, to);
    }
    let (from_id, to_id) = resolve_note_endpoints(store, from, to)?;
    let report = rename_note(store, index, &from_id, &to_id)?;
    Ok(MoveReport {
        from: from_id.as_str().to_owned(),
        to: to_id.as_str().to_owned(),
        is_folder: false,
        moved_notes: vec![NoteMovePair {
            from: from_id,
            to: to_id,
        }],
        rewritten_links: report.rewritten_links,
        updated_notes: report.updated_notes,
        index_warning: report.index_warning,
    })
}

fn moved_note_map(
    index: &VaultIndex,
    from_norm: &str,
    to_norm: &str,
) -> Result<BTreeMap<NoteId, NoteId>, MicaError> {
    let prefix = format!("{from_norm}/");
    let mut map = BTreeMap::new();
    for summary in list_notes(index, &NoteFilter::default())? {
        let id = summary.id;
        let Some(rest) = id.as_str().strip_prefix(&prefix) else {
            continue;
        };
        let new_id = NoteId::new(format!("{to_norm}/{rest}"))?;
        map.insert(id, new_id);
    }
    Ok(map)
}

fn move_pairs(moved_map: &BTreeMap<NoteId, NoteId>) -> Vec<NoteMovePair> {
    moved_map
        .iter()
        .map(|(from, to)| NoteMovePair {
            from: from.clone(),
            to: to.clone(),
        })
        .collect()
}

fn stem_is_unique(note_ids: &BTreeSet<NoteId>, target: &NoteId) -> bool {
    let stem = target.stem().to_lowercase();
    note_ids
        .iter()
        .filter(|id| id.stem().to_lowercase() == stem)
        .count()
        == 1
}

fn resolved_target(link: &crate::query::OutgoingLink) -> Option<&NoteId> {
    match &link.resolution {
        LinkResolution::Resolved { target, .. } => Some(target),
        _ => None,
    }
}

fn push_edit(
    link_edits: &mut Vec<PlannedLinkEdit>,
    source_id: &NoteId,
    link: crate::query::OutgoingLink,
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

fn prepare_writes(
    store: &VaultStore,
    edits: Vec<PlannedLinkEdit>,
    moved_map: &BTreeMap<NoteId, NoteId>,
) -> Result<Vec<PendingWrite>, MicaError> {
    let mut grouped: BTreeMap<NoteId, Vec<PlannedLinkEdit>> = BTreeMap::new();
    for edit in edits {
        grouped
            .entry(edit.source_id.clone())
            .or_default()
            .push(edit);
    }
    for (old_id, new_id) in moved_map {
        if !grouped.contains_key(old_id) {
            let content = store.read_existing_note(old_id)?;
            if cover_rewrite_for_move(store, old_id, new_id, &content)?.is_some() {
                grouped.entry(old_id.clone()).or_default();
            }
        }
    }
    let mut pending = Vec::new();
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
        let moved_target = moved_map.get(&source_id);
        if let Some(new_id) = moved_target
            && let Some(new_cover) = cover_rewrite_for_move(store, &source_id, new_id, &updated)?
        {
            updated = update_cover_path(new_id, &updated, new_cover)?;
        }
        let target_id = moved_target.cloned().unwrap_or(source_id);
        pending.push(PendingWrite {
            id: target_id,
            content: updated,
            expected_hash,
        });
    }
    Ok(pending)
}

fn resolve_folder_move_target(
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<(String, String, std::path::PathBuf, std::path::PathBuf), MicaError> {
    let (from_norm, from_abs) = store.resolve_folder_path(from)?;
    if !from_abs.is_dir() {
        return Err(MicaError::FolderNotFound(from_norm));
    }
    let (base_to, _) = store.resolve_folder_path(to)?;
    if base_to == from_norm || base_to.starts_with(&format!("{from_norm}/")) {
        return Err(MicaError::InvalidOperation(format!(
            "cannot move folder `{from_norm}` into `{base_to}`"
        )));
    }
    let mut candidate = base_to;
    let mut attempt = 1u32;
    loop {
        let (_, abs) = store.resolve_folder_path(&candidate)?;
        if !abs.exists() {
            let validated = store.validate_folder_move(from, &candidate)?;
            return Ok(validated);
        }
        attempt += 1;
        if attempt > 10_000 {
            return Err(MicaError::InvalidOperation(format!(
                "too many folder name collisions for `{candidate}`"
            )));
        }
        let (parent, name) = match candidate.rsplit_once('/') {
            Some((parent, name)) => (Some(parent), name),
            None => (None, candidate.as_str()),
        };
        let base_name = name
            .rsplit_once('-')
            .filter(|(_, suffix)| suffix.chars().all(|ch| ch.is_ascii_digit()))
            .map(|(stem, _)| stem)
            .unwrap_or(name);
        let next = format!("{base_name}-{attempt}");
        candidate = match parent {
            Some(parent) => format!("{parent}/{next}"),
            None => next,
        };
    }
}

fn resolve_note_endpoints(
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<(NoteId, NoteId), MicaError> {
    let from_id = parse_entry_note_id(from)?;
    let to_raw = resolve_entry_target(store, &from_id, to);
    let to_id = parse_entry_note_id(&to_raw)?;
    if store.resolve_write_path(&to_id)?.exists() {
        let suffix_start = to_id.as_str().len().saturating_sub(3);
        let stem = &to_id.as_str()[..suffix_start];
        let mut attempt = 2u32;
        loop {
            let candidate = NoteId::new(format!("{stem}-{attempt}.md"))?;
            if !store.resolve_write_path(&candidate)?.exists() {
                return Ok((from_id, candidate));
            }
            attempt += 1;
            if attempt > 10_000 {
                return Err(MicaError::InvalidOperation(format!(
                    "too many note name collisions for `{}`",
                    to_id.as_str()
                )));
            }
        }
    }
    Ok((from_id, to_id))
}

fn parse_entry_note_id(raw: &str) -> Result<NoteId, MicaError> {
    let id = NoteId::new(raw.to_string())?;
    if !id.as_str().to_ascii_lowercase().ends_with(".md") {
        return Err(MicaError::InvalidOperation(format!(
            "note id must end with .md: {}",
            id.as_str()
        )));
    }
    Ok(id)
}

fn resolve_entry_target(store: &VaultStore, from: &NoteId, to: &str) -> String {
    let file = from.as_str().rsplit('/').next().unwrap_or(from.as_str());
    if let Some(folder) = store.existing_folder(to) {
        return format!("{folder}/{file}");
    }
    let trimmed = to.trim().replace('\\', "/");
    if trimmed.ends_with('/') {
        let folder = trimmed.trim_matches('/');
        if !folder.is_empty() {
            return format!("{folder}/{file}");
        }
    }
    to.to_owned()
}
