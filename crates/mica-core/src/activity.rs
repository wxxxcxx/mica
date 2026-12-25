//! Vault activity derived from Git history when available, with file timestamp fallback.

use std::collections::BTreeSet;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::{VaultStore, system_time_to_iso8601};

/// One created/updated event for a note. No author or agent attribution is inferred.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivityEvent {
    pub kind: String,
    pub note_id: NoteId,
    pub title: String,
    pub timestamp: String,
}

/// Query recent vault activity, newest first, bounded by `limit`.
pub fn activity_events(
    store: &VaultStore,
    index: &VaultIndex,
    limit: usize,
) -> Result<Vec<ActivityEvent>, MicaError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut events = Vec::new();
    let mut covered: BTreeSet<NoteId> = BTreeSet::new();
    if store.root().join(".git").exists() {
        for (kind, id, timestamp) in git_events(store, index) {
            covered.insert(id.clone());
            if let Some(summary) = index.get_note(&id).map(|note| &note.summary) {
                events.push(ActivityEvent {
                    kind,
                    note_id: id,
                    title: summary.title.clone(),
                    timestamp,
                });
            }
        }
    }
    for (id, note) in index.notes() {
        if covered.contains(id) {
            continue;
        }
        let summary = &note.summary;
        let created = summary.created.clone();
        let updated = summary.updated.clone();
        if let Some(created_at) = created.clone() {
            events.push(ActivityEvent {
                kind: "created".to_owned(),
                note_id: id.clone(),
                title: summary.title.clone(),
                timestamp: created_at,
            });
        }
        if let Some(updated_at) = updated
            && Some(updated_at.as_str()) != created.as_deref()
        {
            events.push(ActivityEvent {
                kind: "updated".to_owned(),
                note_id: id.clone(),
                title: summary.title.clone(),
                timestamp: updated_at,
            });
        }
        if created.is_none() && summary.updated.is_none() {
            events.push(ActivityEvent {
                kind: "updated".to_owned(),
                note_id: id.clone(),
                title: summary.title.clone(),
                timestamp: String::new(),
            });
        }
    }
    events.sort_by(|left, right| {
        right
            .timestamp
            .cmp(&left.timestamp)
            .then_with(|| left.note_id.cmp(&right.note_id))
            .then_with(|| left.kind.cmp(&right.kind))
    });
    events.truncate(limit);
    Ok(events)
}

fn git_events(store: &VaultStore, index: &VaultIndex) -> Vec<(String, NoteId, String)> {
    let output = Command::new("git")
        .current_dir(store.root())
        .args([
            "log",
            "--format=%x1e%ct",
            "--name-status",
            "--no-renames",
            "-n",
            "300",
        ])
        .output();
    let Ok(output) = output else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut events = Vec::new();
    let mut current_ts: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some(rest) = trimmed.strip_prefix('\x1e') {
            let unix = rest.trim().parse::<u64>().ok();
            current_ts = unix.map(|secs| {
                let time = UNIX_EPOCH + Duration::from_secs(secs);
                system_time_to_iso8601(time)
            });
            continue;
        }
        let Some(timestamp) = current_ts.clone() else {
            continue;
        };
        let Some((status, raw_path)) = trimmed.split_once('\t') else {
            continue;
        };
        let status = status.trim();
        if status.is_empty() {
            continue;
        }
        let path = raw_path.trim().trim_matches('"');
        if !path.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        let Ok(id) = NoteId::new(path.to_owned()) else {
            continue;
        };
        if index.get_note(&id).is_none() {
            continue;
        }
        let kind = if status.starts_with('A') {
            "created"
        } else if status.starts_with('M') || status.starts_with('R') || status.starts_with('C') {
            "updated"
        } else {
            continue;
        };
        events.push((kind.to_owned(), id, timestamp.clone()));
    }
    events
}
