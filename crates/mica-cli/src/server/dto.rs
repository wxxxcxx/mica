//! HTTP query parameters and response DTOs for the local web API.

use std::collections::{BTreeMap, BTreeSet};

use mica_core::{
    FrontmatterFormat, FrontmatterPatch, FuzzyMatch, Heading, MovePlan, MoveReport, NoteDetail,
    NoteSummary, OutgoingLink, RenamePlan, RenameReport, SearchHit, TaskItem, TemplateLocale,
    VaultIndex, outgoing_links,
};
use serde::{Deserialize, Deserializer, Serialize};

/// Query parameters for `GET /api/notes`.
#[derive(Debug, Default, Deserialize)]
pub struct NotesQuery {
    pub favorite: Option<bool>,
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
    Tag,
}

/// Query parameters for `GET /api/search`.
#[derive(Debug, Default, Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
    pub mode: Option<SearchMode>,
    pub limit: Option<usize>,
}

/// Query parameters for `GET /api/graph`.
#[derive(Debug, Default, Deserialize)]
pub struct GraphQuery {
    pub scope: Option<String>,
    pub center: Option<String>,
    pub depth: Option<usize>,
    #[serde(alias = "node_limit")]
    pub limit: Option<usize>,
    pub include_unresolved: Option<bool>,
}

/// Request body for `POST /api/notes`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateNoteRequest {
    #[serde(default)]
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
    pub cover: Option<String>,
    pub icon: Option<String>,
    pub template: Option<String>,
    pub clipboard: Option<String>,
    pub locale: Option<TemplateLocale>,
    #[serde(default, alias = "tz_offset")]
    pub tz_offset_minutes: Option<i32>,
}

/// Response body for `POST /api/notes`: flattened note summary plus optional cursor offset.
#[derive(Debug, Serialize)]
pub struct CreateNoteResponse {
    #[serde(flatten)]
    pub summary: NoteSummaryDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_offset: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// Task toggle instruction inside `PATCH /api/note/{*path}`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskToggleRequest {
    pub index: usize,
    pub checked: Option<bool>,
}

/// Request body for `PATCH /api/note/{*path}`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PatchNoteRequest {
    #[serde(default, deserialize_with = "deserialize_patch")]
    pub frontmatter: Option<FrontmatterPatch>,
    /// Optional full body replacement (frontmatter is preserved separately).
    #[serde(default)]
    pub body: Option<String>,
    /// Optional whole-file replacement, frontmatter included (source
    /// editor). Mutually exclusive with frontmatter/body/task/append.
    #[serde(default)]
    pub content: Option<String>,
    pub toggle_task: Option<TaskToggleRequest>,
    pub append: Option<String>,
    pub expected_hash: Option<String>,
}

fn deserialize_patch<'de, D>(deserializer: D) -> Result<Option<FrontmatterPatch>, D::Error>
where
    D: Deserializer<'de>,
{
    use serde::de::Error as _;
    let Some(value) = Option::<serde_json::Value>::deserialize(deserializer)? else {
        return Ok(None);
    };
    if !value.is_object() {
        return Err(D::Error::custom(format!(
            "frontmatter patch must be an object, got {value}"
        )));
    }
    serde_json::from_value::<FrontmatterPatch>(value)
        .map(Some)
        .map_err(D::Error::custom)
}

/// Request body for `POST /api/rename`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameRequest {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub dry_run: bool,
}

/// Request body for `POST /api/rename-title`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameTitleRequest {
    pub path: String,
    pub title: String,
}

/// Request body for `POST /api/folders`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateFolderRequest {
    pub path: String,
}

/// Request body for `POST /api/move`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MoveRequest {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub dry_run: bool,
}

/// JSON response for `POST /api/rename`.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum RenameResponse {
    Plan(RenamePlan),
    Report(RenameReport),
    MovePlan(MovePlan),
    MoveReport(MoveReport),
}

/// JSON response for `POST /api/move`.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum MoveResponse {
    Plan(MovePlan),
    Report(MoveReport),
}

/// Backward-compatible note summary DTO.
#[derive(Debug, Clone, Serialize)]
pub struct NoteSummaryDto {
    pub id: String,
    pub path: String,
    pub title: String,
    pub frontmatter_format: String,
    pub tags: Vec<String>,
    pub dates: Vec<String>,
    pub links: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub aliases: Vec<String>,
    pub cover: Option<String>,
    pub icon: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    /// Plain-text body excerpt from the index, so list caches can
    /// placeholder a note's body before its detail request lands
    /// (and home cards can show it without a detail fetch).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub excerpt: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_json::Value>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// A single search result row.
#[derive(Debug, Serialize)]
pub struct SearchHitDto {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub score: f64,
    pub snippet: Option<String>,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment_path: Option<String>,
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
        let frontmatter_format = match summary.frontmatter_format {
            FrontmatterFormat::None => "None",
            FrontmatterFormat::Yaml => "Yaml",
            FrontmatterFormat::Toml => "Toml",
            FrontmatterFormat::Json => "Json",
        };
        Self {
            id: summary.id.as_str().to_owned(),
            path: summary.id.as_str().to_owned(),
            title: summary.title.clone(),
            frontmatter_format: frontmatter_format.to_owned(),
            tags: summary.tags.clone(),
            dates: dates.into_iter().collect(),
            links,
            created: summary.created.clone(),
            updated: summary.updated.clone(),
            aliases: summary.aliases.clone(),
            cover: summary.cover.clone(),
            icon: summary.icon.clone(),
            favorite: summary.favorite,
            excerpt: summary.excerpt.clone(),
            extra: summary.extra.clone(),
        }
    }
}

/// Convert a core note detail into the HTTP detail DTO.
pub(crate) fn detail_dto(detail: NoteDetail) -> NoteDetailDto {
    let path = detail.summary.id.as_str();
    let backlinks = detail
        .backlinks
        .iter()
        .filter(|link| link.source_id.as_str() != path)
        .map(|link| link.source_id.as_str().to_owned())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let links = detail
        .outgoing_links
        .iter()
        .map(|link| link.raw_target.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    NoteDetailDto {
        summary: NoteSummaryDto::from_summary_and_links(&detail.summary, links),
        content: detail.content,
        backlinks,
        outgoing_links: detail.outgoing_links,
        headings: detail.headings,
        tasks: detail.tasks,
        content_hash: detail.content_hash,
        index_warning: None,
        warning: None,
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
            kind: hit.kind,
            attachment_path: hit.attachment_path,
        }
    }

    pub(crate) fn from_fuzzy(hit: FuzzyMatch) -> Self {
        Self {
            path: hit.note.id.as_str().to_owned(),
            title: hit.note.title,
            tags: hit.note.tags,
            score: f64::from(hit.score),
            snippet: None,
            kind: "note".to_owned(),
            attachment_path: None,
        }
    }
}
