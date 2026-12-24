//! `mica attachments`: list managed attachments or only orphaned ones.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{AttachmentInfo, VaultConfig, list_attachments, list_orphan_attachments};

use crate::commands::{
    CommandError, dir_or_current, fail_core, print_json, to_json, with_synced_vault,
};

/// Arguments for `mica attachments`.
#[derive(Debug, Args)]
pub struct AttachmentsArgs {
    #[command(subcommand)]
    pub command: AttachmentsCommand,
}

/// Attachment subcommands.
#[derive(Debug, Subcommand)]
pub enum AttachmentsCommand {
    /// List all attachments with reference counts.
    List(AttachmentsListArgs),
    /// List attachments not referenced by any note.
    Orphans(AttachmentsListArgs),
}

/// Arguments shared by `mica attachments list` and `mica attachments orphans`.
#[derive(Debug, Args)]
pub struct AttachmentsListArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the attachment list as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica attachments`.
pub fn run(args: AttachmentsArgs) -> Result<(), CommandError> {
    match args.command {
        AttachmentsCommand::List(args) => run_list(args, false),
        AttachmentsCommand::Orphans(args) => run_list(args, true),
    }
}

fn run_list(args: AttachmentsListArgs, orphans_only: bool) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let config = fail_core(VaultConfig::load(&dir))?;
    let items = with_synced_vault(&dir, |store, index| {
        let result = if orphans_only {
            list_orphan_attachments(store, index, &config)
        } else {
            list_attachments(store, index, &config)
        };
        fail_core(result)
    })?;
    if args.json {
        print_json(&to_json(&items)?);
    } else if items.is_empty() {
        if orphans_only {
            println!("no orphan attachments");
        } else {
            println!("no attachments");
        }
    } else {
        for item in &items {
            print_item(item);
        }
    }
    Ok(())
}

fn print_item(item: &AttachmentInfo) {
    let refs: Vec<&str> = item.referenced_by.iter().map(|id| id.as_str()).collect();
    let refs = if refs.is_empty() {
        "-".to_owned()
    } else {
        refs.join(",")
    };
    println!(
        "{} size={} orphan={} referenced_by={}",
        item.path, item.size, item.is_orphan, refs
    );
}
