//! `mica inbox`: list captured inbox notes and promote them into the vault.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{InboxDateGroup, InboxPromoteRequest, list_inbox_groups, promote_inbox_note};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config, print_json, to_json,
    with_synced_vault,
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
}

/// Arguments for `mica inbox list`.
#[derive(Debug, Args)]
pub struct InboxListArgs {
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

/// Entry point for `mica inbox`.
pub fn run(args: InboxArgs) -> Result<(), CommandError> {
    match args.command {
        InboxCommand::List(args) => run_list(args),
        InboxCommand::Promote(args) => run_promote(args),
    }
}

fn run_list(args: InboxListArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let groups = with_synced_vault(&dir, |_store, index| Ok(list_inbox_groups(index)))?;
    if args.json {
        print_json(&to_json(&groups)?);
    } else {
        print_groups(&groups);
    }
    Ok(())
}

fn run_promote(args: InboxPromoteArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config(&dir)?;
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
