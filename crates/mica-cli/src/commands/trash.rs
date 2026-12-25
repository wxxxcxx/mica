//! `mica trash`: list, restore or empty soft-deleted vault entries.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{
    TrashEntry, TrashItemKind, empty_trash, list_trash_with_diagnostics, purge_trash_entry,
    restore_trash_entry,
};

use crate::commands::{
    CommandError, dir_or_current, display_timestamp, fail_core, open_vault, open_vault_for_write,
    print_json, to_json,
};

/// Arguments for `mica trash`.
#[derive(Debug, Args)]
pub struct TrashArgs {
    #[command(subcommand)]
    pub command: TrashCommand,
}

/// Trash subcommands.
#[derive(Debug, Subcommand)]
pub enum TrashCommand {
    /// List trashed entries.
    List(TrashListArgs),
    /// Restore one trashed note or folder.
    Restore(TrashRestoreArgs),
    /// Permanently delete one trashed entry.
    Purge(TrashPurgeArgs),
    /// Permanently delete all trashed entries.
    Empty(TrashEmptyArgs),
}

/// Arguments for `mica trash list`.
#[derive(Debug, Args)]
pub struct TrashListArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the entries as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica trash restore`.
#[derive(Debug, Args)]
pub struct TrashRestoreArgs {
    /// Trash entry id to restore.
    pub id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the restore report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica trash purge`.
#[derive(Debug, Args)]
pub struct TrashPurgeArgs {
    /// Trash entry id to permanently delete.
    pub id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the purged entry as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica trash empty`.
#[derive(Debug, Args)]
pub struct TrashEmptyArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the empty report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica trash`.
pub fn run(args: TrashArgs) -> Result<(), CommandError> {
    match args.command {
        TrashCommand::List(args) => run_list(args),
        TrashCommand::Restore(args) => run_restore(args),
        TrashCommand::Purge(args) => run_purge(args),
        TrashCommand::Empty(args) => run_empty(args),
    }
}

fn run_list(args: TrashListArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, _index) = open_vault(&dir)?;
    let (entries, diagnostics) = fail_core(list_trash_with_diagnostics(&store))?;
    for diagnostic in &diagnostics {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
    if args.json {
        print_json(&to_json(&entries)?);
    } else if entries.is_empty() {
        println!("trash is empty");
    } else {
        for entry in &entries {
            print_entry(entry);
        }
    }
    Ok(())
}

fn run_restore(args: TrashRestoreArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    let report = fail_core(restore_trash_entry(&store, &mut index, &args.id))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("restored {}", report.restored_path);
    }
    Ok(())
}

fn run_purge(args: TrashPurgeArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, _) = open_vault_for_write(&dir)?;
    let entry = fail_core(purge_trash_entry(&store, &args.id))?;
    if args.json {
        print_json(&to_json(&entry)?);
    } else {
        println!("purged {} ({})", entry.id, entry.original_path);
    }
    Ok(())
}

fn run_empty(args: TrashEmptyArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, _index) = open_vault_for_write(&dir)?;
    let report = fail_core(empty_trash(&store))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("emptied {} item(s)", report.removed_count);
    }
    Ok(())
}

fn print_entry(entry: &TrashEntry) {
    let kind = match entry.kind {
        TrashItemKind::Note => "note",
        TrashItemKind::Folder => "folder",
    };
    let title = entry.title.as_deref().unwrap_or("-");
    println!(
        "{} {} {} deleted_at={} title={}",
        entry.id,
        kind,
        entry.original_path,
        display_timestamp(&entry.deleted_at),
        title
    );
}
