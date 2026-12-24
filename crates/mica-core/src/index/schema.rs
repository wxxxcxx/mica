//! SQLite schema management for the derived vault index.

use rusqlite::{Connection, OptionalExtension, params};

use crate::config::TokenizerKind;
use crate::error::MicaError;

use super::tokenizer::fts5_tokenize_clause;

/// Version of the index schema persisted in `meta.schema_version`.
pub const SCHEMA_VERSION: &str = "1";
/// Directory (under the vault root) that holds derived index files.
pub const INDEX_DIR_NAME: &str = ".mica";
/// File name of the SQLite index database.
pub const INDEX_DB_NAME: &str = "index.db";

const PRAGMAS: &str = "PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;";

const DROP_TABLES: &str = "DROP TABLE IF EXISTS notes_fts;
DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS headings;
DROP TABLE IF EXISTS links;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS assets;
DROP TABLE IF EXISTS diagnostics;
DROP TABLE IF EXISTS notes;
DROP TABLE IF EXISTS meta;";

const CREATE_TABLES: &str = "CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    frontmatter_format TEXT NOT NULL,
    created TEXT,
    updated TEXT,
    mtime_ns INTEGER NOT NULL,
    size INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    aliases_json TEXT NOT NULL,
    extra_json TEXT NOT NULL
);
CREATE TABLE tags (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    source TEXT NOT NULL,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    PRIMARY KEY (note_id, tag, source, span_start)
);
CREATE TABLE headings (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    level INTEGER NOT NULL,
    text TEXT NOT NULL,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    PRIMARY KEY (note_id, ord)
);
CREATE TABLE links (
    source_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    kind TEXT NOT NULL,
    raw_target TEXT NOT NULL,
    target_heading TEXT,
    alias TEXT,
    status TEXT NOT NULL,
    target_id TEXT,
    candidates_json TEXT,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    PRIMARY KEY (source_id, ord)
);
CREATE TABLE tasks (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    checked INTEGER NOT NULL,
    text TEXT NOT NULL,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    PRIMARY KEY (note_id, ord)
);
CREATE TABLE assets (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    alt TEXT,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    PRIMARY KEY (note_id, ord)
);
CREATE TABLE diagnostics (
    note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    span_start INTEGER,
    span_end INTEGER,
    PRIMARY KEY (note_id, ord)
);
CREATE INDEX idx_links_target_id ON links(target_id);
CREATE INDEX idx_links_status ON links(status);
CREATE INDEX idx_tags_tag ON tags(tag);";

/// Apply connection-level SQLite pragmas (WAL, foreign keys, busy timeout).
pub(crate) fn apply_pragmas(conn: &Connection) -> Result<(), MicaError> {
    conn.execute_batch(PRAGMAS)?;
    Ok(())
}

/// Verify that `meta` matches the current schema version and tokenizer.
///
/// Rebuilds the whole schema and returns `Ok(true)` on mismatch or when the
/// schema is missing; returns `Ok(false)` when the existing schema is usable.
pub fn ensure_schema(conn: &mut Connection, tokenizer: TokenizerKind) -> Result<bool, MicaError> {
    if schema_matches(conn, tokenizer)? {
        return Ok(false);
    }
    rebuild_schema(conn, tokenizer)?;
    Ok(true)
}

/// Drop every index table and recreate the schema for `tokenizer` in one transaction.
pub fn rebuild_schema(conn: &mut Connection, tokenizer: TokenizerKind) -> Result<(), MicaError> {
    let tx = conn.transaction()?;
    tx.execute_batch(DROP_TABLES)?;
    tx.execute_batch(CREATE_TABLES)?;
    let fts_sql = format!(
        "CREATE VIRTUAL TABLE notes_fts USING fts5(\
         note_id UNINDEXED, title, body, tags, tokenize='{}')",
        fts5_tokenize_clause(tokenizer)
    );
    tx.execute_batch(&fts_sql)?;
    tx.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)",
        params!["schema_version", SCHEMA_VERSION],
    )?;
    tx.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)",
        params!["tokenizer", tokenizer.as_str()],
    )?;
    tx.commit()?;
    Ok(())
}

fn schema_matches(conn: &Connection, tokenizer: TokenizerKind) -> Result<bool, MicaError> {
    let has_meta: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
        [],
        |row| row.get(0),
    )?;
    if has_meta == 0 {
        return Ok(false);
    }
    let version = read_meta(conn, "schema_version")?;
    let stored_tokenizer = read_meta(conn, "tokenizer")?;
    Ok(version.as_deref() == Some(SCHEMA_VERSION)
        && stored_tokenizer.as_deref() == Some(tokenizer.as_str()))
}

fn read_meta(conn: &Connection, key: &str) -> Result<Option<String>, MicaError> {
    let value = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value)
}
