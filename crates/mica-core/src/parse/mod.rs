//! Parsing entry points: frontmatter, body elements and full note assembly.

pub mod body;
pub mod frontmatter;
pub mod inline;

pub use frontmatter::{FrontmatterExtraction, extract_frontmatter};

use crate::model::{NoteId, NoteTimestamps, ParsedNote};

/// Normalize an optional trimmed string into an owned non-empty value.
pub(crate) fn non_empty(value: &str) -> Option<String> {
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

/// Parse a complete note from raw content, applying title and timestamp fallbacks.
pub fn parse_note(
    id: NoteId,
    content: &str,
    file_timestamps: Option<NoteTimestamps>,
) -> ParsedNote {
    let extraction = extract_frontmatter(content);
    let elements = body::extract_body(extraction.body, extraction.body_offset);
    let frontmatter = extraction.frontmatter;

    let title = frontmatter
        .title
        .clone()
        .filter(|title| !title.is_empty())
        .or_else(|| {
            elements
                .headings
                .iter()
                .find(|heading| heading.level == 1 && !heading.text.is_empty())
                .map(|heading| heading.text.clone())
        })
        .unwrap_or_else(|| id.stem().to_string());

    let fallback = file_timestamps.unwrap_or_default();
    let timestamps = NoteTimestamps {
        created: frontmatter.created.clone().or(fallback.created),
        updated: frontmatter.updated.clone().or(fallback.updated),
    };

    ParsedNote {
        id,
        title,
        frontmatter,
        timestamps,
        headings: elements.headings,
        tags: elements.tags,
        links: elements.links,
        assets: elements.assets,
        tasks: elements.tasks,
        code_blocks: elements.code_blocks,
        diagnostics: extraction.diagnostics,
    }
}
