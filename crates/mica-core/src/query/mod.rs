//! Read-only query layer over the in-memory vault index.

pub mod filter;
pub mod graph;
pub mod links;
pub mod mentions;
pub mod search;
pub mod snippet;
pub mod tags;
pub mod tasks;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::error::{Diagnostic, MicaError};
use crate::index::VaultIndex;
use crate::index::plaintext::{excerpt_from_plain_text, extract_plain_text};
use crate::model::{AssetRef, FrontmatterFormat, Heading, NoteId, TaskItem};
use crate::parse::{extract_frontmatter, parse_note};
use crate::store::VaultStore;

pub use filter::{FrontmatterPredicate, NoteFilter, NoteSort};
pub use graph::{
    DEFAULT_GRAPH_NODE_LIMIT, GraphEdge, GraphNode, GraphOptions, GraphScope, VaultGraph,
    export_graph,
};
pub use links::{Backlink, OutgoingLink, backlinks, outgoing_links};
pub use mentions::{LinkMentionReport, UnlinkedMention, find_unlinked_mentions};
pub use search::{
    FuzzyMatch, SearchHit, SearchOptions, fuzzy_find, fuzzy_find_with_options, search_by_tag,
    search_notes, search_notes_with_options,
};
pub use tags::{
    TagCount, TagMetadata, is_tag_query, list_tags, list_tags_with_metadata, strip_tag_prefix,
};
pub use tasks::{TaskFilter, TaskRecord, TaskToggleReport, list_tasks};

/// Structured metadata for a single note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: NoteId,
    pub title: String,
    pub frontmatter_format: FrontmatterFormat,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub cover: Option<String>,
    pub icon: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    /// Plain-text body excerpt for cards; empty for an empty note.
    #[serde(default)]
    pub excerpt: String,
    pub extra: BTreeMap<String, serde_json::Value>,
}

/// Full detail view of a single note combining index data and raw content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteDetail {
    pub summary: NoteSummary,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    pub headings: Vec<Heading>,
    pub outgoing_links: Vec<OutgoingLink>,
    pub backlinks: Vec<Backlink>,
    pub tasks: Vec<TaskItem>,
    pub assets: Vec<AssetRef>,
    pub diagnostics: Vec<Diagnostic>,
}

/// Summary plus precomputed task counters used by filters.
pub(crate) struct NoteRecord {
    pub(crate) summary: NoteSummary,
    pub(crate) task_total: i64,
    pub(crate) task_unchecked: i64,
}

/// List notes matching `filter`, sorted and paginated.
pub fn list_notes(index: &VaultIndex, filter: &NoteFilter) -> Result<Vec<NoteSummary>, MicaError> {
    let mut records = load_records(index);
    records.retain(|record| filter.matches(record));
    filter.sort_records(&mut records);
    Ok(filter
        .paginate(records)
        .into_iter()
        .map(|record| record.summary)
        .collect())
}

/// Fetch a single note summary by id.
pub fn get_note(index: &VaultIndex, id: &NoteId) -> Result<Option<NoteSummary>, MicaError> {
    Ok(index.get_note(id).map(|note| note.summary.clone()))
}

/// Fetch a note's full detail including raw Markdown content.
///
/// Returns `Ok(None)` when `id` is not present in the index.
pub fn get_note_detail(
    index: &VaultIndex,
    store: &VaultStore,
    id: &NoteId,
) -> Result<Option<NoteDetail>, MicaError> {
    let Some(note) = index.get_note(id) else {
        return Ok(None);
    };
    let (content, hash) = store.read_note(id)?;
    Ok(Some(NoteDetail {
        summary: note.summary.clone(),
        content,
        content_hash: Some(hash),
        headings: note.headings.clone(),
        outgoing_links: outgoing_links(index, id)?,
        backlinks: backlinks(index, id)?,
        tasks: note.tasks.clone(),
        assets: note.assets.clone(),
        diagnostics: note.diagnostics.clone(),
    }))
}

/// Build a note detail directly from disk content when the in-memory index is stale.
pub fn note_detail_from_disk(store: &VaultStore, id: &NoteId) -> Result<NoteDetail, MicaError> {
    let content = store.read_existing_note(id)?;
    let stat = store.stat_note(id)?;
    let content_hash = VaultStore::hash_content(&content);
    let parsed = parse_note(id.clone(), &content, Some(stat.timestamps));
    let tags = parsed.all_tags().into_iter().collect();
    let excerpt = excerpt_from_plain_text(
        &extract_plain_text(extract_frontmatter(&content).body),
        &parsed.title,
    );
    let summary = NoteSummary {
        id: parsed.id.clone(),
        title: parsed.title,
        frontmatter_format: parsed.frontmatter.format,
        tags,
        aliases: parsed.frontmatter.aliases.clone(),
        created: parsed.timestamps.created.clone(),
        updated: parsed.timestamps.updated.clone(),
        cover: parsed.frontmatter.cover.clone(),
        icon: parsed.frontmatter.icon.clone(),
        favorite: parsed.frontmatter.favorite,
        excerpt,
        extra: parsed.frontmatter.extra.clone(),
    };
    Ok(NoteDetail {
        summary,
        content,
        content_hash: Some(content_hash),
        headings: parsed.headings,
        outgoing_links: Vec::new(),
        backlinks: Vec::new(),
        tasks: parsed.tasks,
        assets: parsed.assets,
        diagnostics: parsed.diagnostics,
    })
}

/// Load every indexed note with tags and task counts attached.
pub(crate) fn load_records(index: &VaultIndex) -> Vec<NoteRecord> {
    let mut records = Vec::with_capacity(index.notes().len());
    for note in index.notes().values() {
        let task_total = i64::try_from(note.tasks.len()).unwrap_or(i64::MAX);
        let unchecked = note.tasks.iter().filter(|task| !task.checked).count();
        let task_unchecked = i64::try_from(unchecked).unwrap_or(i64::MAX);
        records.push(NoteRecord {
            summary: note.summary.clone(),
            task_total,
            task_unchecked,
        });
    }
    records
}
