//! Error and diagnostic types shared across the core.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::audit::AmbiguousLink;
use crate::model::{NoteId, Span};

/// Category of a recoverable parse diagnostic.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DiagnosticKind {
    /// Frontmatter was delimited but could not be parsed.
    InvalidFrontmatter,
    /// A frontmatter opening delimiter was found without a closing one.
    UnclosedFrontmatter,
}

/// A non-fatal problem found while parsing a note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagnostic {
    pub kind: DiagnosticKind,
    pub message: String,
    pub span: Option<Span>,
}

/// Fatal errors for core operations.
#[derive(Debug, thiserror::Error)]
pub enum MicaError {
    #[error("invalid note id: {0}")]
    InvalidNoteId(String),
    #[error("io error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("config error at {path}: {message}")]
    Config { path: PathBuf, message: String },
    #[error("path escapes vault root: {0}")]
    PathOutsideVault(PathBuf),
    #[error("refusing symlink in internal path {0}: confinement requires a real path inside .mica")]
    InternalPathSymlink(PathBuf),
    #[error("index error: {0}")]
    Index(String),
    #[error("watch error: {0}")]
    Watch(String),
    #[error("note not found: {0}")]
    NoteNotFound(NoteId),
    #[error("note already exists: {0}")]
    NoteAlreadyExists(NoteId),
    #[error("template not found: {0}")]
    TemplateNotFound(String),
    #[error("folder not found: {0}")]
    FolderNotFound(String),
    #[error("folder already exists: {0}")]
    FolderAlreadyExists(String),
    #[error("malformed frontmatter in {id}: {message}")]
    MalformedFrontmatter { id: NoteId, message: String },
    #[error("ambiguous links block renaming {from} ({} blockers)", blockers.len())]
    AmbiguousRename {
        from: NoteId,
        blockers: Vec<AmbiguousLink>,
    },
    #[error("invalid operation: {0}")]
    InvalidOperation(String),
    #[error("content hash mismatch: current hash is {current}")]
    ContentHashMismatch { current: String },
    #[error("config conflict: {0}")]
    ConfigConflict(String),
    #[error("trash entry not found: {0}")]
    TrashEntryNotFound(String),
    #[error("cannot restore trash entry {id}: destination already exists at {path}")]
    TrashRestoreConflict { id: String, path: String },
    #[error("attachment not found: {0}")]
    AttachmentNotFound(String),
    #[error("attachment {path} is referenced by {} note(s)", referenced_by.len())]
    AttachmentInUse {
        path: String,
        referenced_by: Vec<NoteId>,
    },
}

impl MicaError {
    /// Whether this error is a symlink/confinement rejection rather than a
    /// generic read or parse failure.
    pub fn is_confinement_rejection(&self) -> bool {
        matches!(
            self,
            Self::InternalPathSymlink(_) | Self::PathOutsideVault(_)
        )
    }
}
