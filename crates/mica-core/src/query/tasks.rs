//! Task item queries over the in-memory index.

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

/// Result of toggling one task checkbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskToggleReport {
    pub note_id: NoteId,
    pub index: usize,
    pub checked: bool,
}

/// List task items matching `filter`, ordered by note id then document order.
pub fn list_tasks(index: &VaultIndex, filter: &TaskFilter) -> Result<Vec<TaskRecord>, MicaError> {
    let mut tasks = Vec::new();
    for (note_id, note) in index.notes() {
        if let Some(expected_id) = &filter.note_id
            && expected_id != note_id
        {
            continue;
        }
        if let Some(tag) = &filter.tag
            && !note.summary.tags.contains(tag)
        {
            continue;
        }
        for task in &note.tasks {
            if let Some(expected) = filter.checked
                && task.checked != expected
            {
                continue;
            }
            tasks.push(TaskRecord {
                note_id: note_id.clone(),
                note_title: note.summary.title.clone(),
                checked: task.checked,
                text: task.text.clone(),
                span: task.span,
            });
        }
    }
    Ok(tasks)
}
