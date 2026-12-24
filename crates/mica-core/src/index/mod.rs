//! In-memory index module exports and sync report types.

mod live;
mod memory;
pub mod plaintext;
mod search;
mod tantivy_tokenizer;

use serde::{Deserialize, Serialize};

pub use live::LiveVault;
pub use memory::{IndexedNote, VaultIndex};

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
