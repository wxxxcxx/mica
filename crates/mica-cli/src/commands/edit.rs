//! `mica edit`: patch frontmatter, toggle tasks and append body text.

use std::collections::BTreeMap;
use std::path::PathBuf;

use clap::Args;
use mica_core::{
    FrontmatterPatch, NoteId, append_note_body, get_note, patch_frontmatter, toggle_note_task,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config, print_json, to_json,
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
    /// Toggle the task at the zero-based index.
    #[arg(long)]
    pub toggle_task: Option<usize>,
    /// Append text to the note body.
    #[arg(long)]
    pub append: Option<String>,
    /// Emit the updated note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica edit`.
pub fn run(args: EditArgs) -> Result<(), CommandError> {
    if !has_any_edit(&args) {
        return Err(CommandError::failure(
            "no edits requested; pass at least one edit flag",
        ));
    }
    let dir = dir_or_current(args.dir.clone());
    let id = fail_core(NoteId::new(args.note_id.clone()))?;
    let (config, store, mut index) = open_vault_with_config(&dir)?;

    let patch = build_patch(&args)?;
    if patch_is_active(&patch) {
        fail_core(patch_frontmatter(&store, &mut index, &config, &id, &patch))?;
    }
    let mut task_state = None;
    if let Some(task_index) = args.toggle_task {
        let checked = fail_core(toggle_note_task(&store, &mut index, &id, task_index, None))?;
        task_state = Some((task_index, checked));
    }
    if let Some(text) = &args.append {
        fail_core(append_note_body(&store, &mut index, &id, text))?;
    }

    let summary = fail_core(get_note(&index, &id))?
        .ok_or_else(|| CommandError::failure(format!("note not found: {}", id.as_str())))?;
    if args.json {
        let rendered = to_json(&summary)?;
        print_json(&rendered);
    } else {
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

fn has_any_edit(args: &EditArgs) -> bool {
    args.set_title.is_some()
        || !args.add_tag.is_empty()
        || !args.remove_tag.is_empty()
        || !args.add_alias.is_empty()
        || !args.remove_alias.is_empty()
        || !args.set.is_empty()
        || !args.unset.is_empty()
        || args.updated.is_some()
        || args.toggle_task.is_some()
        || args.append.is_some()
}

fn build_patch(args: &EditArgs) -> Result<FrontmatterPatch, CommandError> {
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
        add_tags: args.add_tag.clone(),
        remove_tags: args.remove_tag.clone(),
        add_aliases: args.add_alias.clone(),
        remove_aliases: args.remove_alias.clone(),
        set_extra,
        unset_extra: args.unset.clone(),
        updated: args.updated.clone(),
    })
}

fn patch_is_active(patch: &FrontmatterPatch) -> bool {
    patch.title.is_some()
        || !patch.add_tags.is_empty()
        || !patch.remove_tags.is_empty()
        || !patch.add_aliases.is_empty()
        || !patch.remove_aliases.is_empty()
        || !patch.set_extra.is_empty()
        || !patch.unset_extra.is_empty()
        || patch.updated.is_some()
}
