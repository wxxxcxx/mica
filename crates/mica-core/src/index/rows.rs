//! Row-level read/write helpers for the derived SQLite index.

use std::collections::BTreeMap;

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::config::TokenizerKind;
use crate::error::{DiagnosticKind, MicaError};
use crate::model::{AssetKind, FrontmatterFormat, LinkKind, ParsedNote, Span};
use crate::parse::extract_frontmatter;

use super::tokenizer::tokenize_for_fts;

/// Stored state of a note used for incremental diffing.
#[derive(Debug, Clone)]
pub(crate) struct ExistingNote {
    pub mtime_ns: i64,
    pub size: i64,
    pub content_hash: String,
    pub title: String,
    pub aliases_json: String,
}

/// Load all indexed notes keyed by raw note id.
pub(crate) fn load_notes(conn: &Connection) -> Result<BTreeMap<String, ExistingNote>, MicaError> {
    let mut stmt =
        conn.prepare("SELECT id, mtime_ns, size, content_hash, title, aliases_json FROM notes")?;
    let mut rows = stmt.query([])?;
    let mut notes = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let note = ExistingNote {
            mtime_ns: row.get(1)?,
            size: row.get(2)?,
            content_hash: row.get(3)?,
            title: row.get(4)?,
            aliases_json: row.get(5)?,
        };
        notes.insert(id, note);
    }
    Ok(notes)
}

/// Serialize aliases for comparison before a note is replaced.
pub(crate) fn aliases_json(parsed: &ParsedNote) -> String {
    to_json(&parsed.frontmatter.aliases)
}

/// Filesystem stat and content hash recorded for an indexed note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NoteStat {
    pub mtime_ns: i64,
    pub size: i64,
    pub content_hash: String,
}

/// Insert a parsed note into `notes`, all child tables and `notes_fts`.
pub(crate) fn insert_note(
    conn: &Connection,
    parsed: &ParsedNote,
    content: &str,
    stat: &NoteStat,
    tokenizer: TokenizerKind,
) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    conn.execute(
        "INSERT INTO notes (id, title, frontmatter_format, created, updated, mtime_ns, size, \
         content_hash, aliases_json, extra_json) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            parsed.title,
            format_name(parsed.frontmatter.format),
            parsed.timestamps.created,
            parsed.timestamps.updated,
            stat.mtime_ns,
            stat.size,
            stat.content_hash,
            aliases_json(parsed),
            to_json(&parsed.frontmatter.extra),
        ],
    )?;
    insert_tags(conn, parsed)?;
    insert_headings(conn, parsed)?;
    insert_links(conn, parsed)?;
    insert_tasks(conn, parsed)?;
    insert_assets(conn, parsed)?;
    insert_diagnostics(conn, parsed)?;
    insert_fts(conn, parsed, content, tokenizer)?;
    Ok(())
}

/// Delete a note (cascading child tables) and its FTS row.
pub(crate) fn delete_note(conn: &Connection, id: &str) -> Result<(), MicaError> {
    conn.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    conn.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![id])?;
    Ok(())
}

fn insert_tags(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for tag in &parsed.frontmatter.tags {
        conn.execute(
            "INSERT OR IGNORE INTO tags (note_id, tag, source, span_start, span_end) \
             VALUES (?1, ?2, 'frontmatter', -1, -1)",
            params![id, tag],
        )?;
    }
    for occurrence in &parsed.tags {
        conn.execute(
            "INSERT OR IGNORE INTO tags (note_id, tag, source, span_start, span_end) \
             VALUES (?1, ?2, 'inline', ?3, ?4)",
            params![
                id,
                occurrence.tag,
                occurrence.span.start,
                occurrence.span.end
            ],
        )?;
    }
    Ok(())
}

fn insert_headings(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for (ord, heading) in parsed.headings.iter().enumerate() {
        conn.execute(
            "INSERT INTO headings (note_id, ord, level, text, span_start, span_end) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                ord as i64,
                i64::from(heading.level),
                heading.text,
                heading.span.start,
                heading.span.end,
            ],
        )?;
    }
    Ok(())
}

