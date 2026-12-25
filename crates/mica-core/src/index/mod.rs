//! In-memory index module exports and sync report types.

mod attachments;
mod live;
mod memory;
pub mod plaintext;
mod search;
mod tantivy_tokenizer;

use serde::{Deserialize, Serialize};

pub use live::LiveVault;
pub use memory::{IndexedNote, VaultIndex};

/// A vault file that could not be indexed or read, with the failure reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileDiagnostic {
    pub path: String,
    pub message: String,
}

/// Snapshot of the live in-memory index status, shared by core, CLI, and HTTP API.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexStatus {
    /// Total number of indexed notes currently in memory.
    pub note_count: usize,
    /// ISO 8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) of the last full build/rebuild.
    pub last_rebuilt_at: String,
    /// Duration in milliseconds of the last full build/rebuild.
    pub last_rebuild_duration_ms: u64,
    /// Whether a full rebuild is currently in progress.
    pub rebuilding: bool,
    /// Whether watcher overflow/large batch flagged that a manual full rebuild is recommended.
    pub needs_rebuild: bool,
    /// Non-fatal file read/parse diagnostics skipped while building or syncing the index.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<FileDiagnostic>,
}

/// Outcome of one index sync or rebuild run.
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
