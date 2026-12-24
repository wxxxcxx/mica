//! Tag aggregation over the in-memory index.

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;

/// Strip whitespace and an optional leading `#` from a tag query or name.
pub fn strip_tag_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix('#').unwrap_or(trimmed).trim()
}

/// Whether a raw search query selects the `#tag` search mode.
pub fn is_tag_query(raw: &str) -> bool {
    raw.trim().starts_with('#')
}

/// Aggregate usage count for a single tag across the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

/// Enriched tag metadata used by management UIs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagMetadata {
    pub tag: String,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used: Option<String>,
    pub family_total: usize,
}

/// List every tag with its distinct-note count, ordered by count desc then tag asc.
pub fn list_tags(index: &VaultIndex) -> Result<Vec<TagCount>, MicaError> {
    let mut tags: Vec<TagCount> = index
        .tags()
        .iter()
        .map(|(tag, ids)| TagCount {
            tag: tag.clone(),
            count: ids.len(),
        })
        .collect();
    tags.sort_by(|left, right| {
        right
            .count
            .cmp(&left.count)
            .then_with(|| left.tag.cmp(&right.tag))
    });
    Ok(tags)
}

/// List tags with last-used timestamps and parent+descendant family totals.
pub fn list_tags_with_metadata(index: &VaultIndex) -> Result<Vec<TagMetadata>, MicaError> {
    let base = list_tags(index)?;
    let mut tags = Vec::with_capacity(base.len());
    for entry in base {
        let prefix = format!("{}/", entry.tag);
        let family_total: usize = index
            .tags()
            .iter()
            .filter(|(tag, _)| *tag == &entry.tag || tag.starts_with(&prefix))
            .map(|(_, ids)| ids.len())
            .sum();
        let last_used = index.tags().get(&entry.tag).and_then(|ids| {
            ids.iter()
                .filter_map(|id| index.get_note(id))
                .filter_map(|note| note.summary.updated.clone())
                .max()
        });
        tags.push(TagMetadata {
            tag: entry.tag,
            count: entry.count,
            last_used,
            family_total,
        });
    }
    Ok(tags)
}
