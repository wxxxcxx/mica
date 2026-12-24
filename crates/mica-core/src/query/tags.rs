//! Tag aggregation over the derived index.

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
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT tag, COUNT(DISTINCT note_id) AS cnt FROM tags \
         GROUP BY tag ORDER BY cnt DESC, tag ASC",
    )?;
    let mut rows = stmt.query([])?;
    let mut tags = Vec::new();
    while let Some(row) = rows.next()? {
        let count: i64 = row.get(1)?;
        tags.push(TagCount {
            tag: row.get(0)?,
            count: usize::try_from(count).unwrap_or(0),
        });
    }
    Ok(tags)
}
