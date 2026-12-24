//! mica-core: parse Markdown notes into metadata (tags, dates, links).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod error;
pub mod model;
pub mod parse;
pub mod resolve;

pub use error::{Diagnostic, DiagnosticKind, MicaError};
pub use model::{
    AssetKind, AssetRef, CodeBlock, Frontmatter, FrontmatterFormat, Heading, LinkKind,
    LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, Span, TagOccurrence, TaskItem,
};
pub use parse::{FrontmatterExtraction, extract_frontmatter, parse_note};
pub use resolve::{LinkResolution, LinkResolver, NoteRef};
