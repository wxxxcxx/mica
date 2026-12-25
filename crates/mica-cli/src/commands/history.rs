//! `mica history`: inspect, initialize and restore Git-backed note versions.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{
    HistoryCommit, HistoryStatus, NoteId, history_status, init_history, note_history,
    read_note_revision, restore_note_revision,
};

use crate::commands::{
    CommandError, dir_or_current, display_timestamp, fail_core, open_vault, open_vault_for_write,
    open_vault_with_config_for_write, print_json, to_json,
};

/// Arguments for `mica history`.
#[derive(Debug, Args)]
pub struct HistoryArgs {
    #[command(subcommand)]
    pub command: HistoryCommand,
}

/// History subcommands.
#[derive(Debug, Subcommand)]
pub enum HistoryCommand {
    /// Show version history status.
    Status(HistoryStatusArgs),
    /// Initialize Git history and create the initial commit.
    Init(HistoryInitArgs),
    /// List commits touching one note.
    List(HistoryListArgs),
    /// Show a note's content at one revision.
    Show(HistoryShowArgs),
    /// Restore a note to an older revision (requires --confirm).
    Restore(HistoryRestoreArgs),
}

/// Arguments for `mica history status`.
#[derive(Debug, Args)]
pub struct HistoryStatusArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit status as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica history init`.
#[derive(Debug, Args)]
pub struct HistoryInitArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit status as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica history list`.
#[derive(Debug, Args)]
pub struct HistoryListArgs {
    /// Note id.
    pub note_id: String,
    /// Maximum commits to return.
    #[arg(long, default_value_t = 50)]
    pub limit: usize,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit commits as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica history show`.
#[derive(Debug, Args)]
pub struct HistoryShowArgs {
    /// Note id.
    pub note_id: String,
    /// Revision hash.
    pub rev: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit revision content as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica history restore`.
#[derive(Debug, Args)]
pub struct HistoryRestoreArgs {
    /// Note id.
    pub note_id: String,
    /// Revision hash.
    pub rev: String,
    /// Confirm the restore (two-step confirmation).
    #[arg(long)]
    pub confirm: bool,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the restore report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica history`.
pub fn run(args: HistoryArgs) -> Result<(), CommandError> {
    match args.command {
        HistoryCommand::Status(args) => run_status(args),
        HistoryCommand::Init(args) => run_init(args),
        HistoryCommand::List(args) => run_list(args),
        HistoryCommand::Show(args) => run_show(args),
        HistoryCommand::Restore(args) => run_restore(args),
    }
}

fn parse_note(raw: &str) -> Result<NoteId, CommandError> {
    fail_core(NoteId::new(raw.trim().to_owned()))
}

fn run_status(args: HistoryStatusArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, _) = open_vault(&dir)?;
    let status = fail_core(history_status(store.root(), None, None))?;
    if args.json {
        print_json(&to_json(&status)?);
    } else {
        print_status(&status);
    }
    Ok(())
}

fn run_init(args: HistoryInitArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, _) = open_vault_with_config_for_write(&dir)?;
    let status = fail_core(init_history(store.root(), &config))?;
    if args.json {
        print_json(&to_json(&status)?);
    } else {
        print_status(&status);
    }
    Ok(())
}

fn run_list(args: HistoryListArgs) -> Result<(), CommandError> {
    let id = parse_note(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let (store, _) = open_vault(&dir)?;
    let commits = fail_core(note_history(&store, &id, args.limit))?;
    if args.json {
        print_json(&to_json(&commits)?);
    } else {
        print_commits(&commits);
    }
    Ok(())
}

fn run_show(args: HistoryShowArgs) -> Result<(), CommandError> {
    let id = parse_note(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let (store, _) = open_vault(&dir)?;
    let revision = fail_core(read_note_revision(&store, &id, &args.rev))?;
    if args.json {
        print_json(&to_json(&revision)?);
    } else {
        print!("{}", revision.content);
        if !revision.content.ends_with('\n') {
            println!();
        }
    }
    Ok(())
}

fn run_restore(args: HistoryRestoreArgs) -> Result<(), CommandError> {
    if !args.confirm {
        return Err(CommandError::failure(
            "restore requires --confirm (this overwrites the current note content)",
        ));
    }
    let id = parse_note(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(restore_note_revision(&store, &mut index, &id, &args.rev))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("restored {} to {}", report.path.as_str(), report.rev);
    }
    Ok(())
}

pub(crate) fn print_status(status: &HistoryStatus) {
    println!(
        "history: enabled={} git_available={} dirty_files={}",
        status.enabled, status.git_available, status.dirty_files
    );
    if let Some(op) = &status.in_progress_op {
        println!("in_progress_op: {op}");
    }
    if let Some(at) = &status.last_auto_commit_at {
        println!("last_auto_commit_at: {}", display_timestamp(at));
    }
    if let Some(err) = &status.last_push_error {
        println!("last_push_error: {err}");
    }
    for warning in &status.warnings {
        eprintln!("mica: warning: {warning}");
    }
}

pub(crate) fn print_commits(commits: &[HistoryCommit]) {
    if commits.is_empty() {
        println!("no commits");
        return;
    }
    for commit in commits {
        println!(
            "{} {} {} <{}> {}",
            commit.short_rev,
            display_timestamp(&commit.timestamp),
            commit.author_name,
            commit.author_email,
            commit.message
        );
    }
}
