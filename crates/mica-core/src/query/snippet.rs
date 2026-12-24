//! UTF-8 safe raw-body snippet extraction for search results.

use crate::parse::extract_frontmatter;

/// Build a plain-text excerpt centered on the earliest query-token match.
///
/// The excerpt is always cut from the raw Markdown body (never from FTS token
/// streams), so CJK bigram tokenization artifacts cannot leak into results.
pub(crate) fn extract_snippet(
    raw_content: &str,
    raw_query: &str,
    max_chars: usize,
) -> Option<String> {
    if max_chars == 0 {
        return None;
    }
    let body = extract_frontmatter(raw_content).body;
    let collapsed = collapse_whitespace(body);
    if collapsed.is_empty() {
        return None;
    }
    let chars: Vec<char> = collapsed.chars().collect();
    let mut lower_chars = Vec::with_capacity(chars.len());
    let mut lower_to_orig = Vec::with_capacity(chars.len());
    for (idx, ch) in chars.iter().enumerate() {
        for lower in ch.to_lowercase() {
            lower_chars.push(lower);
            lower_to_orig.push(idx);
        }
    }
    let terms: Vec<Vec<char>> = raw_query
        .split_whitespace()
        .map(|term| term.to_lowercase().chars().collect())
        .filter(|term: &Vec<char>| !term.is_empty())
        .collect();
    let hit = find_earliest(&lower_chars, &terms).map(|(pos, len)| {
        let start = lower_to_orig.get(pos).copied().unwrap_or(0);
        let last = lower_to_orig.get(pos + len - 1).copied().unwrap_or(start);
        (start, last.saturating_sub(start) + 1)
    });
    let total = chars.len();
    let (start, end) = window(hit, total, max_chars);
    let mut out = String::new();
    if start > 0 {
        out.push_str("...");
    }
    out.extend(&chars[start..end]);
    if end < total {
        out.push_str("...");
    }
    Some(out)
}

fn collapse_whitespace(body: &str) -> String {
    body.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn find_earliest(text: &[char], terms: &[Vec<char>]) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    for term in terms {
        if term.is_empty() || term.len() > text.len() {
            continue;
        }
        let Some(pos) = text.windows(term.len()).position(|w| w == term.as_slice()) else {
            continue;
        };
        let replace = match best {
            None => true,
            Some((best_pos, best_len)) => {
                pos < best_pos || (pos == best_pos && term.len() > best_len)
            }
        };
        if replace {
            best = Some((pos, term.len()));
        }
    }
    best
}

fn window(hit: Option<(usize, usize)>, total: usize, max_chars: usize) -> (usize, usize) {
    let Some((pos, len)) = hit else {
        return (0, max_chars.min(total));
    };
    let center = pos + len / 2;
    let mut start = center.saturating_sub(max_chars / 2);
    if start + max_chars > total {
        start = total.saturating_sub(max_chars);
    }
    let end = (start + max_chars).min(total);
    (start, end)
}
