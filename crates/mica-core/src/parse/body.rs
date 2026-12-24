//! Markdown body extraction built on `pulldown-cmark` offset events.

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

use super::inline::scan_inline;
use super::{non_empty, subtract_spans};
use crate::model::{
    AssetKind, AssetRef, CodeBlock, Heading, LinkKind, LinkOccurrence, Span, TagOccurrence,
    TaskItem,
};

/// All elements extracted from a note body.
#[derive(Debug, Default)]
pub struct BodyElements {
    pub headings: Vec<Heading>,
    pub tags: Vec<TagOccurrence>,
    pub links: Vec<LinkOccurrence>,
    pub assets: Vec<AssetRef>,
    pub tasks: Vec<TaskItem>,
    pub code_blocks: Vec<CodeBlock>,
}

struct HeadingState {
    level: u8,
    start: usize,
    end: usize,
    text: String,
}

struct CodeBlockState {
    language: Option<String>,
    start: usize,
}

struct ImageState {
    target: String,
    start: usize,
    end: usize,
    alt: String,
}

struct LinkState {
    target: String,
    start: usize,
    end: usize,
    text: String,
}

struct ItemState {
    start: usize,
    end: usize,
    checked: Option<bool>,
    text: String,
}

/// A contiguous range of `pulldown-cmark` text events, kept in body coordinates.
struct TextRun {
    start: usize,
    end: usize,
}

impl TextRun {
    fn flush(self, body: &str, body_offset: usize, out: &mut BodyElements) {
        let text = &body[self.start..self.end];
        let scan = scan_inline(text, body_offset + self.start, true);
        out.links.extend(scan.links);
        out.assets.extend(scan.assets);
        out.tags.extend(scan.tags);
    }
}

