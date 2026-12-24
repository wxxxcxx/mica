//! High-level vault write operations combining pure edits, atomic store writes
//! and index synchronization.

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::parse::parse_note;
use crate::query::{NoteSummary, get_note};
use crate::store::VaultStore;

use super::body::{append_body, toggle_task};
use super::create::{CreateNoteOptions, render_new_note};
use super::frontmatter::{FrontmatterPatch, update_frontmatter};

/// Create a new note from options, sync the index and return its summary.
pub fn create_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
) -> Result<NoteSummary, MicaError> {
    let (id, content) = render_new_note(options, config)?;
    store.create_note_atomic(&id, &content)?;
    index.sync(store)?;
    get_note(index, &id)?.ok_or_else(|| MicaError::NoteNotFound(id))
}

/// Patch a note's frontmatter, preserving its format and body, then sync the index.
pub fn patch_frontmatter(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: &FrontmatterPatch,
) -> Result<NoteSummary, MicaError> {
    let content = read_existing(store, id)?;
    let updated = update_frontmatter(id, &content, patch, config.frontmatter_format)?;
    store.write_note_atomic(id, &updated)?;
    index.sync(store)?;
    get_note(index, id)?.ok_or_else(|| MicaError::NoteNotFound(id.clone()))
}

/// Toggle a note task by index and return its new checked state.
pub fn toggle_note_task(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    task_index: usize,
    checked: Option<bool>,
) -> Result<bool, MicaError> {
    let content = read_existing(store, id)?;
    let updated = toggle_task(&content, task_index, checked)?;
    store.write_note_atomic(id, &updated)?;
    index.sync(store)?;
    let parsed = parse_note(id.clone(), &updated, None);
    let task = parsed.tasks.get(task_index).ok_or_else(|| {
        MicaError::InvalidOperation(format!("task index {task_index} is out of range"))
    })?;
    Ok(task.checked)
}

/// Append text to a note body and sync the index.
pub fn append_note_body(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    text: &str,
) -> Result<(), MicaError> {
    let content = read_existing(store, id)?;
    let updated = append_body(&content, text);
    store.write_note_atomic(id, &updated)?;
    index.sync(store)?;
    Ok(())
}

fn read_existing(store: &VaultStore, id: &NoteId) -> Result<String, MicaError> {
    match store.read_note(id) {
        Ok((content, _)) => Ok(content),
        Err(MicaError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
            Err(MicaError::NoteNotFound(id.clone()))
        }
        Err(err) => Err(err),
    }
}
