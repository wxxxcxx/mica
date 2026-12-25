//! Parsing entry points: frontmatter, body elements and full note assembly.

pub mod body;
pub mod frontmatter;
pub mod inline;

pub(crate) use frontmatter::frontmatter_raw_map;
pub use frontmatter::{FrontmatterExtraction, extract_frontmatter};

use crate::model::{
    AssetKind, AssetRef, NoteId, NoteTimestamps, ParsedNote, Span, is_http_cover_url,
    is_preset_cover,
};

/// Normalize an optional trimmed string into an owned non-empty value.
pub(crate) fn non_empty(value: &str) -> Option<String> {
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

/// Subtract `excluded` spans from `run`, returning sorted non-empty remainders.
pub(crate) fn subtract_spans(run: Span, excluded: &[Span]) -> Vec<Span> {
    let mut clipped: Vec<Span> = excluded
        .iter()
        .filter(|span| span.end > run.start && span.start < run.end)
        .map(|span| Span {
            start: span.start.max(run.start),
            end: span.end.min(run.end),
        })
        .collect();
    clipped.sort_by_key(|span| span.start);
    let mut out = Vec::new();
    let mut cursor = run.start;
    for span in clipped {
        if span.start > cursor {
            out.push(Span {
                start: cursor,
                end: span.start,
            });
        }
        cursor = cursor.max(span.end);
    }
    if cursor < run.end {
        out.push(Span {
            start: cursor,
            end: run.end,
        });
    }
    out
}

/// Extract raw destinations of Markdown links (not images) in document order.
///
/// Used by full-vault attachment reference scans so links to non-Markdown
/// assets are not lost by note-link filtering.
pub(crate) fn extract_markdown_link_targets(content: &str) -> Vec<String> {
    use pulldown_cmark::{Event, Options, Parser, Tag};

    let extraction = extract_frontmatter(content);
    let options =
        Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    Parser::new_ext(extraction.body, options)
        .filter_map(|event| match event {
            Event::Start(Tag::Link { dest_url, .. }) => Some(dest_url.to_string()),
            _ => None,
        })
        .collect()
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

    let mut assets = elements.assets;
    if let Some(cover) = frontmatter.cover.as_deref().map(str::trim)
        && !cover.is_empty()
        && !is_http_cover_url(cover)
        && !is_preset_cover(cover)
    {
        assets.push(AssetRef {
            kind: AssetKind::FrontmatterCover,
            target: cover.to_owned(),
            alt: None,
            span: frontmatter.span.unwrap_or(Span { start: 0, end: 0 }),
        });
    }

    ParsedNote {
        id,
        title,
        frontmatter,
        timestamps,
        headings: elements.headings,
        tags: elements.tags,
        links: elements.links,
        assets,
        tasks: elements.tasks,
        code_blocks: elements.code_blocks,
        diagnostics: extraction.diagnostics,
    }
}
