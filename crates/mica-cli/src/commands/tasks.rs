//! `mica tasks`: list tasks across the vault and toggle task checkboxes.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{NoteId, TaskFilter, TaskRecord, TaskToggleReport, list_tasks, toggle_note_task};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_for_write, print_json, to_json,
    with_synced_vault,
};

/// Arguments for `mica tasks`.
#[derive(Debug, Args)]
pub struct TasksArgs {
    #[command(subcommand)]
    pub command: TasksCommand,
}

/// Task subcommands.
#[derive(Debug, Subcommand)]
pub enum TasksCommand {
    /// List tasks with optional checked/tag/note filters.
    List(TasksListArgs),
    /// Toggle one task checkbox.
    Toggle(TasksToggleArgs),
}

/// Arguments for `mica tasks list`.
#[derive(Debug, Args)]
pub struct TasksListArgs {
    /// Filter by checked state.
    #[arg(long)]
    pub checked: Option<bool>,
    /// Require this tag.
    #[arg(long)]
    pub tag: Option<String>,
    /// Restrict to one note id.
    #[arg(long)]
    pub note: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit tasks as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica tasks toggle`.
#[derive(Debug, Args)]
pub struct TasksToggleArgs {
    /// Note id containing the task.
    pub note_id: String,
    /// Zero-based task index.
    pub index: usize,
    /// Explicit checked state; omit to toggle.
    #[arg(long)]
    pub checked: Option<bool>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the toggle report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica tasks`.
pub fn run(args: TasksArgs) -> Result<(), CommandError> {
    match args.command {
        TasksCommand::List(args) => run_list(args),
        TasksCommand::Toggle(args) => run_toggle(args),
    }
}

fn run_list(args: TasksListArgs) -> Result<(), CommandError> {
    let note_id = match args.note.as_deref() {
        Some(raw) => Some(fail_core(NoteId::new(raw.trim().to_owned()))?),
        None => None,
    };
    let filter = TaskFilter {
        checked: args.checked,
        note_id,
        tag: args.tag.map(|tag| tag.trim_start_matches('#').to_owned()),
    };
    let dir = dir_or_current(args.dir);
    let tasks = with_synced_vault(&dir, |_store, index| fail_core(list_tasks(index, &filter)))?;
    if args.json {
        print_json(&to_json(&tasks)?);
    } else {
        print_tasks(&tasks);
    }
    Ok(())
}

fn run_toggle(args: TasksToggleArgs) -> Result<(), CommandError> {
    let note_id = fail_core(NoteId::new(args.note_id.trim().to_owned()))?;
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let checked = fail_core(toggle_note_task(
        &store,
        &mut index,
        &note_id,
        args.index,
        args.checked,
    ))?;
    let report = TaskToggleReport {
        note_id,
        index: args.index,
        checked,
    };
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "{} task {}: {}",
            report.note_id.as_str(),
            report.index,
            if report.checked {
                "checked"
            } else {
                "unchecked"
            }
        );
    }
    Ok(())
}

pub(crate) fn print_tasks(tasks: &[TaskRecord]) {
    if tasks.is_empty() {
        println!("no tasks");
        return;
    }
    for task in tasks {
        let mark = if task.checked { "x" } else { " " };
        println!(
            "{}\t{}\t[{}] {}",
            task.note_id.as_str(),
            task.span.start,
            mark,
            task.text
        );
    }
}
