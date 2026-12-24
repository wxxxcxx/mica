//! Read-only query layer over the derived SQLite index.

pub mod filter;
pub mod search;
pub mod snippet;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{FrontmatterFormat, NoteId};

pub use filter::{FrontmatterPredicate, NoteFilter, NoteSort};
pub use search::{FuzzyMatch, SearchHit, fuzzy_find, search_notes};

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
    pub extra: BTreeMap<String, serde_json::Value>,
}

/// Summary plus precomputed task counters used by filters.
pub(crate) struct NoteRecord {
    pub(crate) summary: NoteSummary,
    pub(crate) task_total: i64,
    pub(crate) task_unchecked: i64,
}

/// List notes matching `filter`, sorted and paginated.
pub fn list_notes(index: &VaultIndex, filter: &NoteFilter) -> Result<Vec<NoteSummary>, MicaError> {
    let mut records = load_records(index)?;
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
    let records = load_records(index)?;
    Ok(records
        .into_iter()
        .find(|record| &record.summary.id == id)
        .map(|record| record.summary))
}

/// Load every indexed note with tags and task counts attached.
pub(crate) fn load_records(index: &VaultIndex) -> Result<Vec<NoteRecord>, MicaError> {
    let conn = index.connection();
    let tags_by_note = load_tags(conn)?;
    let tasks_by_note = load_task_counts(conn)?;
    let mut stmt = conn.prepare(
        "SELECT id, title, frontmatter_format, created, updated, aliases_json, extra_json \
         FROM notes",
    )?;
    let mut rows = stmt.query([])?;
    let mut records = Vec::new();
    while let Some(row) = rows.next()? {
        let raw_id: String = row.get(0)?;
        let summary = NoteSummary {
            id: NoteId::new(raw_id.clone())?,
            title: row.get(1)?,
            frontmatter_format: parse_format(&row.get::<_, String>(2)?),
            created: row.get(3)?,
            updated: row.get(4)?,
            aliases: parse_json(&row.get::<_, String>(5)?),
            extra: parse_json(&row.get::<_, String>(6)?),
            tags: tags_by_note
                .get(&raw_id)
                .map(|set| set.iter().cloned().collect())
                .unwrap_or_default(),
        };
        let (task_total, task_unchecked) = tasks_by_note.get(&raw_id).copied().unwrap_or((0, 0));
        records.push(NoteRecord {
            summary,
            task_total,
            task_unchecked,
        });
    }
    Ok(records)
}

fn load_tags(conn: &rusqlite::Connection) -> Result<BTreeMap<String, BTreeSet<String>>, MicaError> {
    let mut tags: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut stmt = conn.prepare("SELECT note_id, tag FROM tags")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let note_id: String = row.get(0)?;
        let tag: String = row.get(1)?;
        tags.entry(note_id).or_default().insert(tag);
    }
    Ok(tags)
}

fn load_task_counts(
    conn: &rusqlite::Connection,
) -> Result<BTreeMap<String, (i64, i64)>, MicaError> {
    let mut counts = BTreeMap::new();
    let mut stmt = conn.prepare(
        "SELECT note_id, COUNT(*), \
         COALESCE(SUM(CASE WHEN checked = 0 THEN 1 ELSE 0 END), 0) \
         FROM tasks GROUP BY note_id",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        counts.insert(row.get(0)?, (row.get(1)?, row.get(2)?));
    }
    Ok(counts)
}

fn parse_format(raw: &str) -> FrontmatterFormat {
    match raw {
        "yaml" => FrontmatterFormat::Yaml,
        "toml" => FrontmatterFormat::Toml,
        "json" => FrontmatterFormat::Json,
        _ => FrontmatterFormat::None,
    }
}

fn parse_json<T: Default + serde::de::DeserializeOwned>(raw: &str) -> T {
    serde_json::from_str(raw).unwrap_or_default()
}
