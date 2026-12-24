//! Row loaders for `NoteDetail` child tables.

use rusqlite::params;

use crate::error::{Diagnostic, DiagnosticKind, MicaError};
use crate::index::VaultIndex;
use crate::model::{AssetKind, AssetRef, Heading, NoteId, Span, TaskItem};

pub(crate) fn load_headings(index: &VaultIndex, id: &NoteId) -> Result<Vec<Heading>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT level, text, span_start, span_end FROM headings \
         WHERE note_id = ?1 ORDER BY ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut headings = Vec::new();
    while let Some(row) = rows.next()? {
        headings.push(Heading {
            level: u8::try_from(row.get::<_, i64>(0)?).unwrap_or(0),
            text: row.get(1)?,
            span: read_span(row.get(2)?, row.get(3)?),
        });
    }
    Ok(headings)
}

pub(crate) fn load_tasks(index: &VaultIndex, id: &NoteId) -> Result<Vec<TaskItem>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT checked, text, span_start, span_end FROM tasks \
         WHERE note_id = ?1 ORDER BY ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        tasks.push(TaskItem {
            checked: row.get::<_, i64>(0)? != 0,
            text: row.get(1)?,
            span: read_span(row.get(2)?, row.get(3)?),
        });
    }
    Ok(tasks)
}

pub(crate) fn load_assets(index: &VaultIndex, id: &NoteId) -> Result<Vec<AssetRef>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT kind, target, alt, span_start, span_end FROM assets \
         WHERE note_id = ?1 ORDER BY ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut assets = Vec::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        assets.push(AssetRef {
            kind: parse_asset_kind(&kind),
            target: row.get(1)?,
            alt: row.get(2)?,
            span: read_span(row.get(3)?, row.get(4)?),
        });
    }
    Ok(assets)
}

pub(crate) fn load_diagnostics(
    index: &VaultIndex,
    id: &NoteId,
) -> Result<Vec<Diagnostic>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT kind, message, span_start, span_end FROM diagnostics \
         WHERE note_id = ?1 ORDER BY ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut diagnostics = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_kind: String = row.get(0)?;
        let Some(kind) = parse_diagnostic_kind(&raw_kind) else {
            continue;
        };
        let start: Option<i64> = row.get(2)?;
        let end: Option<i64> = row.get(3)?;
        diagnostics.push(Diagnostic {
            kind,
            message: row.get(1)?,
            span: start.zip(end).map(|(start, end)| read_span(start, end)),
        });
    }
    Ok(diagnostics)
}

fn parse_asset_kind(raw: &str) -> AssetKind {
    match raw {
        "wiki_embed" => AssetKind::WikiEmbed,
        _ => AssetKind::MarkdownImage,
    }
}

fn parse_diagnostic_kind(raw: &str) -> Option<DiagnosticKind> {
    match raw {
        "invalid_frontmatter" => Some(DiagnosticKind::InvalidFrontmatter),
        "unclosed_frontmatter" => Some(DiagnosticKind::UnclosedFrontmatter),
        _ => None,
    }
}

fn read_span(start: i64, end: i64) -> Span {
    Span {
        start: usize::try_from(start).unwrap_or(0),
        end: usize::try_from(end).unwrap_or(0),
    }
}
