//! Markdown body extraction built on `pulldown-cmark` offset events.

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

use super::inline::scan_inline;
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

struct CodeState {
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

/// Extract body elements from `body`, shifting all spans by `body_offset`.
pub fn extract_body(body: &str, body_offset: usize) -> BodyElements {
    let options =
        Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let parser = Parser::new_ext(body, options).into_offset_iter();
    let mut out = BodyElements::default();
    let mut heading: Option<HeadingState> = None;
    let mut code: Option<CodeState> = None;
    let mut in_code_block = false;
    let mut image_depth = 0usize;
    let mut images: Vec<ImageState> = Vec::new();
    let mut links: Vec<LinkState> = Vec::new();
    let mut items: Vec<ItemState> = Vec::new();
    let mut pending = String::new();
    let mut pending_start = 0usize;
    let mut pending_end = 0usize;

    for (event, range) in parser {
        if !matches!(&event, Event::Text(_)) {
            flush_pending(
                &mut pending,
                &mut pending_start,
                &mut pending_end,
                body_offset,
                &mut out,
            );
        }
        match event {
            Event::Text(text) => {
                let eligible = !in_code_block && heading.is_none() && image_depth == 0;
                if let Some(state) = heading.as_mut() {
                    state.text.push_str(&text);
                }
                if let Some(state) = images.last_mut() {
                    state.alt.push_str(&text);
                }
                if let Some(state) = links.last_mut() {
                    state.text.push_str(&text);
                }
                if let Some(state) = items.last_mut()
                    && state.checked.is_some()
                {
                    state.text.push_str(&text);
                }
                if eligible {
                    if pending.is_empty() {
                        pending.push_str(&text);
                        pending_start = range.start;
                        pending_end = range.end;
                    } else if range.start == pending_end {
                        pending.push_str(&text);
                        pending_end = range.end;
                    } else {
                        flush_pending(
                            &mut pending,
                            &mut pending_start,
                            &mut pending_end,
                            body_offset,
                            &mut out,
                        );
                        pending.push_str(&text);
                        pending_start = range.start;
                        pending_end = range.end;
                    }
                }
            }
            Event::Code(code) => {
                if let Some(state) = heading.as_mut() {
                    state.text.push_str(&code);
                }
                if let Some(state) = links.last_mut() {
                    state.text.push_str(&code);
                }
                if let Some(state) = items.last_mut()
                    && state.checked.is_some()
                {
                    state.text.push_str(&code);
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                append_space(&mut heading.as_mut().map(|state| &mut state.text));
                append_space(&mut links.last_mut().map(|state| &mut state.text));
                append_space(&mut items.last_mut().map(|state| &mut state.text));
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
                    in_code_block = true;
                    code = Some(CodeState {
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
                    in_code_block = false;
                    if let Some(state) = code.take() {
                        out.code_blocks.push(CodeBlock {
                            language: state.language,
                            span: make_span(state.start, range.end, body, body_offset),
                        });
                    }
                }
                TagEnd::Image => {
                    image_depth = image_depth.saturating_sub(1);
                    if let Some(state) = images.pop() {
                        let alt = state.alt.trim();
                        out.assets.push(AssetRef {
                            kind: AssetKind::MarkdownImage,
                            target: state.target.trim().to_string(),
                            alt: (!alt.is_empty()).then(|| alt.to_string()),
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
                        let alias = state.text.trim();
                        out.links.push(LinkOccurrence {
                            kind: LinkKind::Markdown,
                            raw_target,
                            heading,
                            alias: (!alias.is_empty()).then(|| alias.to_string()),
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
    flush_pending(
        &mut pending,
        &mut pending_start,
        &mut pending_end,
        body_offset,
        &mut out,
    );
    out
}

fn append_space(target: &mut Option<&mut String>) {
    if let Some(text) = target.as_deref_mut() {
        text.push(' ');
    }
}

fn flush_pending(
    pending: &mut String,
    pending_start: &mut usize,
    pending_end: &mut usize,
    body_offset: usize,
    out: &mut BodyElements,
) {
    if pending.is_empty() {
        return;
    }
    let scan = scan_inline(pending, body_offset + *pending_start, true);
    out.links.extend(scan.links);
    out.assets.extend(scan.assets);
    out.tags.extend(scan.tags);
    pending.clear();
    *pending_start = 0;
    *pending_end = 0;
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
    let heading = heading
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Some((path.to_string(), heading))
}
