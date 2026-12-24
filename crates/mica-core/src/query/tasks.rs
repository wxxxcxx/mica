//! Task item queries over the derived index.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{NoteId, Span};

/// Filter for task list queries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskFilter {
    pub checked: Option<bool>,
    pub note_id: Option<NoteId>,
    pub tag: Option<String>,
}

/// One task item together with its owning note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskRecord {
    pub note_id: NoteId,
    pub note_title: String,
    pub checked: bool,
    pub text: String,
    pub span: Span,
}

/// List task items matching `filter`, ordered by note id then document order.
pub fn list_tasks(index: &VaultIndex, filter: &TaskFilter) -> Result<Vec<TaskRecord>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT tasks.note_id, notes.title, tasks.checked, tasks.text, \
         tasks.span_start, tasks.span_end \
         FROM tasks JOIN notes ON notes.id = tasks.note_id \
         WHERE (?1 IS NULL OR tasks.checked = ?1) \
         AND (?2 IS NULL OR tasks.note_id = ?2) \
         AND (?3 IS NULL OR EXISTS (SELECT 1 FROM tags \
             WHERE tags.note_id = tasks.note_id AND tags.tag = ?3)) \
         ORDER BY tasks.note_id ASC, tasks.ord ASC",
    )?;
    let checked = filter.checked.map(i64::from);
    let note_id = filter.note_id.as_ref().map(NoteId::as_str);
    let mut rows = stmt.query(params![checked, note_id, filter.tag.as_deref()])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        tasks.push(TaskRecord {
            note_id: NoteId::new(row.get::<_, String>(0)?)?,
            note_title: row.get(1)?,
            checked: row.get::<_, i64>(2)? != 0,
            text: row.get(3)?,
            span: Span {
                start: usize_from_i64(row.get(4)?),
                end: usize_from_i64(row.get(5)?),
            },
        });
    }
    Ok(tasks)
}

fn usize_from_i64(value: i64) -> usize {
    usize::try_from(value).unwrap_or(0)
}
