//! Tantivy text analyzers matching Mica's configured tokenizer kinds.

use tantivy::tokenizer::{
    LowerCaser, SimpleTokenizer, TextAnalyzer, Token, TokenStream, Tokenizer,
};

use crate::config::TokenizerKind;

/// Name under which the per-index analyzer is registered in Tantivy.
pub(crate) const MEMORY_TOKENIZER_NAME: &str = "mica_memory";

/// Build the Tantivy analyzer for the configured tokenizer kind.
pub(crate) fn analyzer_for(kind: TokenizerKind) -> TextAnalyzer {
    match kind {
        TokenizerKind::Unicode61 => TextAnalyzer::builder(SimpleTokenizer::default())
            .filter(LowerCaser)
            .build(),
        TokenizerKind::CjkBigram => TextAnalyzer::from(CjkBigramTokenizer::default()),
        TokenizerKind::Trigram => TextAnalyzer::from(TrigramTokenizer::default()),
    }
}

#[derive(Debug, Clone)]
struct SpannedToken {
    text: String,
    from: usize,
    to: usize,
}

struct PrecomputedTokenStream<'a> {
    tokens: Vec<SpannedToken>,
    next_index: usize,
    token: &'a mut Token,
}

impl TokenStream for PrecomputedTokenStream<'_> {
    fn advance(&mut self) -> bool {
        let Some(next) = self.tokens.get(self.next_index) else {
            return false;
        };
        self.token.text.clear();
        self.token.text.push_str(&next.text);
        self.token.offset_from = next.from;
        self.token.offset_to = next.to;
        self.token.position = self.next_index;
        self.token.position_length = 1;
        self.next_index += 1;
        true
    }

    fn token(&self) -> &Token {
        self.token
    }

    fn token_mut(&mut self) -> &mut Token {
        self.token
    }
}

#[derive(Debug, Clone, Default)]
struct CjkBigramTokenizer {
    token: Token,
}

impl Tokenizer for CjkBigramTokenizer {
    type TokenStream<'a> = PrecomputedTokenStream<'a>;

    fn token_stream<'a>(&'a mut self, text: &'a str) -> Self::TokenStream<'a> {
        let tokens = cjk_bigram_tokens(text);
        self.token.reset();
        PrecomputedTokenStream {
            tokens,
            next_index: 0,
            token: &mut self.token,
        }
    }
}

#[derive(Debug, Clone, Default)]
struct TrigramTokenizer {
    token: Token,
}

impl Tokenizer for TrigramTokenizer {
    type TokenStream<'a> = PrecomputedTokenStream<'a>;

    fn token_stream<'a>(&'a mut self, text: &'a str) -> Self::TokenStream<'a> {
        let tokens = trigram_tokens(text);
        self.token.reset();
        PrecomputedTokenStream {
            tokens,
            next_index: 0,
            token: &mut self.token,
        }
    }
}

fn cjk_bigram_tokens(text: &str) -> Vec<SpannedToken> {
    let mut out = Vec::new();
    let mut cjk_run: Vec<(usize, usize, char)> = Vec::new();
    let mut word = String::new();
    let mut word_start = 0usize;
    let mut word_end = 0usize;
    for (start, ch) in text.char_indices() {
        let end = start + ch.len_utf8();
        if is_cjk(ch) {
            flush_word(&mut out, &mut word, word_start, word_end);
            cjk_run.push((start, end, ch));
        } else {
            flush_cjk(&mut out, &mut cjk_run);
            if ch.is_alphanumeric() {
                if word.is_empty() {
                    word_start = start;
                }
                word.extend(ch.to_lowercase());
                word_end = end;
            } else {
                flush_word(&mut out, &mut word, word_start, word_end);
            }
        }
    }
    flush_cjk(&mut out, &mut cjk_run);
    flush_word(&mut out, &mut word, word_start, word_end);
    out
}

fn flush_word(out: &mut Vec<SpannedToken>, word: &mut String, start: usize, end: usize) {
    if word.is_empty() {
        return;
    }
    out.push(SpannedToken {
        text: std::mem::take(word),
        from: start,
        to: end,
    });
}

fn flush_cjk(out: &mut Vec<SpannedToken>, run: &mut Vec<(usize, usize, char)>) {
    match run.len() {
        0 => {}
        1 => {
            let (start, end, ch) = run[0];
            out.push(SpannedToken {
                text: ch.to_string(),
                from: start,
                to: end,
            });
        }
        _ => {
            for pair in run.windows(2) {
                let (start, _, first) = pair[0];
                let (_, end, second) = pair[1];
                out.push(SpannedToken {
                    text: format!("{first}{second}"),
                    from: start,
                    to: end,
                });
            }
        }
    }
    run.clear();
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

fn trigram_tokens(text: &str) -> Vec<SpannedToken> {
    let mut out = Vec::new();
    let mut run: Vec<(usize, usize, char)> = Vec::new();
    for (start, ch) in text.char_indices() {
        if ch.is_alphanumeric() {
            let end = start + ch.len_utf8();
            for lower in ch.to_lowercase() {
                run.push((start, end, lower));
            }
        } else {
            flush_trigrams(&mut out, &mut run);
        }
    }
    flush_trigrams(&mut out, &mut run);
    out
}

fn flush_trigrams(out: &mut Vec<SpannedToken>, run: &mut Vec<(usize, usize, char)>) {
    if run.is_empty() {
        return;
    }
    if run.len() < 3 {
        let text: String = run.iter().map(|(_, _, ch)| *ch).collect();
        out.push(SpannedToken {
            text,
            from: run[0].0,
            to: run[run.len() - 1].1,
        });
    } else {
        for window in run.windows(3) {
            let text: String = window.iter().map(|(_, _, ch)| *ch).collect();
            out.push(SpannedToken {
                text,
                from: window[0].0,
                to: window[2].1,
            });
        }
    }
    run.clear();
}

#[cfg(test)]
mod tests {
    use tantivy::tokenizer::TextAnalyzer;

    use super::analyzer_for;
    use crate::config::TokenizerKind;

    fn tokens(mut analyzer: TextAnalyzer, text: &str) -> Vec<String> {
        let mut stream = analyzer.token_stream(text);
        let mut out = Vec::new();
        while let Some(token) = stream.next() {
            out.push(token.text.clone());
        }
        out
    }

    #[test]
    fn cjk_bigram_keeps_words_and_splits_cjk_runs() {
        let analyzer = analyzer_for(TokenizerKind::CjkBigram);
        assert_eq!(
            tokens(analyzer.clone(), "索引架构 abc"),
            vec!["索引", "引架", "架构", "abc"]
        );
        assert_eq!(tokens(analyzer, "索"), vec!["索"]);
    }

    #[test]
    fn trigram_emits_three_char_windows_and_keeps_short_tokens() {
        let analyzer = analyzer_for(TokenizerKind::Trigram);
        assert_eq!(
            tokens(analyzer.clone(), "索引架构"),
            vec!["索引架", "引架构"]
        );
        assert_eq!(tokens(analyzer.clone(), "ab AB"), vec!["ab", "ab"]);
        assert_eq!(tokens(analyzer, "Hello"), vec!["hel", "ell", "llo"]);
    }

    #[test]
    fn unicode61_splits_words_and_lowercases() {
        let analyzer = analyzer_for(TokenizerKind::Unicode61);
        assert_eq!(
            tokens(analyzer, "Hello, World 42"),
            vec!["hello", "world", "42"]
        );
    }
}
