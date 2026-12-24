//! Tag aggregation over the in-memory index.

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;

/// Aggregate usage count for a single tag across the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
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
