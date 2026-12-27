//! High-level vault write operations combining pure edits, atomic store writes
//! and index synchronization.

use std::time::SystemTime;

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::parse::{extract_frontmatter, parse_note};
use crate::query::{NoteSummary, get_note, note_detail_from_disk};
use crate::store::{NoteWrite, VaultStore, system_time_to_iso8601};
use crate::templates::{
    TemplateContext, TemplateDateTime, TemplateLocale, parse_date_baseline,
    render_template_with_created, validate_tz_offset_minutes,
};

use super::body::{append_body, replace_body, toggle_task};
use super::create::{CreateNoteOptions, render_new_note_with_created};
use super::frontmatter::{FrontmatterPatch, update_frontmatter, update_frontmatter_with_warning};
use super::index_warning;

/// Result of a disk write plus optional in-memory index warning.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteOutcome<T> {
    pub value: T,
    pub index_warning: Option<String>,
    pub warning: Option<String>,
}

/// Result of applying a combined note edit to one note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteEditResult {
    pub summary: NoteSummary,
    pub content: String,
    pub task_checked: Option<bool>,
}

/// Create a new note from options, sync the index and return its summary.
pub fn create_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
) -> Result<NoteSummary, MicaError> {
    let outcome = create_note_with_cursor_outcome(store, index, config, options)?;
    Ok(outcome.value.0)
}

/// Create a new note, returning its summary plus any template cursor char offset.
pub fn create_note_with_cursor(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
) -> Result<(NoteSummary, Option<usize>), MicaError> {
    let outcome = create_note_with_cursor_outcome(store, index, config, options)?;
    Ok(outcome.value)
}

/// Create a new note and report an index warning when the disk write succeeded.
pub fn create_note_with_cursor_outcome(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
) -> Result<WriteOutcome<(NoteSummary, Option<usize>)>, MicaError> {
    create_note_with_cursor_outcome_at(store, index, config, options, SystemTime::now())
}

/// Create a note using an explicit clock value for deterministic template rendering.
pub fn create_note_with_cursor_outcome_at(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    options: &CreateNoteOptions,
    now: SystemTime,
) -> Result<WriteOutcome<(NoteSummary, Option<usize>)>, MicaError> {
    let _lock = store.lock_writes()?;
    let created = system_time_to_iso8601(now);
    let offset = match options.tz_offset_minutes {
        Some(offset) => {
            validate_tz_offset_minutes(offset)?;
            offset
        }
        None => crate::timezone::timezone_offset_minutes(&config.timezone, now)?,
    };
    let locale = match options.locale {
        Some(locale) => locale,
        None => crate::timezone::parse_vault_locale(&config.locale)?,
    };
    let template_now = options
        .date
        .as_deref()
        .map(str::trim)
        .filter(|date| !date.is_empty())
        .and_then(parse_date_baseline)
        .unwrap_or_else(|| TemplateDateTime::from_system_time_offset(now, offset));
    let (id, content, cursor_offset) = if let Some(template) = options.template.as_deref() {
        let title = options.title.trim();
        let ctx = TemplateContext {
            title: (!title.is_empty()).then(|| title.to_owned()),
            folder: options
                .folder
                .as_deref()
                .map(str::trim)
                .unwrap_or_default()
                .to_owned(),
            clipboard: options.clipboard.clone(),
            now: template_now,
            locale,
        };
        let rendered =
            render_template_with_created(store, config, template, &ctx, options, &created)?;
        (rendered.id, rendered.content, rendered.cursor_offset)
    } else {
        let (id, content) = render_new_note_with_created(options, config, &created)?;
        (id, content, None)
    };
    store.create_note_atomic(&id, &content)?;
    if let Some(template_name) = options.template.as_deref() {
        let _ = crate::templates::record_template_use(store, template_name);
    }
    let template = store.is_template_id(&id);
    let index_warning = update_index_after_write(store, index, &id, template);
    let summary = if template || index_warning.is_some() {
        note_detail_from_disk(store, &id)?.summary
    } else {
        get_note(index, &id)?.ok_or(MicaError::NoteNotFound(id))?
    };
    Ok(WriteOutcome {
        value: (summary, cursor_offset),
        index_warning,
        warning: None,
    })
}

