//! Core domain models: identifiers, spans, timestamps, frontmatter and parsed notes.

pub mod elements;
mod fields;
pub mod frontmatter;

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::error::{Diagnostic, MicaError};

pub use elements::{
    AssetKind, AssetRef, CodeBlock, Heading, LinkKind, LinkOccurrence, TagOccurrence, TaskItem,
};
pub use fields::{is_http_cover_url, is_preset_cover, validate_cover, validate_icon};
pub use frontmatter::{Frontmatter, FrontmatterFormat};

/// Vault-relative note path with normalized `/` separators.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct NoteId(String);

impl NoteId {
    /// Normalize a raw path into a note id.
    ///
    /// Backslashes become `/`; leading `./`, `/`, empty and `.` segments are
    /// dropped; empty paths and any `..` segment are rejected.
    pub fn new(raw: impl Into<String>) -> Result<Self, MicaError> {
        let raw = raw.into();
        let replaced = raw.trim().replace('\\', "/");
        let mut segments = Vec::new();
        for segment in replaced.split('/') {
            match segment {
                "" | "." => {}
                ".." => return Err(MicaError::InvalidNoteId(raw)),
                other => segments.push(other),
            }
        }
        if segments.is_empty() {
            return Err(MicaError::InvalidNoteId(raw));
        }
        Ok(Self(segments.join("/")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// File name without a trailing `.md` suffix (case-insensitive).
    pub fn stem(&self) -> &str {
        let file = self.0.rsplit('/').next().unwrap_or(&self.0);
        match file.len().checked_sub(3) {
            Some(cut) if file.is_char_boundary(cut) && file[cut..].eq_ignore_ascii_case(".md") => {
                &file[..cut]
            }
            _ => file,
        }
    }

    /// Directory portion of the id, or `""` for root-level notes.
    pub fn parent_dir(&self) -> &str {
        match self.0.rfind('/') {
            Some(idx) => &self.0[..idx],
            None => "",
        }
    }

    /// Case-insensitive matching key.
    pub fn normalized_key(&self) -> String {
        self.0.to_lowercase()
    }
}

impl std::fmt::Display for NoteId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// UTF-8 byte range in the original source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

/// Effective timestamps of a note.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteTimestamps {
    pub created: Option<String>,
    pub updated: Option<String>,
}

/// Fully parsed note with frontmatter, body elements and diagnostics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedNote {
    pub id: NoteId,
    pub title: String,
    pub frontmatter: Frontmatter,
    pub timestamps: NoteTimestamps,
    pub headings: Vec<Heading>,
    pub tags: Vec<TagOccurrence>,
    pub links: Vec<LinkOccurrence>,
    pub assets: Vec<AssetRef>,
    pub tasks: Vec<TaskItem>,
    pub code_blocks: Vec<CodeBlock>,
    pub diagnostics: Vec<Diagnostic>,
}

impl ParsedNote {
    /// All tags from frontmatter and body, deduplicated and sorted.
    pub fn all_tags(&self) -> BTreeSet<String> {
        let mut tags = BTreeSet::new();
        tags.extend(self.frontmatter.tags.iter().cloned());
        tags.extend(self.tags.iter().map(|occurrence| occurrence.tag.clone()));
        tags
    }
}