/// Extract body elements from `body`, shifting all spans by `body_offset`.
pub fn extract_body(body: &str, body_offset: usize) -> BodyElements {
    let options =
        Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let parser = Parser::new_ext(body, options).into_offset_iter();
    let mut out = BodyElements::default();
    let mut heading: Option<HeadingState> = None;
    let mut code_block: Option<CodeBlockState> = None;
    let mut image_depth = 0usize;
    let mut images: Vec<ImageState> = Vec::new();
    let mut links: Vec<LinkState> = Vec::new();
    let mut items: Vec<ItemState> = Vec::new();
    let mut pending: Option<TextRun> = None;

    for (event, range) in parser {
        if !matches!(&event, Event::Text(_)) {
            flush_run(&mut pending, body, body_offset, &mut out);
        }
        match event {
            Event::Text(text) => {
                append_active(&text, &mut heading, &mut images, &mut links, &mut items);
                let eligible = code_block.is_none() && heading.is_none() && image_depth == 0;
                if eligible
                    && let Some((start, end)) = effective_text_range(range.start, range.end, body)
                {
                    push_run(&mut pending, start, end, body, body_offset, &mut out);
                }
            }
            Event::Code(code) => {
                append_active(&code, &mut heading, &mut images, &mut links, &mut items);
            }
            Event::SoftBreak | Event::HardBreak => {
                append_active(" ", &mut heading, &mut images, &mut links, &mut items);
            }
            Event::Start(tag) => match tag {
                Tag::Heading { level, .. } => {
                    heading = Some(HeadingState {
                        level: heading_level(level),
                        start: range.start,
                        end: range.end,
                        text: String::new(),
                    });
                }
                Tag::CodeBlock(kind) => {
                    code_block = Some(CodeBlockState {
                        language: code_language(kind),
                        start: range.start,
                    });
                }
                Tag::Image { dest_url, .. } => {
                    image_depth += 1;
                    images.push(ImageState {
                        target: dest_url.to_string(),
                        start: range.start,
                        end: range.end,
                        alt: String::new(),
                    });
                }
                Tag::Link { dest_url, .. } => {
                    links.push(LinkState {
                        target: dest_url.to_string(),
                        start: range.start,
                        end: range.end,
                        text: String::new(),
                    });
                }
                Tag::Item => {
                    items.push(ItemState {
                        start: range.start,
                        end: range.end,
                        checked: None,
                        text: String::new(),
                    });
                }
                _ => {}
            },
            Event::TaskListMarker(checked) => {
                if let Some(state) = items.last_mut() {
                    state.checked = Some(checked);
                }
            }
            Event::End(tag_end) => match tag_end {
                TagEnd::Heading(_) => {
                    if let Some(state) = heading.take() {
                        let text = state.text.trim().to_string();
                        out.headings.push(Heading {
                            level: state.level,
                            text,
                            span: make_span(
                                state.start,
                                range.end.max(state.end),
                                body,
                                body_offset,
                            ),
                        });
                    }
                }
                TagEnd::CodeBlock => {
                    if let Some(state) = code_block.take() {
                        out.code_blocks.push(CodeBlock {
                            language: state.language,
                            span: make_span(state.start, range.end, body, body_offset),
                        });
                    }
                }
                TagEnd::Image => {
                    image_depth = image_depth.saturating_sub(1);
                    if let Some(state) = images.pop() {
                        out.assets.push(AssetRef {
                            kind: AssetKind::MarkdownImage,
                            target: state.target.trim().to_string(),
                            alt: non_empty(state.alt.trim()),
                            span: make_span(
                                state.start,
                                range.end.max(state.end),
                                body,
                                body_offset,
                            ),
                        });
                    }
                }
                TagEnd::Link => {
                    if let Some(state) = links.pop()
                        && let Some((raw_target, heading)) = parse_local_link(&state.target)
                    {
                        out.links.push(LinkOccurrence {
                            kind: LinkKind::Markdown,
                            raw_target,
                            heading,
                            alias: non_empty(state.text.trim()),
                            span: make_span(
                                state.start,
                                range.end.max(state.end),
                                body,
                                body_offset,
                            ),
                        });
                    }
                }
                TagEnd::Item => {
                    if let Some(state) = items.pop()
                        && let Some(checked) = state.checked
                    {
                        out.tasks.push(TaskItem {
                            checked,
                            text: state.text.trim().to_string(),
                            span: make_span(
                                state.start,
                                range.end.max(state.end),
                                body,
                                body_offset,
                            ),
                        });
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    flush_run(&mut pending, body, body_offset, &mut out);
    out
}

/// Collect linkable plain-text ranges in `body`, shifted by `body_offset`.
///
/// Code blocks, inline code, headings, images, HTML, Markdown link text and
/// inline `[[wikilinks]]`, `![[embeds]]` and `#tags` are excluded so callers
/// can safely search the returned ranges for unlinked plain-text mentions.
pub(crate) fn extract_plain_mention_ranges(body: &str, body_offset: usize) -> Vec<Span> {
    let options =
        Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let parser = Parser::new_ext(body, options).into_offset_iter();
    let mut ranges = Vec::new();
    let mut heading_depth = 0usize;
    let mut code_block = false;
    let mut image_depth = 0usize;
    let mut link_depth = 0usize;
    let mut html_depth = 0usize;
    let mut pending: Option<TextRun> = None;

    for (event, range) in parser {
        let eligible = matches!(&event, Event::Text(_))
            && !code_block
            && heading_depth == 0
            && image_depth == 0
            && link_depth == 0
            && html_depth == 0;
        if !eligible {
            flush_mention_run(&mut pending, body, body_offset, &mut ranges);
        }
        match event {
            Event::Text(_) if eligible => {
                if let Some((start, end)) = effective_text_range(range.start, range.end, body) {
                    match pending.as_mut() {
                        Some(run) if run.end == start => run.end = end,
                        Some(_) => {
                            flush_mention_run(&mut pending, body, body_offset, &mut ranges);
                            pending = Some(TextRun { start, end });
                        }
                        None => pending = Some(TextRun { start, end }),
                    }
                }
            }
            Event::Start(tag) => match tag {
                Tag::Heading { .. } => heading_depth += 1,
                Tag::CodeBlock(_) => code_block = true,
                Tag::Image { .. } => image_depth += 1,
                Tag::Link { .. } => link_depth += 1,
                _ => {}
            },
            Event::End(tag_end) => match tag_end {
                TagEnd::Heading(_) => heading_depth = heading_depth.saturating_sub(1),
                TagEnd::CodeBlock => code_block = false,
                TagEnd::Image => image_depth = image_depth.saturating_sub(1),
                TagEnd::Link => link_depth = link_depth.saturating_sub(1),
                _ => {}
            },
            Event::InlineHtml(tag) => {
                if tag.starts_with("</") {
                    html_depth = html_depth.saturating_sub(1);
                } else if !tag.ends_with("/>") && !is_void_html_tag(&tag) {
                    html_depth += 1;
                }
            }
            _ => {}
        }
    }
    flush_mention_run(&mut pending, body, body_offset, &mut ranges);
    ranges
}

fn flush_mention_run(
    pending: &mut Option<TextRun>,
    body: &str,
    body_offset: usize,
    ranges: &mut Vec<Span>,
) {
    let Some(run) = pending.take() else {
        return;
    };
    let text = &body[run.start..run.end];
    let scan = scan_inline(text, body_offset + run.start, true);
    let mut excluded = Vec::new();
    excluded.extend(scan.links.into_iter().map(|link| link.span));
    excluded.extend(scan.assets.into_iter().map(|asset| asset.span));
    excluded.extend(scan.tags.into_iter().map(|tag| tag.span));
    ranges.extend(subtract_spans(
        Span {
            start: body_offset + run.start,
            end: body_offset + run.end,
        },
        &excluded,
    ));
}

fn is_void_html_tag(tag: &str) -> bool {
    let name = tag
        .trim_start_matches('<')
        .split(|ch: char| ch.is_whitespace() || ch == '>' || ch == '/')
        .next()
        .unwrap_or("");
    matches!(
        name.to_ascii_lowercase().as_str(),
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

fn append_active(
    text: &str,
    heading: &mut Option<HeadingState>,
    images: &mut [ImageState],
    links: &mut [LinkState],
    items: &mut [ItemState],
) {
    if let Some(state) = heading.as_mut() {
        state.text.push_str(text);
    }
    if let Some(state) = images.last_mut() {
        state.alt.push_str(text);
    }
    if let Some(state) = links.last_mut() {
        state.text.push_str(text);
    }
    if let Some(state) = items.last_mut()
        && state.checked.is_some()
    {
        state.text.push_str(text);
    }
}

/// Trim the first character of a text event when it is escaped by a backslash
/// gap excluded from the event's source range.
fn effective_text_range(start: usize, end: usize, body: &str) -> Option<(usize, usize)> {
    let end = end.min(body.len());
    let mut start = start;
    if start >= end {
        return None;
    }
    if start > 0 && body.as_bytes()[start - 1] == b'\\' {
        let ch = body[start..end].chars().next()?;
        start += ch.len_utf8();
    }
    (start < end).then_some((start, end))
}

fn push_run(
    pending: &mut Option<TextRun>,
    start: usize,
    end: usize,
    body: &str,
    body_offset: usize,
    out: &mut BodyElements,
) {
    if let Some(run) = pending.as_mut() {
        if run.end == start {
            run.end = end;
            return;
        }
        flush_run(pending, body, body_offset, out);
    }
    *pending = Some(TextRun { start, end });
}

fn flush_run(
    pending: &mut Option<TextRun>,
    body: &str,
    body_offset: usize,
    out: &mut BodyElements,
) {
    if let Some(run) = pending.take() {
        run.flush(body, body_offset, out);
    }
}

fn make_span(start: usize, end: usize, body: &str, body_offset: usize) -> Span {
    let mut end = end.min(body.len());
    while end > start && matches!(body.as_bytes()[end - 1], b'\n' | b'\r') {
        end -= 1;
    }
    Span {
        start: start + body_offset,
        end: end + body_offset,
    }
}

fn heading_level(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn code_language(kind: CodeBlockKind<'_>) -> Option<String> {
    match kind {
        CodeBlockKind::Fenced(info) => info
            .split_whitespace()
            .next()
            .filter(|token| !token.is_empty())
            .map(str::to_string),
        CodeBlockKind::Indented => None,
    }
}

/// Convert a Markdown link destination into a local note target and optional heading.
///
/// External schemes, protocol-relative URLs, page-local anchors and non-`.md`
/// file extensions are rejected.
fn parse_local_link(dest: &str) -> Option<(String, Option<String>)> {
    let dest = dest.trim();
    if dest.is_empty() || dest.starts_with('#') || dest.starts_with("//") {
        return None;
    }
    let lower = dest.to_ascii_lowercase();
    let external = ["http://", "https://", "mailto:", "tel:"]
        .iter()
        .any(|prefix| lower.starts_with(prefix));
    if external || dest.contains("://") {
        return None;
    }
    let (path, heading) = match dest.split_once('#') {
        Some((path, heading)) => (path, Some(heading.trim())),
        None => (dest, None),
    };
    let path = path.trim();
    if path.is_empty() {
        return None;
    }
    let last_segment = path.rsplit('/').next().unwrap_or(path);
    if let Some(dot) = last_segment.rfind('.') {
        let ext = &last_segment[dot + 1..];
        if !ext.eq_ignore_ascii_case("md") {
            return None;
        }
    }
    Some((path.to_string(), heading.and_then(non_empty)))
}
