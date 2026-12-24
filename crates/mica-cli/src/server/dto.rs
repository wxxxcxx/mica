//! HTTP query parameters and response DTOs for the local web API.

use std::collections::BTreeSet;

use mica_core::{
    FrontmatterPatch, FuzzyMatch, Heading, NoteSummary, OutgoingLink, SearchHit, TaskItem,
    VaultIndex, outgoing_links,
};
use serde::{Deserialize, Deserializer, Serialize};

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

/// Request body for `POST /api/notes`.
#[derive(Debug, Deserialize)]
pub struct CreateNoteRequest {
    pub title: String,
    pub path: Option<String>,
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub format: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

/// Task toggle instruction inside `PATCH /api/note/{*path}`.
#[derive(Debug, Deserialize)]
pub struct TaskToggleRequest {
    pub index: usize,
    pub checked: Option<bool>,
}

/// Request body for `PATCH /api/note/{*path}`.
#[derive(Debug, Deserialize)]
pub struct PatchNoteRequest {
    #[serde(default, deserialize_with = "deserialize_patch")]
    pub frontmatter: Option<FrontmatterPatch>,
    pub toggle_task: Option<TaskToggleRequest>,
    pub append: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct SparseFrontmatterPatch {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    add_tags: Vec<String>,
    #[serde(default)]
    remove_tags: Vec<String>,
    #[serde(default)]
    add_aliases: Vec<String>,
    #[serde(default)]
    remove_aliases: Vec<String>,
    #[serde(default)]
    set_extra: std::collections::BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    unset_extra: Vec<String>,
    #[serde(default)]
    updated: Option<String>,
}

impl From<SparseFrontmatterPatch> for FrontmatterPatch {
    fn from(patch: SparseFrontmatterPatch) -> Self {
        Self {
            title: patch.title,
            add_tags: patch.add_tags,
            remove_tags: patch.remove_tags,
            add_aliases: patch.add_aliases,
            remove_aliases: patch.remove_aliases,
            set_extra: patch.set_extra,
            unset_extra: patch.unset_extra,
            updated: patch.updated,
        }
    }
}

fn deserialize_patch<'de, D>(deserializer: D) -> Result<Option<FrontmatterPatch>, D::Error>
where
    D: Deserializer<'de>,
{
    let sparse = Option::<SparseFrontmatterPatch>::deserialize(deserializer)?;
    Ok(sparse.map(FrontmatterPatch::from))
}

/// Request body for `POST /api/rename`.
#[derive(Debug, Deserialize)]
pub struct RenameRequest {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub dry_run: bool,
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
