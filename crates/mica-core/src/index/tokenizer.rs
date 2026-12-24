//! FTS5 tokenizer selection and pure-Rust CJK bigram preprocessing.

use crate::config::TokenizerKind;

/// FTS5 `tokenize=` clause value for the given tokenizer kind.
pub fn fts5_tokenize_clause(kind: TokenizerKind) -> &'static str {
    match kind {
        TokenizerKind::Trigram => "trigram",
        TokenizerKind::Unicode61 | TokenizerKind::CjkBigram => "unicode61",
    }
}

/// Preprocess text for storage in or querying against `notes_fts`.
///
/// `Unicode61` and `Trigram` leave text untouched; `CjkBigram` rewrites each
/// contiguous CJK run into overlapping 2-grams so `unicode61` can match short
/// CJK terms.
pub fn tokenize_for_fts(text: &str, kind: TokenizerKind) -> String {
    match kind {
        TokenizerKind::Unicode61 | TokenizerKind::Trigram => text.to_owned(),
        TokenizerKind::CjkBigram => tokenize_cjk_bigram(text),
    }
}

/// Build a safe FTS5 MATCH expression from a raw user query.
///
/// Returns `None` for blank queries. Every whitespace-separated term is
/// wrapped in FTS5 quotes (with embedded quotes doubled) and joined with
/// spaces, producing an implicit AND with no syntax injection surface.
pub fn fts_query_string(raw_query: &str, kind: TokenizerKind) -> Option<String> {
    if raw_query.trim().is_empty() {
        return None;
    }
    let tokenized = tokenize_for_fts(raw_query, kind);
    let terms: Vec<String> = tokenized
        .split_whitespace()
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

fn tokenize_cjk_bigram(text: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut other = String::new();
    for ch in text.chars() {
        if is_cjk(ch) {
            flush_non_cjk(&mut other, &mut parts);
            cjk_run.push(ch);
        } else {
            flush_cjk(&mut cjk_run, &mut parts);
            other.push(ch);
        }
    }
    flush_non_cjk(&mut other, &mut parts);
    flush_cjk(&mut cjk_run, &mut parts);
    parts.join(" ")
}

fn flush_cjk(run: &mut Vec<char>, parts: &mut Vec<String>) {
    match run.len() {
        0 => {}
        1 => parts.push(run[0].to_string()),
        _ => {
            for pair in run.windows(2) {
                parts.push(pair.iter().collect());
            }
        }
    }
    run.clear();
}

fn flush_non_cjk(segment: &mut String, parts: &mut Vec<String>) {
    let trimmed = segment.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_owned());
    }
    segment.clear();
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch,
        '\u{4E00}'..='\u{9FFF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{3040}'..='\u{30FF}'
            | '\u{AC00}'..='\u{D7AF}'
    )
}

#[cfg(test)]
mod tests {
    use super::{fts_query_string, fts5_tokenize_clause, tokenize_for_fts};
    use crate::config::TokenizerKind;

    #[test]
    fn fts_clause_matches_kind() {
        assert_eq!(fts5_tokenize_clause(TokenizerKind::Trigram), "trigram");
        assert_eq!(fts5_tokenize_clause(TokenizerKind::CjkBigram), "unicode61");
        assert_eq!(fts5_tokenize_clause(TokenizerKind::Unicode61), "unicode61");
    }

    #[test]
    fn cjk_bigram_splits_runs_and_keeps_latin() {
        assert_eq!(
            tokenize_for_fts("索引架构", TokenizerKind::CjkBigram),
            "索引 引架 架构"
        );
        assert_eq!(
            tokenize_for_fts("索引 abc 架构", TokenizerKind::CjkBigram),
            "索引 abc 架构"
        );
        assert_eq!(tokenize_for_fts("索", TokenizerKind::CjkBigram), "索");
    }

    #[test]
    fn non_cjk_tokenizers_leave_text_untouched() {
        assert_eq!(
            tokenize_for_fts("索引架构", TokenizerKind::Unicode61),
            "索引架构"
        );
        assert_eq!(
            tokenize_for_fts("索引架构", TokenizerKind::Trigram),
            "索引架构"
        );
    }

    #[test]
    fn query_string_quotes_terms_and_rejects_blank() {
        assert_eq!(fts_query_string("   ", TokenizerKind::Unicode61), None);
        assert_eq!(
            fts_query_string("foo:bar - \"baz\"", TokenizerKind::Unicode61),
            Some("\"foo:bar\" \"-\" \"\"\"baz\"\"\"".to_owned())
        );
        assert_eq!(
            fts_query_string("索引", TokenizerKind::CjkBigram),
            Some("\"索引\"".to_owned())
        );
    }
}
