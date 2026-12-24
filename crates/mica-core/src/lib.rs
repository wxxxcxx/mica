//! mica-core: parse Markdown notes into metadata (tags, dates, links).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use serde::Serialize;
use std::collections::BTreeSet;

pub mod error;
pub mod model;
pub mod parse;

pub use error::{Diagnostic, DiagnosticKind, MicaError};
pub use model::{
    AssetKind, AssetRef, CodeBlock, Frontmatter, FrontmatterFormat, Heading, LinkKind,
    LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, Span, TagOccurrence, TaskItem,
};
pub use parse::{FrontmatterExtraction, extract_frontmatter};

/// Metadata extracted from one Markdown note.
#[derive(Debug, Default, Clone, Serialize)]
pub struct NoteMeta {
    /// Note title (first H1, else file stem).
    pub title: String,
    /// Tags from frontmatter `tags:` and inline `#tag`.
    pub tags: BTreeSet<String>,
    /// Dates from frontmatter (`created`, `updated`, ...) and inline dates.
    pub dates: BTreeSet<String>,
    /// Outgoing `[[wiki links]]` / `[md](links)` targets.
    pub links: BTreeSet<String>,
}

/// Parse a Markdown document into [`NoteMeta`]. Skeleton: frontmatter + `[[links]]` + `#tags`.
pub fn parse_note(source: &str) -> NoteMeta {
    let mut meta = NoteMeta::default();
    let mut body = source;

    // YAML-ish frontmatter between leading `---` fences.
    if let Some(rest) = source.strip_prefix("---\n")
        && let Some(end) = rest.find("\n---\n")
    {
        for line in rest[..end].lines() {
            if let Some((k, v)) = line.split_once(':') {
                let (k, v) = (k.trim(), v.trim().trim_matches('"'));
                match k {
                    "tags" => {
                        for t in v.trim_matches(['[', ']']).split(',') {
                            let t = t.trim();
                            if !t.is_empty() {
                                meta.tags.insert(t.to_string());
                            }
                        }
                    }
                    "created" | "updated" | "date" if !v.is_empty() => {
                        meta.dates.insert(v.to_string());
                    }
                    _ => {}
                }
            }
        }
        body = &rest[end + 5..];
    }

    for line in body.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("# ") {
            if meta.title.is_empty() {
                meta.title = rest.trim().to_string();
            }
            continue;
        }
        // [[wiki links]] and [[target|alias]]
        let mut rest = line;
        while let Some(start) = rest.find("[[") {
            let after = &rest[start + 2..];
            let Some(end) = after.find("]]") else { break };
            let target = after[..end].split('|').next().unwrap_or("").trim();
            if !target.is_empty() {
                meta.links.insert(target.to_string());
            }
            rest = &after[end + 2..];
        }
    }

    meta
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_frontmatter_links_and_title() {
        let src = concat!(
            "---\ntags: [notes, rust]\ncreated: 2026-12-24\n---\n",
            "# Mica\n\nSee [[Slipbox]] and [[Other|alias]].\n"
        );
        let meta = parse_note(src);
        assert_eq!(meta.title, "Mica");
        assert!(meta.tags.contains("notes"));
        assert!(meta.tags.contains("rust"));
        assert!(meta.dates.contains("2026-12-24"));
        assert!(meta.links.contains("Slipbox"));
        assert!(meta.links.contains("Other"));
    }
}
