//! Incremental vault-to-SQLite sync with deterministic link recomputation.

use std::collections::BTreeSet;
use std::time::Instant;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::config::TokenizerKind;
use crate::error::MicaError;
use crate::model::{NoteId, ParsedNote};
use crate::parse::parse_note;
use crate::resolve::{LinkResolution, LinkResolver, NoteRef};
use crate::store::VaultStore;

use super::rows::{
    ExistingNote, aliases_json, delete_note, insert_note, load_notes, parse_aliases,
};
use super::schema::{ensure_schema, rebuild_schema};

/// Outcome of one incremental sync run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncReport {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub removed: usize,
    pub rebuilt: bool,
    pub links_recomputed: bool,
    pub duration_ms: u64,
}

/// Synchronize the SQLite index with the vault on disk.
pub fn sync_vault(
    conn: &mut Connection,
    store: &VaultStore,
    tokenizer: TokenizerKind,
    force_rebuild: bool,
) -> Result<SyncReport, MicaError> {
    let started = Instant::now();
    let mut report = SyncReport::default();
    if force_rebuild {
        rebuild_schema(conn, tokenizer)?;
        report.rebuilt = true;
    } else {
        report.rebuilt = ensure_schema(conn, tokenizer)?;
    }

    let scanned = store.scan_markdown()?;
    let tx = conn.transaction()?;
    let existing = load_notes(&tx)?;
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut updated_ids: Vec<NoteId> = Vec::new();
    let mut identity_changed = false;

    for file in &scanned {
        let id = file.id.as_str();
        seen.insert(id.to_owned());
        match existing.get(id) {
            None => {
                let (content, hash) = store.read_note(&file.id)?;
                let parsed = parse_note(file.id.clone(), &content, Some(file.timestamps.clone()));
                insert_note(
                    &tx,
                    &parsed,
                    &content,
                    file.mtime_ns,
                    size_to_i64(file.size),
                    &hash,
                    tokenizer,
                )?;
                report.added += 1;
            }
            Some(prev) => {
                if let Some(identity) = sync_existing(
                    &tx,
                    store,
                    file,
                    prev,
                    tokenizer,
                    &mut report,
                    &mut updated_ids,
                )? {
                    identity_changed |= identity;
                }
            }
        }
    }

    for id in existing.keys() {
        if !seen.contains(id) {
            delete_note(&tx, id)?;
            report.removed += 1;
        }
    }

    let full_recompute =
        report.rebuilt || report.added > 0 || report.removed > 0 || identity_changed;
    if full_recompute {
        let resolver = build_resolver(&tx)?;
        recompute_links(&tx, &resolver, None)?;
        report.links_recomputed = true;
    } else if !updated_ids.is_empty() {
        let resolver = build_resolver(&tx)?;
        for id in &updated_ids {
            recompute_links(&tx, &resolver, Some(id.as_str()))?;
        }
        report.links_recomputed = true;
    }

    tx.commit()?;
    report.duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(report)
}

/// Handle an existing note; returns `Ok(Some(true))` when title/aliases changed.
fn sync_existing(
    conn: &Connection,
    store: &VaultStore,
    file: &crate::store::ScannedFile,
    prev: &ExistingNote,
    tokenizer: TokenizerKind,
    report: &mut SyncReport,
    updated_ids: &mut Vec<NoteId>,
) -> Result<Option<bool>, MicaError> {
    let size = size_to_i64(file.size);
    if prev.mtime_ns == file.mtime_ns && prev.size == size {
        report.unchanged += 1;
        return Ok(None);
    }
    let (content, hash) = store.read_note(&file.id)?;
    if prev.content_hash == hash {
        conn.execute(
            "UPDATE notes SET mtime_ns = ?1, size = ?2 WHERE id = ?3",
            params![file.mtime_ns, size, file.id.as_str()],
        )?;
        report.unchanged += 1;
        return Ok(None);
    }
    delete_note(conn, file.id.as_str())?;
    let parsed = parse_note(file.id.clone(), &content, Some(file.timestamps.clone()));
    let identity_changed = note_identity_changed(prev, &parsed);
    insert_note(
        conn,
        &parsed,
        &content,
        file.mtime_ns,
        size,
        &hash,
        tokenizer,
    )?;
    updated_ids.push(file.id.clone());
    report.updated += 1;
    Ok(Some(identity_changed))
}

fn note_identity_changed(prev: &ExistingNote, parsed: &ParsedNote) -> bool {
    prev.title != parsed.title || prev.aliases_json != aliases_json(parsed)
}

fn size_to_i64(size: u64) -> i64 {
    i64::try_from(size).unwrap_or(i64::MAX)
}

struct LinkRow {
    source_id: String,
    ord: i64,
    raw_target: String,
    target_heading: Option<String>,
}

fn build_resolver(conn: &Connection) -> Result<LinkResolver, MicaError> {
    let mut stmt = conn.prepare("SELECT id, title, aliases_json FROM notes")?;
    let mut rows = stmt.query([])?;
    let mut refs = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_id: String = row.get(0)?;
        let title: String = row.get(1)?;
        let aliases_raw: String = row.get(2)?;
        refs.push(NoteRef {
            id: NoteId::new(raw_id)?,
            title,
            aliases: parse_aliases(&aliases_raw),
        });
    }
    Ok(LinkResolver::new(refs))
}

fn load_links(conn: &Connection, source: Option<&str>) -> Result<Vec<LinkRow>, MicaError> {
    let mut links = Vec::new();
    match source {
        Some(id) => {
            let mut stmt = conn.prepare(
                "SELECT source_id, ord, raw_target, target_heading FROM links \
                 WHERE source_id = ?1",
            )?;
            let mut rows = stmt.query(params![id])?;
            while let Some(row) = rows.next()? {
                links.push(read_link_row(row)?);
            }
        }
        None => {
            let mut stmt =
                conn.prepare("SELECT source_id, ord, raw_target, target_heading FROM links")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                links.push(read_link_row(row)?);
            }
        }
    }
    Ok(links)
}

fn read_link_row(row: &rusqlite::Row<'_>) -> Result<LinkRow, rusqlite::Error> {
    Ok(LinkRow {
        source_id: row.get(0)?,
        ord: row.get(1)?,
        raw_target: row.get(2)?,
        target_heading: row.get(3)?,
    })
}

fn recompute_links(
    conn: &Connection,
    resolver: &LinkResolver,
    source: Option<&str>,
) -> Result<(), MicaError> {
    let links = load_links(conn, source)?;
    for link in links {
        let source_id = NoteId::new(link.source_id.as_str())?;
        let resolution =
            resolver.resolve_target(&source_id, &link.raw_target, link.target_heading.as_deref());
        let (status, target_id, candidates_json) = match resolution {
            LinkResolution::Resolved { target, .. } => {
                ("resolved", Some(target.as_str().to_owned()), None)
            }
            LinkResolution::Broken => ("broken", None, None),
            LinkResolution::Ambiguous { candidates } => {
                ("ambiguous", None, Some(encode_candidates(&candidates)))
            }
        };
        conn.execute(
            "UPDATE links SET status = ?1, target_id = ?2, candidates_json = ?3 \
             WHERE source_id = ?4 AND ord = ?5",
            params![status, target_id, candidates_json, link.source_id, link.ord],
        )?;
    }
    Ok(())
}

fn encode_candidates(candidates: &[NoteId]) -> String {
    serde_json::to_string(candidates).unwrap_or_default()
}
