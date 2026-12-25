//! `mica inbox`: list captured inbox notes and promote them into the vault.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{
    InboxDateGroup, InboxPromoteRequest, archive_inbox_note,
    list_archived_inbox_groups_with_config, list_inbox_groups_with_config, promote_inbox_note,
    unarchive_inbox_note,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, load_config_and_store, open_vault_for_write,
    open_vault_with_config_for_write, print_json, to_json,
};

/// Arguments for `mica inbox`.
#[derive(Debug, Args)]
pub struct InboxArgs {
    #[command(subcommand)]
    pub command: InboxCommand,
}

/// Inbox subcommands.
#[derive(Debug, Subcommand)]
pub enum InboxCommand {
    /// List inbox notes grouped by date.
    List(InboxListArgs),
    /// Move one inbox note out of inbox/, registering its timestamp alias.
    Promote(InboxPromoteArgs),
    /// Move one inbox note into inbox/archive/, keeping its timestamp filename.
    Archive(InboxArchiveArgs),
    /// Move one archived inbox note back into inbox/.
    Unarchive(InboxArchiveArgs),
}

/// Arguments for `mica inbox list`.
#[derive(Debug, Args)]
pub struct InboxListArgs {
    /// List archived inbox notes instead of active ones.
    #[arg(long)]
    pub archived: bool,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit grouped inbox items as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica inbox promote`.
#[derive(Debug, Args)]
pub struct InboxPromoteArgs {
    /// Inbox item id (timestamp stem).
    pub id: String,
    /// Destination folder inside the vault.
    #[arg(long)]
    pub folder: Option<String>,
    /// Optional new title.
    #[arg(long)]
    pub title: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the promote report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica inbox archive` and `unarchive`.
#[derive(Debug, Args)]
pub struct InboxArchiveArgs {
    /// Inbox note id or inbox-relative path.
    pub note: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the move report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica inbox`.
pub fn run(args: InboxArgs) -> Result<(), CommandError> {
    match args.command {
        InboxCommand::List(args) => run_list(args),
        InboxCommand::Promote(args) => run_promote(args),
        InboxCommand::Archive(args) => run_archive(args, true),
        InboxCommand::Unarchive(args) => run_archive(args, false),
    }
}

fn run_list(args: InboxListArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store(&dir)?;
    let (index, _) = fail_core(mica_core::VaultIndex::build(
        &store,
        config.search.tokenizer,
    ))?;
    let groups = if args.archived {
        list_archived_inbox_groups_with_config(&index, &config)
    } else {
        list_inbox_groups_with_config(&index, &config)
    };
    if args.json {
        print_json(&to_json(&groups)?);
    } else {
        print_groups(&groups);
    }
    Ok(())
}

fn run_promote(args: InboxPromoteArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let request = InboxPromoteRequest {
        folder: args.folder,
        title: args.title,
    };
    let report = fail_core(promote_inbox_note(
        &store, &mut index, &config, &args.id, &request,
    ))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "promoted {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
    }
    Ok(())
}

fn run_archive(args: InboxArchiveArgs, archive: bool) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    let report = if archive {
        fail_core(archive_inbox_note(&store, &mut index, &args.note))?
    } else {
        fail_core(unarchive_inbox_note(&store, &mut index, &args.note))?
    };
    if args.json {
        print_json(&to_json(&report)?);
    } else if archive {
        println!(
            "archived {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
    } else {
        println!(
            "unarchived {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
    }
    Ok(())
}

pub(crate) fn print_groups(groups: &[InboxDateGroup]) {
    if groups.is_empty() {
        println!("inbox is empty");
        return;
    }
    for group in groups {
        println!("{}", group.date);
        for item in &group.items {
            println!("  {}  {}  {}", item.id, item.title, item.path.as_str());
        }
    }
}
