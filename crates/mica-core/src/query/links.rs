//! Outgoing link and backlink queries over the in-memory index.

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId, Span};
use crate::resolve::LinkResolution;

/// One outgoing link occurrence with its index-time resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutgoingLink {
    pub kind: LinkKind,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub resolution: LinkResolution,
    pub span: Span,
}

/// One resolved link pointing at a note from a source note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backlink {
    pub source_id: NoteId,
    pub source_title: String,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub span: Span,
}

/// List outgoing links of a note in document order.
pub fn outgoing_links(index: &VaultIndex, id: &NoteId) -> Result<Vec<OutgoingLink>, MicaError> {
    Ok(index.outgoing_links(id).to_vec())
}

/// List resolved links from other notes that point at `id`.
pub fn backlinks(index: &VaultIndex, id: &NoteId) -> Result<Vec<Backlink>, MicaError> {
    Ok(index.backlinks(id).to_vec())
}
