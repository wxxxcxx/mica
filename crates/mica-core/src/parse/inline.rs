//! Inline scanning for `[[wikilinks]]`, `![[embeds]]` and `#tags` inside text runs.
//!
//! The scanner only sees raw source slices covered by `pulldown-cmark` text
//! events, so code blocks, inline code, HTML and link destinations never reach
//! it. Scanning the raw slice keeps byte spans exact even when the decoded
//! text contains entities or backslash escapes.

use super::non_empty;
use crate::model::{AssetKind, AssetRef, LinkKind, LinkOccurrence, Span, TagOccurrence};

/// Inline elements collected from one contiguous text run.
#[derive(Debug, Default)]
pub struct InlineElements {
    pub links: Vec<LinkOccurrence>,
    pub assets: Vec<AssetRef>,
    pub tags: Vec<TagOccurrence>,
}

/// Scan one text fragment starting at `base_offset` in the original source.
///
/// When `allow_tags` is false, `#tag` candidates are ignored (for example
/// inside Markdown headings).
pub fn scan_inline(text: &str, base_offset: usize, allow_tags: bool) -> InlineElements {
    let mut out = InlineElements::default();
    let mut i = 0usize;
    while i < text.len() {
        let rest = &text[i..];
        let ch = match rest.chars().next() {
            Some(ch) => ch,
            None => break,
        };
        if ch == '\\' {
            i += ch.len_utf8();
            if let Some(escaped) = text[i..].chars().next() {
                i += escaped.len_utf8();
            }
            continue;
        }
        if rest.starts_with("![[")
            && let Some(rel) = rest[3..].find("]]")
        {
            let close = i + 3 + rel;
            let end = close + 2;
            push_embed(
                &mut out,
                &text[i + 3..close],
                base_offset + i,
                base_offset + end,
            );
            i = end;
            continue;
        }
        if rest.starts_with("[[")
            && !(i > 0 && text.as_bytes()[i - 1] == b'!')
            && let Some(rel) = rest[2..].find("]]")
        {
            let close = i + 2 + rel;
            let end = close + 2;
            push_wiki_link(
                &mut out,
                &text[i + 2..close],
                base_offset + i,
                base_offset + end,
            );
            i = end;
            continue;
        }
        if ch == '#' && allow_tags && tag_boundary_ok(text, i) {
            let (tag_end, tag) = scan_tag(text, i + 1);
            if let Some(tag) = tag {
                out.tags.push(TagOccurrence {
                    tag,
                    span: Span {
                        start: base_offset + i,
                        end: base_offset + tag_end,
                    },
                });
                i = tag_end;
                continue;
            }
        }
        i += ch.len_utf8();
    }
    out
}

fn push_embed(out: &mut InlineElements, inner: &str, start: usize, end: usize) {
    let (target, alt) = match inner.split_once('|') {
        Some((target, alt)) => (target.trim(), Some(alt.trim())),
        None => (inner.trim(), None),
    };
    // Heading embeds (`![[#heading]]`) are unsupported, same as heading links.
    if target.is_empty() || target.contains('#') {
        return;
    }
    out.assets.push(AssetRef {
        kind: AssetKind::WikiEmbed,
        target: target.to_string(),
        alt: alt.and_then(non_empty),
        span: Span { start, end },
    });
}

fn push_wiki_link(out: &mut InlineElements, inner: &str, start: usize, end: usize) {
    let (target, alias) = match inner.split_once('|') {
        Some((target, alias)) => (target.trim(), Some(alias.trim())),
        None => (inner.trim(), None),
    };
    // Heading links (`[[note#heading]]`) are not supported; leave the
    // brackets as literal text instead of indexing a broken link.
    if target.is_empty() || target.contains('#') {
        return;
    }
    out.links.push(LinkOccurrence {
        kind: LinkKind::Wiki,
        raw_target: target.to_string(),
        heading: None,
        alias: alias.and_then(non_empty),
        span: Span { start, end },
    });
}

/// A `#` may start a tag at the beginning of text or after whitespace/punctuation
/// that is neither alphanumeric nor `/`, `:` or another `#`. CJK text is
/// written without spaces, so a tag glued to a Han/Kana/Hangul character
/// (`中文#标签`) is also a tag — matching the web editor's completion and
/// decoration rules; ASCII words (`C#`, `example.com#frag`) are not.
fn tag_boundary_ok(text: &str, hash_idx: usize) -> bool {
    match text[..hash_idx].chars().next_back() {
        None => true,
        Some(prev) => {
            prev.is_whitespace()
                || is_cjk(prev)
                || (!prev.is_alphanumeric() && prev != '/' && prev != ':' && prev != '#')
        }
    }
}

fn is_cjk(ch: char) -> bool {
    matches!(ch,
        '\u{3400}'..='\u{4dbf}'
        | '\u{4e00}'..='\u{9fff}'
        | '\u{f900}'..='\u{faff}'
        | '\u{3040}'..='\u{30ff}'
        | '\u{ac00}'..='\u{d7af}')
}

fn is_tag_char(ch: char) -> bool {
    ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/')
}

/// Return the byte end (exclusive, in `text` coordinates) and the normalized tag.
fn scan_tag(text: &str, body_start: usize) -> (usize, Option<String>) {
    let mut body_end = body_start;
    for (rel, ch) in text[body_start..].char_indices() {
        if is_tag_char(ch) {
            body_end = body_start + rel + ch.len_utf8();
        } else {
            break;
        }
    }
    while body_end > body_start && text.as_bytes()[body_end - 1] == b'/' {
        body_end -= 1;
    }
    let body = &text[body_start..body_end];
    if body.is_empty() || body.starts_with('/') || body.chars().all(|c| c.is_numeric()) {
        return (body_start, None);
    }
    (body_end, Some(body.to_string()))
}
