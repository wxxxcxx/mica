//! In-memory detail loaders for `NoteDetail` child fields.

use crate::error::{Diagnostic, MicaError};
use crate::index::VaultIndex;
use crate::model::{AssetRef, Heading, NoteId, TaskItem};

pub(crate) fn load_headings(index: &VaultIndex, id: &NoteId) -> Result<Vec<Heading>, MicaError> {
    Ok(index
        .get_note(id)
        .map(|note| note.headings.clone())
        .unwrap_or_default())
}

pub(crate) fn load_tasks(index: &VaultIndex, id: &NoteId) -> Result<Vec<TaskItem>, MicaError> {
    Ok(index
        .get_note(id)
        .map(|note| note.tasks.clone())
        .unwrap_or_default())
}

pub(crate) fn load_assets(index: &VaultIndex, id: &NoteId) -> Result<Vec<AssetRef>, MicaError> {
    Ok(index
        .get_note(id)
        .map(|note| note.assets.clone())
        .unwrap_or_default())
}

pub(crate) fn load_diagnostics(
    index: &VaultIndex,
    id: &NoteId,
) -> Result<Vec<Diagnostic>, MicaError> {
    Ok(index
        .get_note(id)
        .map(|note| note.diagnostics.clone())
        .unwrap_or_default())
}
