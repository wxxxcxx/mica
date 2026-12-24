//! Index-backed vault audit engine.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::error::{Diagnostic, DiagnosticKind, MicaError};
use crate::index::VaultIndex;
use crate::model::{NoteId, Span};
use crate::store::VaultStore;

const EXTERNAL_URL_PREFIXES: [&str; 4] = ["http://", "https://", "data:", "mailto:"];

/// A link whose target could not be resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrokenLink {
    pub source_id: NoteId,
    pub raw_target: String,
    pub span: Span,
}

/// A link matching multiple candidate notes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AmbiguousLink {
    pub source_id: NoteId,
    pub raw_target: String,
    pub candidates: Vec<NoteId>,
    pub span: Span,
}

/// An embedded local asset whose file is missing from the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissingAsset {
    pub source_id: NoteId,
    pub target: String,
    pub span: Span,
}

/// A parse diagnostic attached to its source note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteDiagnostic {
    pub note_id: NoteId,
    pub diagnostic: Diagnostic,
}

/// Aggregate counts of all audit findings.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditSummary {
    pub total_notes: usize,
    pub broken_link_count: usize,
    pub ambiguous_link_count: usize,
    pub orphan_count: usize,
    pub isolated_count: usize,
    pub missing_asset_count: usize,
    pub diagnostic_count: usize,
}

/// Full deterministic audit report for a vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditReport {
    pub summary: AuditSummary,
    pub broken_links: Vec<BrokenLink>,
    pub ambiguous_links: Vec<AmbiguousLink>,
    pub orphan_notes: Vec<NoteId>,
    pub isolated_notes: Vec<NoteId>,
    pub missing_assets: Vec<MissingAsset>,
    pub parse_diagnostics: Vec<NoteDiagnostic>,
}

/// Audit the indexed vault state against the vault store.
pub fn audit_vault(index: &VaultIndex, store: &VaultStore) -> Result<AuditReport, MicaError> {
    let conn = index.connection();
    let total_notes = count_notes(conn)?;
    let broken_links = load_broken_links(conn)?;
    let ambiguous_links = load_ambiguous_links(conn)?;
    let orphan_notes = load_orphan_notes(conn)?;
    let isolated_notes = load_isolated_notes(conn)?;
    let missing_assets = load_missing_assets(conn, store)?;
    let parse_diagnostics = load_parse_diagnostics(conn)?;
    let summary = AuditSummary {
        total_notes,
        broken_link_count: broken_links.len(),
        ambiguous_link_count: ambiguous_links.len(),
        orphan_count: orphan_notes.len(),
        isolated_count: isolated_notes.len(),
        missing_asset_count: missing_assets.len(),
        diagnostic_count: parse_diagnostics.len(),
    };
    Ok(AuditReport {
        summary,
        broken_links,
        ambiguous_links,
        orphan_notes,
        isolated_notes,
        missing_assets,
        parse_diagnostics,
    })
}

fn count_notes(conn: &Connection) -> Result<usize, MicaError> {
    let total: i64 = conn.query_row("SELECT count(*) FROM notes", [], |row| row.get(0))?;
    Ok(usize_from_i64(total))
}

fn load_broken_links(conn: &Connection) -> Result<Vec<BrokenLink>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT source_id, raw_target, span_start, span_end FROM links \
         WHERE status = 'broken' ORDER BY source_id, span_start, ord",
    )?;
    let mut rows = stmt.query([])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        links.push(BrokenLink {
            source_id: NoteId::new(row.get::<_, String>(0)?)?,
            raw_target: row.get(1)?,
            span: read_span(row.get(2)?, row.get(3)?),
        });
    }
    Ok(links)
}

fn load_ambiguous_links(conn: &Connection) -> Result<Vec<AmbiguousLink>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT source_id, raw_target, candidates_json, span_start, span_end FROM links \
         WHERE status = 'ambiguous' ORDER BY source_id, span_start, ord",
    )?;
    let mut rows = stmt.query([])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_candidates: Option<String> = row.get(2)?;
        let candidates = raw_candidates
            .and_then(|raw| serde_json::from_str::<Vec<NoteId>>(&raw).ok())
            .unwrap_or_default();
        links.push(AmbiguousLink {
            source_id: NoteId::new(row.get::<_, String>(0)?)?,
            raw_target: row.get(1)?,
            candidates,
            span: read_span(row.get(3)?, row.get(4)?),
        });
    }
    Ok(links)
}

