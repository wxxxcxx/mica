//! `mica attachments`: list, upload, delete, clean up orphans and read metadata.

use std::fs;
use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{
    AttachmentInfo, AttachmentUploadResponse, cleanup_orphan_attachments, delete_attachment,
    list_attachments, list_orphan_attachments, save_attachment,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config,
    open_vault_with_config_for_write, print_json, to_json,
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
    /// Upload one or more local files into attachments.directory.
    Upload(AttachmentsUploadArgs),
    /// Delete one attachment (requires --force when referenced).
    Delete(AttachmentsDeleteArgs),
    /// Delete every orphan attachment in one call.
    CleanupOrphans(AttachmentsCleanupArgs),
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

/// Arguments for `mica attachments upload`.
#[derive(Debug, Args)]
pub struct AttachmentsUploadArgs {
    /// Files to upload; a trailing directory argument is treated as the vault dir.
    #[arg(value_name = "FILE")]
    pub files: Vec<PathBuf>,
    /// Explicit vault directory (defaults to the current directory).
    #[arg(long)]
    pub dir: Option<PathBuf>,
    /// Emit the upload response as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica attachments delete`.
#[derive(Debug, Args)]
pub struct AttachmentsDeleteArgs {
    /// Vault-relative attachment path.
    pub path: String,
    /// Delete even when referenced by notes.
    #[arg(long)]
    pub force: bool,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the delete report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica attachments cleanup-orphans`.
#[derive(Debug, Args)]
pub struct AttachmentsCleanupArgs {
    /// Confirm the two-step destructive cleanup explicitly.
    #[arg(long)]
    pub confirm: bool,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the cleanup report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica attachments`.
pub fn run(args: AttachmentsArgs) -> Result<(), CommandError> {
    match args.command {
        AttachmentsCommand::List(args) => run_list(args, false),
        AttachmentsCommand::Orphans(args) => run_list(args, true),
        AttachmentsCommand::Upload(args) => run_upload(args),
        AttachmentsCommand::Delete(args) => run_delete(args),
        AttachmentsCommand::CleanupOrphans(args) => run_cleanup(args),
    }
}

fn run_list(args: AttachmentsListArgs, orphans_only: bool) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config(&dir)?;
    fail_core(index.sync(&store))?;
    let items = if orphans_only {
        fail_core(list_orphan_attachments(&store, &index, &config))?
    } else {
        fail_core(list_attachments(&store, &index, &config))?
    };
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

pub(crate) fn resolve_upload_args(
    files: &[PathBuf],
    dir: Option<PathBuf>,
) -> (Vec<PathBuf>, Option<PathBuf>) {
    if dir.is_some() {
        return (files.to_vec(), dir);
    }
    if files.len() >= 2
        && let Some(last) = files.last()
        && last.is_dir()
    {
        return (files[..files.len() - 1].to_vec(), Some(last.clone()));
    }
    (files.to_vec(), None)
}

pub(crate) fn read_upload_files(
    files: &[PathBuf],
) -> Result<Vec<(String, String, Vec<u8>)>, CommandError> {
    if files.is_empty() {
        return Err(CommandError::usage(
            "attachments upload requires at least one file",
        ));
    }
    let mut out = Vec::with_capacity(files.len());
    for path in files {
        let bytes = fs::read(path).map_err(|err| {
            CommandError::failure(format!("cannot read {}: {err}", path.display()))
        })?;
        let filename = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| {
                CommandError::usage(format!("invalid attachment filename: {}", path.display()))
            })?
            .to_owned();
        let content_type = mime_guess::from_path(path)
            .first_or_octet_stream()
            .essence_str()
            .to_owned();
        out.push((filename, content_type, bytes));
    }
    Ok(out)
}

fn run_upload(args: AttachmentsUploadArgs) -> Result<(), CommandError> {
    let (files, dir) = resolve_upload_args(&args.files, args.dir);
    let dir = dir_or_current(dir);
    let uploads = read_upload_files(&files)?;
    let (config, store, _index) = open_vault_with_config_for_write(&dir)?;
    let mut reports = Vec::with_capacity(uploads.len());
    for (filename, content_type, bytes) in uploads {
        reports.push(fail_core(save_attachment(
            &store,
            &config,
            Some(&filename),
            Some(&content_type),
            &bytes,
        ))?);
    }
    let response = fail_core(AttachmentUploadResponse::from_reports(reports))?;
    if args.json {
        print_json(&to_json(&response)?);
    } else if let Some(all) = &response.files {
        for report in all {
            println!("uploaded {}", report.path);
        }
    } else {
        println!("uploaded {}", response.first.path);
    }
    Ok(())
}

fn run_delete(args: AttachmentsDeleteArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(delete_attachment(
        &store, &index, &config, &args.path, args.force,
    ))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("deleted {}", report.path);
    }
    Ok(())
}

fn run_cleanup(args: AttachmentsCleanupArgs) -> Result<(), CommandError> {
    if !args.confirm {
        return Err(CommandError::usage(
            "cleanup-orphans requires --confirm (this permanently deletes all orphan attachments)",
        ));
    }
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(cleanup_orphan_attachments(&store, &index, &config))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "removed {} orphan attachment(s), freed {} bytes",
            report.removed_count, report.freed_bytes
        );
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
    let modified = item.modified.as_deref().unwrap_or("-");
    println!(
        "{} kind={} size={} modified={} orphan={} referenced_by={}",
        item.path, item.kind, item.size, modified, item.is_orphan, refs
    );
}
