//! `mica edit`: patch frontmatter, toggle tasks and append body text.

use std::collections::BTreeMap;
use std::path::PathBuf;

use clap::Args;
use mica_core::{
    FrontmatterPatch, MicaError, NoteId, PatchField, VaultStore, apply_note_edits, parse_note,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config_for_write, parse_note_id,
    print_json, to_json,
};

/// Arguments for `mica edit`.
#[derive(Debug, Args)]
pub struct EditArgs {
    /// Note id to edit.
    pub note_id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Replace the frontmatter title.
    #[arg(long)]
    pub set_title: Option<String>,
    /// Add a tag (repeatable).
    #[arg(long)]
    pub add_tag: Vec<String>,
    /// Remove a tag (repeatable).
    #[arg(long)]
    pub remove_tag: Vec<String>,
    /// Add an alias (repeatable).
    #[arg(long)]
    pub add_alias: Vec<String>,
    /// Remove an alias (repeatable).
    #[arg(long)]
    pub remove_alias: Vec<String>,
    /// Set an extra frontmatter field as `key=value` (repeatable).
    #[arg(long)]
    pub set: Vec<String>,
    /// Remove an extra frontmatter field (repeatable).
    #[arg(long)]
    pub unset: Vec<String>,
    /// Replace the `updated` frontmatter field.
    #[arg(long)]
    pub updated: Option<String>,
    /// Replace the `cover` field (empty string clears it).
    #[arg(long)]
    pub set_cover: Option<String>,
    /// Replace the `icon` field (empty string clears it).
    #[arg(long)]
    pub set_icon: Option<String>,
    /// Toggle the task at the zero-based index.
    #[arg(long)]
    pub toggle_task: Option<usize>,
    /// Append text to the note body.
    #[arg(long)]
    pub append: Option<String>,
    /// Expected current BLAKE3 content hash for optimistic concurrency control.
    #[arg(long)]
    pub expected_hash: Option<String>,
    /// Emit the updated note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica edit`.
pub fn run(args: EditArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir.clone());
    let id = parse_note_id(&args.note_id)?;
    let patch = build_patch(&args)?;
    if !patch_is_active(&patch) && args.toggle_task.is_none() && args.append.is_none() {
        return Err(CommandError::failure(
            "no edits requested; pass at least one edit flag",
        ));
    }
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    if let Some(task_index) = args.toggle_task {
        fail_core(validate_task_index(&store, &id, task_index))?;
    }
    let task_spec = args.toggle_task.map(|index| (index, None));
    let outcome = fail_core(apply_note_edits(
        &store,
        &mut index,
        &config,
        &id,
        patch_is_active(&patch).then_some(&patch),
        task_spec,
        args.append.as_deref(),
        args.expected_hash.as_deref(),
    ))?;
    let summary = outcome.value.summary;
    let task_state =
        task_spec.map(|(index, _)| (index, outcome.value.task_checked.unwrap_or(false)));
    if args.json {
        let mut value = serde_json::to_value(&summary)
            .map_err(|err| CommandError::failure(format!("cannot serialize output: {err}")))?;
        if let Some(warning) = &outcome.index_warning
            && let Some(object) = value.as_object_mut()
        {
            object.insert(
                "index_warning".to_owned(),
                serde_json::Value::String(warning.clone()),
            );
        }
        if let Some(warning) = &outcome.warning
            && let Some(object) = value.as_object_mut()
        {
            object.insert(
                "warning".to_owned(),
                serde_json::Value::String(warning.clone()),
            );
        }
        print_json(&to_json(&value)?);
    } else {
        if let Some(warning) = &outcome.index_warning {
            eprintln!("mica: warning: {warning}");
        }
        if let Some(warning) = &outcome.warning {
            eprintln!("mica: warning: {warning}");
        }
        match task_state {
            Some((task_index, checked)) => {
                let state = if checked { "checked" } else { "unchecked" };
                println!("updated {} (task {task_index}: {state})", id.as_str());
            }
            None => println!("updated {}", id.as_str()),
        }
    }
    Ok(())
}

pub(crate) fn validate_task_index(
    store: &VaultStore,
    id: &NoteId,
    task_index: usize,
) -> Result<(), MicaError> {
    let content = match store.read_note(id) {
        Ok((content, _)) => content,
        Err(MicaError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::NoteNotFound(id.clone()));
        }
        Err(err) => return Err(err),
    };
    let parsed = parse_note(id.clone(), &content, None);
    if task_index >= parsed.tasks.len() {
        return Err(MicaError::InvalidOperation(format!(
            "task index {task_index} is out of range"
        )));
    }
    Ok(())
}

pub(crate) fn build_patch(args: &EditArgs) -> Result<FrontmatterPatch, CommandError> {
    let mut set_extra = BTreeMap::new();
    for entry in &args.set {
        let (key, value) = entry.split_once('=').ok_or_else(|| {
            CommandError::failure(format!("invalid --set value: {entry} (expected key=value)"))
        })?;
        let key = key.trim();
        if key.is_empty() {
            return Err(CommandError::failure(format!(
                "invalid --set value: {entry} (empty key)"
            )));
        }
        let parsed = serde_json::from_str(value)
            .unwrap_or_else(|_| serde_json::Value::String(value.to_string()));
        set_extra.insert(key.to_string(), parsed);
    }
    Ok(FrontmatterPatch {
        title: args.set_title.clone(),
        created: None,
        add_tags: args.add_tag.clone(),
        remove_tags: args.remove_tag.clone(),
        add_aliases: args.add_alias.clone(),
        remove_aliases: args.remove_alias.clone(),
        set_extra,
        unset_extra: args.unset.clone(),
        updated: args.updated.clone(),
        cover: cli_patch_field(&args.set_cover),
        icon: cli_patch_field(&args.set_icon),
        favorite: None,
    })
}

pub(crate) fn patch_is_active(patch: &FrontmatterPatch) -> bool {
    patch.title.is_some()
        || !patch.add_tags.is_empty()
        || !patch.remove_tags.is_empty()
        || !patch.add_aliases.is_empty()
        || !patch.remove_aliases.is_empty()
        || !patch.set_extra.is_empty()
        || !patch.unset_extra.is_empty()
        || patch.updated.is_some()
        || !patch.cover.is_unchanged()
        || !patch.icon.is_unchanged()
        || patch.favorite.is_some()
        || patch.created.is_some()
}

fn cli_patch_field(value: &Option<String>) -> PatchField {
    match value {
        None => PatchField::Unchanged,
        Some(text) if text.trim().is_empty() => PatchField::Delete,
        Some(text) => PatchField::Set(text.clone()),
    }
}
