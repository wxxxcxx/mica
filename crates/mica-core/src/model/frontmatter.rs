//! Frontmatter model: source format, byte span and normalized fields.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::Span;

/// Source syntax of a note's frontmatter block.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum FrontmatterFormat {
    #[default]
    None,
    Yaml,
    Toml,
    Json,
}

/// Normalized frontmatter values plus the raw format and byte span.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Frontmatter {
    pub format: FrontmatterFormat,
    pub span: Option<Span>,
    pub title: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub cover: Option<String>,
    pub icon: Option<String>,
    pub favorite: bool,
    pub extra: BTreeMap<String, serde_json::Value>,
}
