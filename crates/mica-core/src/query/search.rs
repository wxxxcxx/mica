//! Full-text search (FTS5 `bm25`) and fuzzy matching over indexed notes.

use std::collections::BTreeMap;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::index::tokenizer::fts_query_string;
use crate::store::VaultStore;

use super::filter::NoteFilter;
use super::snippet::extract_snippet;
use super::{NoteRecord, NoteSummary, load_records};

/// A ranked full-text search hit.
///
/// `score` is the raw SQLite `bm25()` value: more negative means more
/// relevant, and hits are returned in ascending score order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub note: NoteSummary,
    pub score: f64,
    pub snippet: Option<String>,
}

/// A fuzzy finder match with its best candidate score.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FuzzyMatch {
    pub note: NoteSummary,
    pub score: u32,
}

/// Search notes through `notes_fts`, applying `filter` and relevance order.
pub fn search_notes(
    index: &VaultIndex,
    store: Option<&VaultStore>,
    query: &str,
    filter: &NoteFilter,
    limit: usize,
) -> Result<Vec<SearchHit>, MicaError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let Some(expression) = fts_query_string(query, index.tokenizer()) else {
        return Ok(Vec::new());
    };
    let records: BTreeMap<String, NoteRecord> = load_records(index)?
        .into_iter()
        .map(|record| (record.summary.id.as_str().to_owned(), record))
        .collect();
    let mut stmt = index.connection().prepare(
        "SELECT note_id, bm25(notes_fts) FROM notes_fts \
         WHERE notes_fts MATCH ?1 ORDER BY bm25(notes_fts), note_id",
    )?;
    let mut rows = stmt.query(rusqlite::params![expression])?;
    let mut hits = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_id: String = row.get(0)?;
        let score: f64 = row.get(1)?;
        let Some(record) = records.get(&raw_id) else {
            continue;
        };
        if !filter.matches(record) {
            continue;
        }
        let snippet = match store {
            Some(store) => {
                let (content, _) = store.read_note(&record.summary.id)?;
                extract_snippet(&content, query, 160)
            }
            None => None,
        };
        hits.push(SearchHit {
            note: record.summary.clone(),
            score,
            snippet,
        });
        if hits.len() >= limit {
            break;
        }
    }
    Ok(hits)
}

/// Fuzzy-match notes by title, id and aliases using `nucleo-matcher`.
pub fn fuzzy_find(
    index: &VaultIndex,
    pattern: &str,
    limit: usize,
) -> Result<Vec<FuzzyMatch>, MicaError> {
    if limit == 0 || pattern.trim().is_empty() {
        return Ok(Vec::new());
    }
    let pattern = Pattern::parse(pattern, CaseMatching::Smart, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT);
    let mut buffer = Vec::new();
    let mut matches = Vec::new();
    for record in load_records(index)? {
        let summary = record.summary;
        let candidates = std::iter::once(summary.title.as_str())
            .chain(std::iter::once(summary.id.as_str()))
            .chain(summary.aliases.iter().map(String::as_str));
        let mut best: Option<u32> = None;
        for candidate in candidates {
            if let Some(score) = pattern.score(Utf32Str::new(candidate, &mut buffer), &mut matcher)
            {
                best = Some(best.map_or(score, |current| current.max(score)));
            }
        }
        if let Some(score) = best {
            matches.push(FuzzyMatch {
                note: summary,
                score,
            });
        }
    }
    matches.sort_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| left.note.id.as_str().cmp(right.note.id.as_str()))
    });
    matches.truncate(limit);
    Ok(matches)
}