/// Patch a note's frontmatter, preserving its format and body, then sync the index.
pub fn patch_frontmatter(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: &FrontmatterPatch,
) -> Result<NoteSummary, MicaError> {
    let outcome = patch_frontmatter_outcome(store, index, config, id, patch)?;
    Ok(outcome.value.summary)
}

/// Patch frontmatter and report an index warning when the disk write succeeded.
pub fn patch_frontmatter_outcome(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: &FrontmatterPatch,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    apply_note_edits(store, index, config, id, Some(patch), None, None, None)
}

/// Toggle a note task by index and return its new checked state.
pub fn toggle_note_task(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    task_index: usize,
    checked: Option<bool>,
) -> Result<bool, MicaError> {
    let outcome = toggle_note_task_outcome(store, index, id, task_index, checked)?;
    Ok(outcome.value.task_checked.unwrap_or(false))
}

/// Toggle a task and report an index warning when the disk write succeeded.
pub fn toggle_note_task_outcome(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    task_index: usize,
    checked: Option<bool>,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    let config = VaultConfig::default();
    apply_note_edits(
        store,
        index,
        &config,
        id,
        None,
        Some((task_index, checked)),
        None,
        None,
    )
}

/// Append text to a note body and sync the index.
pub fn append_note_body(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    text: &str,
) -> Result<(), MicaError> {
    append_note_body_outcome(store, index, id, text).map(|_| ())
}

/// Append body text and report an index warning when the disk write succeeded.
pub fn append_note_body_outcome(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    text: &str,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    let config = VaultConfig::default();
    apply_note_edits(store, index, &config, id, None, None, Some(text), None)
}

/// Apply frontmatter, task and append edits in memory, then write and index once.
pub fn apply_note_edits(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: Option<&FrontmatterPatch>,
    task: Option<(usize, Option<bool>)>,
    append: Option<&str>,
    expected_hash: Option<&str>,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    apply_note_edits_with_body(
        store,
        index,
        config,
        id,
        patch,
        None,
        task,
        append,
        expected_hash,
    )
}

/// Replace the whole note file verbatim (frontmatter included), as the
/// web source editor edits it. Same CAS + indexing path as body edits.
pub fn apply_note_content(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    content: &str,
    expected_hash: Option<&str>,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    apply_note_edits_impl(
        store,
        index,
        config,
        id,
        None,
        None,
        Some(content),
        None,
        None,
        expected_hash,
    )
}

/// Patch frontmatter and/or replace the note body, optionally toggling a task and appending text.
pub fn apply_note_edits_with_body(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: Option<&FrontmatterPatch>,
    body: Option<&str>,
    task: Option<(usize, Option<bool>)>,
    append: Option<&str>,
    expected_hash: Option<&str>,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    apply_note_edits_impl(
        store,
        index,
        config,
        id,
        patch,
        body,
        None,
        task,
        append,
        expected_hash,
    )
}

#[allow(clippy::too_many_arguments)]
fn apply_note_edits_impl(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    patch: Option<&FrontmatterPatch>,
    body: Option<&str>,
    content: Option<&str>,
    task: Option<(usize, Option<bool>)>,
    append: Option<&str>,
    expected_hash: Option<&str>,
) -> Result<WriteOutcome<NoteEditResult>, MicaError> {
    let _lock = store.lock_writes()?;
    let original = store.read_existing_note(id)?;
    if let Some(expected) = expected_hash {
        let current = VaultStore::hash_content(&original);
        if !current.eq_ignore_ascii_case(expected.trim()) {
            return Err(MicaError::ContentHashMismatch { current });
        }
    }
    let mut updated = match content {
        Some(whole) => whole.to_owned(),
        None => original,
    };
    let mut warning = None;
    if let Some(patch) = patch {
        let (patched, patch_warning) =
            update_frontmatter_with_warning(id, &updated, patch, config.frontmatter_format)?;
        updated = patched;
        warning = patch_warning;
    }
    if let Some(new_body) = body {
        updated = replace_body(&updated, new_body);
    }
    let mut task_checked = None;
    if let Some((task_index, checked)) = task {
        updated = toggle_task(&updated, task_index, checked)?;
        let parsed = parse_note(id.clone(), &updated, None);
        task_checked = parsed.tasks.get(task_index).map(|task| task.checked);
    }
    if let Some(text) = append {
        updated = append_body(&updated, text);
    }
    store.commit_transaction(
        None,
        vec![NoteWrite {
            id: id.clone(),
            content: updated.clone(),
            create_only: false,
            expected_hash: expected_hash.map(str::to_owned),
        }],
    )?;
    let template = store.is_template_id(id);
    let index_warning = update_index_after_write(store, index, id, template);
    let summary = if template || index_warning.is_some() {
        note_detail_from_disk(store, id)?.summary
    } else {
        get_note(index, id)?.ok_or_else(|| MicaError::NoteNotFound(id.clone()))?
    };
    Ok(WriteOutcome {
        value: NoteEditResult {
            summary,
            content: updated,
            task_checked,
        },
        index_warning,
        warning,
    })
}

