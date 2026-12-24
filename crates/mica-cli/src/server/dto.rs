//! HTTP query parameters and response DTOs for the local web API.

use std::collections::BTreeSet;

use mica_core::{
    FuzzyMatch, Heading, NoteSummary, OutgoingLink, SearchHit, TaskItem, VaultIndex, outgoing_links,
};
use serde::{Deserialize, Serialize};

/// Query parameters for `GET /api/notes`.
#[derive(Debug, Default, Deserialize)]
pub struct NotesQuery {
    pub tag: Option<String>,
    pub path_prefix: Option<String>,
    pub sort: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// Search mode accepted by `GET /api/search`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchMode {
    #[default]
    Fts,
    Fuzzy,
}

/// Query parameters for `GET /api/search`.
#[derive(Debug, Default, Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
    pub mode: Option<SearchMode>,
    pub tag: Option<String>,
    pub limit: Option<usize>,
}

/// Query parameters for `GET /api/graph`.
#[derive(Debug, Default, Deserialize)]
pub struct GraphQuery {
    pub center: Option<String>,
    pub depth: Option<usize>,
    pub include_unresolved: Option<bool>,
}

/// Backward-compatible note summary DTO.
#[derive(Debug, Clone, Serialize)]
pub struct NoteSummaryDto {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub dates: Vec<String>,
    pub links: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub aliases: Vec<String>,
}

/// Backward-compatible note detail DTO with flattened summary fields.
#[derive(Debug, Serialize)]
pub struct NoteDetailDto {
    #[serde(flatten)]
    pub summary: NoteSummaryDto,
    pub content: String,
    pub backlinks: Vec<String>,
    pub outgoing_links: Vec<OutgoingLink>,
    pub headings: Vec<Heading>,
    pub tasks: Vec<TaskItem>,
}

/// A single search result row.
#[derive(Debug, Serialize)]
pub struct SearchHitDto {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub score: f64,
    pub snippet: Option<String>,
}

impl NoteSummaryDto {
    pub(crate) fn from_summary(index: &VaultIndex, summary: &NoteSummary) -> Self {
        let mut links = BTreeSet::new();
        if let Ok(outgoing) = outgoing_links(index, &summary.id) {
            for link in outgoing {
                links.insert(link.raw_target);
            }
        }
        Self::from_summary_and_links(summary, links.into_iter().collect())
    }

    pub(crate) fn from_summary_and_links(summary: &NoteSummary, links: Vec<String>) -> Self {
        let mut dates = BTreeSet::new();
        if let Some(created) = &summary.created {
            dates.insert(created.clone());
        }
        if let Some(updated) = &summary.updated {
            dates.insert(updated.clone());
        }
        Self {
            path: summary.id.as_str().to_owned(),
            title: summary.title.clone(),
            tags: summary.tags.clone(),
            dates: dates.into_iter().collect(),
            links,
            created: summary.created.clone(),
            updated: summary.updated.clone(),
            aliases: summary.aliases.clone(),
        }
    }
}

impl SearchHitDto {
    pub(crate) fn from_fts(hit: SearchHit) -> Self {
        Self {
            path: hit.note.id.as_str().to_owned(),
            title: hit.note.title,
            tags: hit.note.tags,
            score: hit.score,
            snippet: hit.snippet,
        }
    }

    pub(crate) fn from_fuzzy(hit: FuzzyMatch) -> Self {
        Self {
            path: hit.note.id.as_str().to_owned(),
            title: hit.note.title,
            tags: hit.note.tags,
            score: f64::from(hit.score),
            snippet: None,
        }
    }
}
