//! High-level vault write operations combining pure edits, atomic store writes
//! and index synchronization.

use std::time::SystemTime;

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::parse::parse_note;
use crate::query::{NoteSummary, get_note};
use crate::store::{VaultStore, system_time_to_iso8601};
use crate::templates::{TemplateContext, TemplateDateTime, render_template_with_created};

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
    let (summary, _) = create_note_with_cursor(store, index, config, options)?;
    Ok(summary)
}

/// Create a new note, returning its summary plus any template cursor char offset.
pub fn create_note_with_cursor(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
) -> Result<(NoteSummary, Option<usize>), MicaError> {
    let (id, content, cursor_offset) = if let Some(template) = options.template.as_deref() {
        let title = options.title.trim();
        let now = SystemTime::now();
        let ctx = TemplateContext {
            title: (!title.is_empty()).then(|| title.to_owned()),
            folder: options
                .folder
                .as_deref()
                .map(str::trim)
                .unwrap_or_default()
                .to_owned(),
            clipboard: options.clipboard.clone(),
            now: TemplateDateTime::from_system_time_offset(
                now,
                options.tz_offset_minutes.unwrap_or(0),
            ),
            locale: options.locale.unwrap_or_default(),
        };
        let created = system_time_to_iso8601(now);
        let rendered =
            render_template_with_created(store, config, template, &ctx, options, &created)?;
        (rendered.id, rendered.content, rendered.cursor_offset)
    } else {
        let (id, content) = render_new_note(options, config)?;
        (id, content, None)
    };
    store.create_note_atomic(&id, &content)?;
    index.upsert_note(store, &id)?;
    let summary = get_note(index, &id)?.ok_or(MicaError::NoteNotFound(id))?;
    Ok((summary, cursor_offset))
}

/// Patch a note's frontmatter, preserving its format and body, then sync the index.
pub fn patch_frontmatter(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: &FrontmatterPatch,
) -> Result<NoteSummary, MicaError> {
    let content = store.read_existing_note(id)?;
    let updated = update_frontmatter(id, &content, patch, config.frontmatter_format)?;
    store.write_note_atomic(id, &updated)?;
    index.upsert_note(store, id)?;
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
    let content = store.read_existing_note(id)?;
    let updated = toggle_task(&content, task_index, checked)?;
    store.write_note_atomic(id, &updated)?;
    index.upsert_note(store, id)?;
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
    let content = store.read_existing_note(id)?;
    let updated = append_body(&content, text);
    store.write_note_atomic(id, &updated)?;
    index.upsert_note(store, id)?;
    Ok(())
}