fn load_orphan_notes(conn: &Connection) -> Result<Vec<NoteId>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM notes n \
         WHERE NOT EXISTS ( \
             SELECT 1 FROM links l \
             WHERE l.status = 'resolved' AND l.target_id = n.id AND l.source_id != l.target_id \
         ) ORDER BY id",
    )?;
    let mut rows = stmt.query([])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        ids.push(NoteId::new(row.get::<_, String>(0)?)?);
    }
    Ok(ids)
}

fn load_isolated_notes(conn: &Connection) -> Result<Vec<NoteId>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM notes n \
         WHERE NOT EXISTS ( \
             SELECT 1 FROM links l \
             WHERE l.status = 'resolved' AND l.target_id = n.id AND l.source_id != l.target_id \
         ) AND NOT EXISTS ( \
             SELECT 1 FROM links l \
             WHERE l.status = 'resolved' AND l.source_id = n.id \
               AND l.target_id IS NOT NULL AND l.target_id != n.id \
         ) ORDER BY id",
    )?;
    let mut rows = stmt.query([])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        ids.push(NoteId::new(row.get::<_, String>(0)?)?);
    }
    Ok(ids)
}

fn load_missing_assets(
    conn: &Connection,
    store: &VaultStore,
) -> Result<Vec<MissingAsset>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT note_id, target, span_start, span_end FROM assets \
         ORDER BY note_id, span_start, ord",
    )?;
    let mut rows = stmt.query([])?;
    let mut missing = Vec::new();
    while let Some(row) = rows.next()? {
        let source_id = NoteId::new(row.get::<_, String>(0)?)?;
        let target: String = row.get(1)?;
        if is_external_url(&target) {
            continue;
        }
        if !store.asset_exists(&source_id, &target) {
            missing.push(MissingAsset {
                source_id,
                target,
                span: read_span(row.get(2)?, row.get(3)?),
            });
        }
    }
    Ok(missing)
}

fn is_external_url(target: &str) -> bool {
    let lower = target.trim().to_ascii_lowercase();
    EXTERNAL_URL_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

fn load_parse_diagnostics(conn: &Connection) -> Result<Vec<NoteDiagnostic>, MicaError> {
    let mut stmt = conn.prepare(
        "SELECT note_id, kind, message, span_start, span_end FROM diagnostics \
         ORDER BY note_id, ord",
    )?;
    let mut rows = stmt.query([])?;
    let mut diagnostics = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_kind: String = row.get(1)?;
        let Some(kind) = diagnostic_kind(&raw_kind) else {
            continue;
        };
        let start: Option<i64> = row.get(3)?;
        let end: Option<i64> = row.get(4)?;
        let span = match (start, end) {
            (Some(start), Some(end)) => Some(Span {
                start: usize_from_i64(start),
                end: usize_from_i64(end),
            }),
            _ => None,
        };
        diagnostics.push(NoteDiagnostic {
            note_id: NoteId::new(row.get::<_, String>(0)?)?,
            diagnostic: Diagnostic {
                kind,
                message: row.get(2)?,
                span,
            },
        });
    }
    Ok(diagnostics)
}

fn diagnostic_kind(raw: &str) -> Option<DiagnosticKind> {
    match raw {
        "invalid_frontmatter" => Some(DiagnosticKind::InvalidFrontmatter),
        "unclosed_frontmatter" => Some(DiagnosticKind::UnclosedFrontmatter),
        _ => None,
    }
}

fn read_span(start: i64, end: i64) -> Span {
    Span {
        start: usize_from_i64(start),
        end: usize_from_i64(end),
    }
}

fn usize_from_i64(value: i64) -> usize {
    usize::try_from(value).unwrap_or(0)
}