fn update_index_after_write(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    template: bool,
) -> Option<String> {
    if template {
        let _ = index.remove_note(id);
        None
    } else {
        index
            .upsert_note(store, id)
            .err()
            .map(|err| index_warning(&err))
    }
}

/// Rename only a note's frontmatter title without changing its file path.
pub fn rename_note_title(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    title: &str,
) -> Result<NoteSummary, MicaError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(MicaError::InvalidOperation(
            "note title must not be empty".to_owned(),
        ));
    }
    let patch = FrontmatterPatch {
        title: Some(trimmed.to_owned()),
        ..FrontmatterPatch::default()
    };
    let outcome = apply_note_edits(store, index, config, id, Some(&patch), None, None, None)?;
    Ok(outcome.value.summary)
}

/// Set or clear the note's favorite flag in frontmatter while preserving format.
pub fn set_favorite(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    favorite: bool,
) -> Result<NoteSummary, MicaError> {
    let patch = FrontmatterPatch {
        favorite: Some(favorite),
        ..FrontmatterPatch::default()
    };
    patch_frontmatter(store, index, config, id, &patch)
}

/// Duplicate a note in the same folder with a new title, filename and timestamps.
pub fn duplicate_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    id: &NoteId,
    locale: Option<TemplateLocale>,
) -> Result<NoteSummary, MicaError> {
    let _lock = store.lock_writes()?;
    let content = store.read_existing_note(id)?;
    let extraction = extract_frontmatter(&content);
    if !extraction.diagnostics.is_empty() {
        let message = extraction
            .diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(MicaError::MalformedFrontmatter {
            id: id.clone(),
            message,
        });
    }
    let parsed = parse_note(id.clone(), &content, None);
    let resolved_locale = match locale {
        Some(locale) => locale,
        None => crate::timezone::parse_vault_locale(&config.locale)?,
    };
    let suffix = match resolved_locale {
        TemplateLocale::Zh => " 副本",
        TemplateLocale::En => " copy",
    };
    let new_title = format!("{}{}", parsed.title, suffix);
    let parent = id.parent_dir();
    let stem = id.stem();
    let mut attempt = 1u32;
    let new_id = loop {
        let name = if attempt == 1 {
            format!("{stem}-copy.md")
        } else {
            format!("{stem}-copy-{attempt}.md")
        };
        let candidate = NoteId::new(if parent.is_empty() {
            name
        } else {
            format!("{parent}/{name}")
        })?;
        if !store.resolve_write_path(&candidate)?.exists() {
            break candidate;
        }
        attempt += 1;
        if attempt > 10_000 {
            return Err(MicaError::InvalidOperation(format!(
                "too many duplicate name collisions for `{}`",
                id.as_str()
            )));
        }
    };
    let now = system_time_to_iso8601(SystemTime::now());
    let patch = FrontmatterPatch {
        title: Some(new_title),
        created: Some(now.clone()),
        updated: Some(now),
        remove_aliases: parsed.frontmatter.aliases.clone(),
        favorite: Some(parsed.frontmatter.favorite),
        ..FrontmatterPatch::default()
    };
    let updated = update_frontmatter(&new_id, &content, &patch, config.frontmatter_format)?;
    store.create_note_atomic(&new_id, &updated)?;
    let template = store.is_template_id(&new_id);
    let index_warning = update_index_after_write(store, index, &new_id, template);
    let summary = if template || index_warning.is_some() {
        note_detail_from_disk(store, &new_id)?.summary
    } else {
        get_note(index, &new_id)?.ok_or(MicaError::NoteNotFound(new_id))?
    };
    Ok(summary)
}