fn insert_links(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for (ord, link) in parsed.links.iter().enumerate() {
        conn.execute(
            "INSERT INTO links (source_id, ord, kind, raw_target, target_heading, alias, status, \
             target_id, candidates_json, span_start, span_end) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'broken', NULL, NULL, ?7, ?8)",
            params![
                id,
                ord as i64,
                link_kind_name(link.kind),
                link.raw_target,
                link.heading,
                link.alias,
                link.span.start,
                link.span.end,
            ],
        )?;
    }
    Ok(())
}

fn insert_tasks(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for (ord, task) in parsed.tasks.iter().enumerate() {
        conn.execute(
            "INSERT INTO tasks (note_id, ord, checked, text, span_start, span_end) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                ord as i64,
                i64::from(task.checked),
                task.text,
                task.span.start,
                task.span.end,
            ],
        )?;
    }
    Ok(())
}

fn insert_assets(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for (ord, asset) in parsed.assets.iter().enumerate() {
        conn.execute(
            "INSERT INTO assets (note_id, ord, kind, target, alt, span_start, span_end) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                ord as i64,
                asset_kind_name(asset.kind),
                asset.target,
                asset.alt,
                asset.span.start,
                asset.span.end,
            ],
        )?;
    }
    Ok(())
}

fn insert_diagnostics(conn: &Connection, parsed: &ParsedNote) -> Result<(), MicaError> {
    let id = parsed.id.as_str();
    for (ord, diagnostic) in parsed.diagnostics.iter().enumerate() {
        let (start, end) = match diagnostic.span {
            Some(span) => (Some(span.start), Some(span.end)),
            None => (None, None),
        };
        conn.execute(
            "INSERT INTO diagnostics (note_id, ord, kind, message, span_start, span_end) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                ord as i64,
                diagnostic_kind_name(&diagnostic.kind),
                diagnostic.message,
                start,
                end,
            ],
        )?;
    }
    Ok(())
}

fn insert_fts(
    conn: &Connection,
    parsed: &ParsedNote,
    content: &str,
    tokenizer: TokenizerKind,
) -> Result<(), MicaError> {
    let extraction = extract_frontmatter(content);
    let title = tokenize_for_fts(&parsed.title, tokenizer);
    let body = tokenize_for_fts(extraction.body, tokenizer);
    let tags = parsed.all_tags().into_iter().collect::<Vec<_>>().join(" ");
    let tags = tokenize_for_fts(&tags, tokenizer);
    conn.execute(
        "INSERT INTO notes_fts (note_id, title, body, tags) VALUES (?1, ?2, ?3, ?4)",
        params![parsed.id.as_str(), title, body, tags],
    )?;
    Ok(())
}

fn format_name(format: FrontmatterFormat) -> &'static str {
    match format {
        FrontmatterFormat::None => "none",
        FrontmatterFormat::Yaml => "yaml",
        FrontmatterFormat::Toml => "toml",
        FrontmatterFormat::Json => "json",
    }
}

fn link_kind_name(kind: LinkKind) -> &'static str {
    match kind {
        LinkKind::Wiki => "wiki",
        LinkKind::Markdown => "markdown",
    }
}

fn asset_kind_name(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::MarkdownImage => "markdown_image",
        AssetKind::WikiEmbed => "wiki_embed",
    }
}

fn diagnostic_kind_name(kind: &DiagnosticKind) -> &'static str {
    match kind {
        DiagnosticKind::InvalidFrontmatter => "invalid_frontmatter",
        DiagnosticKind::UnclosedFrontmatter => "unclosed_frontmatter",
    }
}

pub(crate) fn to_json<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_default()
}

/// Parse a stored `aliases_json` column into alias strings for link resolution.
pub(crate) fn parse_aliases(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// Convert a SQLite integer column into a byte offset/length.
pub(crate) fn usize_from_i64(value: i64) -> usize {
    usize::try_from(value).unwrap_or(0)
}

/// Build a `Span` from two SQLite integer columns.
pub(crate) fn read_span(start: i64, end: i64) -> Span {
    Span {
        start: usize_from_i64(start),
        end: usize_from_i64(end),
    }
}
