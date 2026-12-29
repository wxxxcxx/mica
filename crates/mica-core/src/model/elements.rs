//! Body element models extracted from Markdown content.

use serde::{Deserialize, Serialize};

use super::Span;

/// A Markdown heading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub span: Span,
}

/// An inline `#tag` occurrence (without the leading `#`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagOccurrence {
    pub tag: String,
    pub span: Span,
}

/// Syntax used by an outgoing link.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LinkKind {
    Wiki,
    Markdown,
}

/// An outgoing link occurrence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkOccurrence {
    pub kind: LinkKind,
    pub raw_target: String,
    /// Fragment after `#` in a Markdown link destination (ignored for
    /// resolution; never produced for Wikilinks, which have no heading links).
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub span: Span,
}

/// Syntax used by an embedded asset reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AssetKind {
    MarkdownImage,
    WikiEmbed,
    FrontmatterCover,
}

/// An embedded image or attachment reference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetRef {
    pub kind: AssetKind,
    pub target: String,
    pub alt: Option<String>,
    pub span: Span,
}

/// A task-list item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskItem {
    pub checked: bool,
    pub text: String,
    pub span: Span,
}

/// A fenced or indented code block with optional language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodeBlock {
    pub language: Option<String>,
    pub span: Span,
}
