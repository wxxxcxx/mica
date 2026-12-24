//! Unlinked plain-text mention detection over the in-memory index.

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::{IndexedNote, VaultIndex};
use crate::model::{NoteId, Span};
use crate::parse::body::extract_plain_mention_ranges;
use crate::parse::extract_frontmatter;
use crate::store::VaultStore;

/// One unlinked plain-text mention of `target_id` found in `source_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnlinkedMention {
    pub source_id: NoteId,
    pub source_title: String,
    pub target_id: NoteId,
    pub matched_text: String,
    pub span: Span,
    pub snippet: String,
}

/// Outcome of converting one unlinked mention into a wiki link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkMentionReport {
    pub source_id: NoteId,
    pub target_id: NoteId,
    pub replacement: String,
    pub span: Span,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
}

/// Find plain-text mentions of `target_id` across every other indexed note.
pub fn find_unlinked_mentions(
    index: &VaultIndex,
    store: &VaultStore,
    target_id: &NoteId,
) -> Result<Vec<UnlinkedMention>, MicaError> {
    let target = index
        .get_note(target_id)
        .ok_or_else(|| MicaError::NoteNotFound(target_id.clone()))?;
    let terms = target_terms(target);
    if terms.is_empty() {
        return Ok(Vec::new());
    }

    let mut mentions = Vec::new();
    for (source_id, source) in index.notes() {
        if source_id == target_id {
            continue;
        }
        let (content, _hash) = store.read_note(source_id)?;
        let extraction = extract_frontmatter(&content);
        let ranges = extract_plain_mention_ranges(extraction.body, extraction.body_offset);
        for range in ranges {
            for span in find_matches_in_range(&content, range, &terms) {
                mentions.push(UnlinkedMention {
                    source_id: source_id.clone(),
                    source_title: source.summary.title.clone(),
                    target_id: target_id.clone(),
                    matched_text: content[span.start..span.end].to_string(),
                    span,
                    snippet: build_snippet(&content, span),
                });
            }
        }
    }
    mentions.sort_by(|left, right| {
        left.source_id
            .cmp(&right.source_id)
            .then_with(|| left.span.start.cmp(&right.span.start))
    });
    Ok(mentions)
}

/// Collect trimmed, deduplicated titles/aliases of length >= 2 chars, longest first.
fn target_terms(note: &IndexedNote) -> Vec<String> {
    let mut terms = Vec::new();
    let mut seen = Vec::new();
    for raw in std::iter::once(&note.summary.title).chain(note.summary.aliases.iter()) {
        let trimmed = raw.trim();
        if trimmed.chars().count() < 2 {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        terms.push(trimmed.to_string());
    }
    terms.sort_by(|left, right| {
        right
            .chars()
            .count()
            .cmp(&left.chars().count())
            .then_with(|| left.cmp(right))
    });
    terms
}

/// Greedy, non-overlapping, case-insensitive matches inside one safe range.
fn find_matches_in_range(content: &str, range: Span, terms: &[String]) -> Vec<Span> {
    let mut matches = Vec::new();
    let mut pos = range.start;
    while pos < range.end {
        let mut advanced = false;
        for term in terms {
            let Some(length) = match_length(&content[pos..range.end], term) else {
                continue;
            };
            let end = pos + length;
            if !boundary_ok(content, pos, end, term) {
                continue;
            }
            matches.push(Span { start: pos, end });
            pos = end;
            advanced = true;
            break;
        }
        if !advanced {
            let Some(ch) = content[pos..range.end].chars().next() else {
                break;
            };
            pos += ch.len_utf8();
        }
    }
    matches
}

/// Byte length of `term` matched at the start of `haystack`, case-insensitively.
fn match_length(haystack: &str, term: &str) -> Option<usize> {
    let mut matched = 0usize;
    let mut hay_chars = haystack.char_indices();
    for term_char in term.chars() {
        let (index, hay_char) = hay_chars.next()?;
        if !char_eq_ignore_case(hay_char, term_char) {
            return None;
        }
        matched = index + hay_char.len_utf8();
    }
    Some(matched)
}

pub(crate) fn char_eq_ignore_case(left: char, right: char) -> bool {
    left == right || left.to_lowercase().eq(right.to_lowercase())
}

/// ASCII terms require non-ASCII-alphanumeric neighbors; CJK needs no boundaries.
fn boundary_ok(content: &str, start: usize, end: usize, term: &str) -> bool {
    let ascii_term = term.is_ascii();
    let check_before = ascii_term
        || term
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric());
    let check_after = ascii_term
        || term
            .chars()
            .next_back()
            .is_some_and(|ch| ch.is_ascii_alphanumeric());
    let before_blocked = check_before
        && content[..start]
            .chars()
            .next_back()
            .is_some_and(|ch| ch.is_ascii_alphanumeric());
    let after_blocked = check_after
        && content[end..]
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric());
    !before_blocked && !after_blocked
}

pub(crate) fn str_eq_ignore_case(left: &str, right: &str) -> bool {
    let mut left_chars = left.chars();
    let mut right_chars = right.chars();
    loop {
        match (left_chars.next(), right_chars.next()) {
            (None, None) => return true,
            (Some(left_char), Some(right_char)) if char_eq_ignore_case(left_char, right_char) => {}
            _ => return false,
        }
    }
}

/// About 40 chars of context on both sides, newlines replaced with spaces.
fn build_snippet(content: &str, span: Span) -> String {
    const RADIUS: usize = 40;
    let start = content[..span.start]
        .char_indices()
        .rev()
        .nth(RADIUS - 1)
        .map_or(0, |(index, _)| index);
    let end = content[span.end..]
        .char_indices()
        .nth(RADIUS)
        .map_or(content.len(), |(index, _)| span.end + index);
    content[start..end].replace(['\n', '\r'], " ")
}
