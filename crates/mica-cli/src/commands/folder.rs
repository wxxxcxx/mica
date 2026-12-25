//! `mica folder`: create vault folders or list every folder in the vault.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{FolderReport, set_folder_icon, trash_folder};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_for_write, print_json, to_json,
    with_synced_vault,
};

/// Arguments for `mica folder`.
#[derive(Debug, Args)]
pub struct FolderArgs {
    #[command(subcommand)]
    pub command: FolderCommand,
}

/// Folder subcommands.
#[derive(Debug, Subcommand)]
pub enum FolderCommand {
    /// Create a folder (including missing parents).
    Create(FolderCreateArgs),
    /// List vault folders, including empty ones.
    List(FolderListArgs),
    /// Move a folder into the trash.
    Delete(FolderDeleteArgs),
    /// Set or clear a folder icon.
    Icon(FolderIconArgs),
}

/// Arguments for `mica folder create`.
#[derive(Debug, Args)]
pub struct FolderCreateArgs {
    /// Vault-relative folder path to create.
    pub path: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the created folder path as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica folder list`.
#[derive(Debug, Args)]
pub struct FolderListArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the folder list as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica folder delete`.
#[derive(Debug, Args)]
pub struct FolderDeleteArgs {
    /// Vault-relative folder path to move into trash.
    pub path: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the trash report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica folder icon`.
#[derive(Debug, Args)]
pub struct FolderIconArgs {
    /// Vault-relative folder path.
    pub path: String,
    /// Optional emoji/icon and optional trailing vault directory.
    #[arg(value_name = "ARG")]
    pub rest: Vec<String>,
    /// Clear the folder icon.
    #[arg(long)]
    pub clear: bool,
    /// Emit the stored icon entry as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica folder`.
pub fn run(args: FolderArgs) -> Result<(), CommandError> {
    match args.command {
        FolderCommand::Create(args) => run_create(args),
        FolderCommand::List(args) => run_list(args),
        FolderCommand::Delete(args) => run_delete(args),
        FolderCommand::Icon(args) => run_icon(args),
    }
}

fn run_create(args: FolderCreateArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, _index) = open_vault_for_write(&dir)?;
    let path = fail_core(store.create_folder(&args.path))?;
    let report = FolderReport { path };
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("created folder {}", report.path);
    }
    Ok(())
}

fn run_list(args: FolderListArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let folders = with_synced_vault(&dir, |store, _index| fail_core(store.list_folders()))?;
    if args.json {
        print_json(&to_json(&folders)?);
    } else if folders.is_empty() {
        println!("no folders");
    } else {
        for folder in &folders {
            println!("{folder}");
        }
    }
    Ok(())
}

fn run_delete(args: FolderDeleteArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(trash_folder(&store, &mut index, &args.path))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "deleted folder {} (trash id {})",
            report.entry.original_path, report.entry.id
        );
    }
    Ok(())
}

fn run_icon(args: FolderIconArgs) -> Result<(), CommandError> {
    let (icon, dir) = if args.clear {
        (None, args.rest.first().map(PathBuf::from))
    } else {
        let Some(icon) = args.rest.first().cloned() else {
            return Err(CommandError::failure(
                "folder icon requires an emoji or --clear",
            ));
        };
        (Some(icon), args.rest.get(1).map(PathBuf::from))
    };
    let dir = dir_or_current(dir);
    let (store, _index) = open_vault_for_write(&dir)?;
    let entry = fail_core(set_folder_icon(&store, &args.path, icon.as_deref()))?;
    if args.json {
        print_json(&to_json(&entry)?);
    } else if let Some(value) = &entry.icon {
        println!("set icon for {} to {}", entry.path, value);
    } else {
        println!("cleared icon for {}", entry.path);
    }
    Ok(())
}
