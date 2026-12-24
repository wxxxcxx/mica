//! Derived SQLite + FTS5 vault index (`.mica/index.db`) and the in-memory engine.

pub mod memory;
pub mod plaintext;
pub mod schema;
mod search;
pub mod sync;
pub mod tantivy_tokenizer;
pub mod tokenizer;

mod rows;

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::config::TokenizerKind;
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::VaultStore;

pub use memory::{IndexedNote, MemoryIndex};
pub use plaintext::extract_plain_text;
pub(crate) use rows::{read_span, usize_from_i64};
use schema::{INDEX_DB_NAME, INDEX_DIR_NAME};
pub use sync::{SyncReport, sync_vault};
use tokenizer::fts_query_string;

/// Handle to the derived SQLite index for a vault.
#[derive(Debug)]
pub struct VaultIndex {
    conn: Connection,
    db_path: PathBuf,
    tokenizer: TokenizerKind,
}

impl VaultIndex {
    /// Open (creating if needed) the index database under `<vault_root>/.mica/`.
    pub fn open(vault_root: impl AsRef<Path>, tokenizer: TokenizerKind) -> Result<Self, MicaError> {
        let root = vault_root.as_ref();
        let dir = root.join(INDEX_DIR_NAME);
        fs::create_dir_all(&dir).map_err(|source| MicaError::Io {
            path: dir.clone(),
            source,
        })?;
        let db_path = dir.join(INDEX_DB_NAME);
        let conn = Connection::open(&db_path)?;
        schema::apply_pragmas(&conn)?;
        Ok(Self {
            conn,
            db_path,
            tokenizer,
        })
    }

    /// Path of the SQLite database on disk.
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Tokenizer configured for this index handle.
    pub fn tokenizer(&self) -> TokenizerKind {
        self.tokenizer
    }

    /// Incrementally sync the index against `store` on disk.
    pub fn sync(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        sync_vault(&mut self.conn, store, self.tokenizer, false)
    }

    /// Drop and rebuild the whole index from `store` on disk.
    pub fn rebuild(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        sync_vault(&mut self.conn, store, self.tokenizer, true)
    }

    /// Full-text search returning matching note ids ordered by relevance.
    pub fn search_fts(&self, query: &str, limit: usize) -> Result<Vec<NoteId>, MicaError> {
        let Some(expression) = fts_query_string(query, self.tokenizer) else {
            return Ok(Vec::new());
        };
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.connection().prepare(
            "SELECT note_id FROM notes_fts WHERE notes_fts MATCH ?1 \
             ORDER BY bm25(notes_fts), note_id LIMIT ?2",
        )?;
        let mut rows = stmt.query(rusqlite::params![expression, limit])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            let raw: String = row.get(0)?;
            ids.push(NoteId::new(raw)?);
        }
        Ok(ids)
    }

    /// Borrow the underlying SQLite connection for sibling index modules.
    pub(crate) fn connection(&self) -> &Connection {
        &self.conn
    }
}
