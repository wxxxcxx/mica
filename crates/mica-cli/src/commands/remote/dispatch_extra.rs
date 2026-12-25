//! Remote folder, trash, attachment and capture handlers.

use mica_core::{
    AttachmentInfo, FolderReport, InboxCaptureRequest, InboxItem, TrashEmptyReport, TrashEntry,
    TrashRestoreReport,
};
use serde::Serialize;

use super::super::output::{
    emit, encode_component, encode_path_value, output_tag_op, print_attachment, print_audit,
    print_graph, print_search_hits, print_trash_entry,
};
use super::RemoteClient;
use super::helpers::reject_remote_dir;
use crate::commands::CommandError;
use crate::commands::attachments::{
    self, AttachmentsArgs, AttachmentsCommand, AttachmentsListArgs,
};
use crate::commands::audit::{AuditArgs, AuditCommand};
use crate::commands::backlinks::BacklinksArgs;
use crate::commands::capture::CaptureArgs;
use crate::commands::folder::{FolderArgs, FolderCommand, FolderCreateArgs, FolderListArgs};
use crate::commands::graph::GraphArgs;
use crate::commands::search::SearchArgs;
use crate::commands::tags::{TagsArgs, TagsCommand};
use crate::commands::trash::{
    TrashArgs, TrashCommand, TrashEmptyArgs, TrashListArgs, TrashPurgeArgs, TrashRestoreArgs,
};
use mica_core::{AuditReport, VaultGraph};
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) fn folder_command(client: &RemoteClient, args: FolderArgs) -> Result<(), CommandError> {
    match args.command {
        FolderCommand::Create(args) => folder_create(client, args),
        FolderCommand::List(args) => folder_list(client, args),
        FolderCommand::Delete(args) => folder_delete(client, args),
        FolderCommand::Icon(args) => super::d::folder_icon(client, args),
    }
}

#[derive(Serialize)]
struct CreateFolderRequest<'a> {
    path: &'a str,
}

fn folder_create(client: &RemoteClient, args: FolderCreateArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "folder create")?;
    let request = CreateFolderRequest { path: &args.path };
    let report: FolderReport = client.post_json("/api/folders", &request)?;
    if args.json {
        emit(&report)
    } else {
        println!("created folder {}", report.path);
        Ok(())
    }
}

fn folder_list(client: &RemoteClient, args: FolderListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "folder list")?;
    let folders: Vec<String> = client.get_json("/api/folders")?;
    if args.json {
        emit(&folders)
    } else if folders.is_empty() {
        println!("no folders");
        Ok(())
    } else {
        for folder in &folders {
            println!("{folder}");
        }
        Ok(())
    }
}

pub(super) fn run_audit(client: &RemoteClient, args: AuditArgs) -> Result<(), CommandError> {
    if let Some(AuditCommand::Repair(repair)) = args.command {
        return super::d::audit_repair(client, repair);
    }
    reject_remote_dir(args.dir.as_ref(), "audit")?;
    let report: AuditReport = client.get_json("/api/audit")?;
    if args.json {
        emit(&report)
    } else {
        print_audit(&report);
        Ok(())
    }
}

pub(super) fn tags_command(client: &RemoteClient, args: TagsArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "tags")?;
    match args.command {
        None => tags_list(client, args.json, args.details),
        Some(TagsCommand::Rename {
            from,
            to,
            dir,
            dry_run,
            json,
        }) => {
            reject_remote_dir(dir.as_ref(), "tags rename")?;
            let body = serde_json::json!({"from": from, "to": to, "dry_run": dry_run});
            let response: Value = client.post_json("/api/tags/rename", &body)?;
            output_tag_op(&response, json)
        }
        Some(TagsCommand::Merge {
            target,
            from,
            dir,
            dry_run,
            json,
        }) => {
            reject_remote_dir(dir.as_ref(), "tags merge")?;
            let body = serde_json::json!({"sources": from, "target": target, "dry_run": dry_run});
            let response: Value = client.post_json("/api/tags/merge", &body)?;
            output_tag_op(&response, json)
        }
        Some(TagsCommand::Delete {
            tag,
            dir,
            dry_run,
            json,
        }) => {
            reject_remote_dir(dir.as_ref(), "tags delete")?;
            let path = format!("/api/tags/{}?dry_run={dry_run}", encode_path_value(&tag));
            let response: Value = client.delete_json(&path)?;
            output_tag_op(&response, json)
        }
    }
}

fn tags_list(client: &RemoteClient, json: bool, details: bool) -> Result<(), CommandError> {
    if details {
        let tags: Vec<mica_core::TagMetadata> = client.get_json("/api/tags/details")?;
        if json {
            return emit(&tags);
        }
        for entry in tags {
            let last = entry.last_used.as_deref().unwrap_or("-");
            println!(
                "{} ({}, family={}, last_used={})",
                entry.tag, entry.count, entry.family_total, last
            );
        }
        return Ok(());
    }
    let counts: BTreeMap<String, usize> = client.get_json("/api/tags")?;
    if json {
        return emit(&counts);
    }
    let mut entries: Vec<(&String, &usize)> = counts.iter().collect();
    entries.sort_by(|left, right| right.1.cmp(left.1).then_with(|| left.0.cmp(right.0)));
    for (tag, count) in entries {
        println!("{tag} ({count})");
    }
    Ok(())
}

pub(super) fn search_notes(client: &RemoteClient, args: SearchArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "search")?;
    let mode = if args.fuzzy { "fuzzy" } else { "fts" };
    let mut path = format!(
        "/api/search?q={}&mode={mode}&limit={}",
        encode_component(&args.query),
        args.limit,
    );
    for tag in &args.tag {
        path.push_str(&format!("&tag={}", encode_component(tag)));
    }
    let hits: Value = client.get_json(&path)?;
    if args.json {
        emit(&hits)
    } else {
        print_search_hits(&hits);
        Ok(())
    }
}

pub(super) fn show_backlinks(
    client: &RemoteClient,
    args: BacklinksArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "backlinks")?;
    let path = format!("/api/note/{}", encode_path_value(&args.note_id));
    let detail: Value = client.get_json(&path)?;
    let backlinks = detail
        .get("backlinks")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    if args.json {
        return emit(&backlinks);
    }
    if let Some(items) = backlinks.as_array() {
        for item in items {
            if let Some(source) = item.as_str() {
                println!("{source}");
            }
        }
    }
    Ok(())
}

pub(super) fn show_graph(client: &RemoteClient, args: GraphArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "graph")?;
    let mut params = Vec::new();
    params.push(format!(
        "scope={}",
        if args.global { "global" } else { "local" }
    ));
    if let Some(center) = &args.center {
        params.push(format!("center={}", encode_component(center)));
    }
    if let Some(depth) = args.depth {
        params.push(format!("depth={depth}"));
    }
    if let Some(limit) = args.limit {
        params.push(format!("limit={limit}"));
    }
    params.push(format!("include_unresolved={}", args.include_unresolved));
    let path = format!("/api/graph?{}", params.join("&"));
    let graph: VaultGraph = client.get_json(&path)?;
    if args.json {
        emit(&graph)
    } else {
        print_graph(&graph);
        Ok(())
    }
}

pub(super) fn trash_command(client: &RemoteClient, args: TrashArgs) -> Result<(), CommandError> {
    match args.command {
        TrashCommand::List(args) => trash_list(client, args),
        TrashCommand::Restore(args) => trash_restore(client, args),
        TrashCommand::Purge(args) => trash_purge(client, args),
        TrashCommand::Empty(args) => trash_empty(client, args),
    }
}

fn trash_list(client: &RemoteClient, args: TrashListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "trash list")?;
    let entries: Vec<TrashEntry> = client.get_json("/api/trash")?;
    if args.json {
        emit(&entries)
    } else if entries.is_empty() {
        println!("trash is empty");
        Ok(())
    } else {
        for entry in &entries {
            print_trash_entry(entry);
        }
        Ok(())
    }
}

fn trash_restore(client: &RemoteClient, args: TrashRestoreArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "trash restore")?;
    let path = format!("/api/trash/{}/restore", encode_path_value(&args.id));
    let report: TrashRestoreReport =
        client.request_json::<(), TrashRestoreReport>("POST", &path, None)?;
    if args.json {
        emit(&report)
    } else {
        println!("restored {}", report.restored_path);
        Ok(())
    }
}

fn trash_empty(client: &RemoteClient, args: TrashEmptyArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "trash empty")?;
    let report: TrashEmptyReport =
        client.request_json::<(), TrashEmptyReport>("POST", "/api/trash/empty", None)?;
    if args.json {
        emit(&report)
    } else {
        println!("emptied {} item(s)", report.removed_count);
        Ok(())
    }
}

pub(super) fn attachments_command(
    client: &RemoteClient,
    args: AttachmentsArgs,
) -> Result<(), CommandError> {
    match args.command {
        AttachmentsCommand::List(args) => attachments_list(client, args, false),
        AttachmentsCommand::Orphans(args) => attachments_list(client, args, true),
        AttachmentsCommand::Upload(args) => attachments_upload(client, args),
        AttachmentsCommand::Delete(args) => attachments_delete(client, args),
        AttachmentsCommand::CleanupOrphans(args) => attachments_cleanup(client, args),
    }
}

fn attachments_list(
    client: &RemoteClient,
    args: AttachmentsListArgs,
    orphans_only: bool,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "attachments")?;
    let path = if orphans_only {
        "/api/attachments?orphans=true"
    } else {
        "/api/attachments"
    };
    let items: Vec<AttachmentInfo> = client.get_json(path)?;
    if args.json {
        emit(&items)
    } else if items.is_empty() {
        if orphans_only {
            println!("no orphan attachments");
        } else {
            println!("no attachments");
        }
        Ok(())
    } else {
        for item in &items {
            print_attachment(item);
        }
        Ok(())
    }
}

pub(super) fn capture_note(client: &RemoteClient, args: CaptureArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "capture")?;
    let request = InboxCaptureRequest {
        text: args.text,
        title: args.title,
        tags: args.tag,
    };
    let item: InboxItem = client.post_json("/api/inbox", &request)?;
    if args.json {
        emit(&item)
    } else {
        println!("captured {}", item.path.as_str());
        Ok(())
    }
}

fn folder_delete(
    client: &RemoteClient,
    args: crate::commands::folder::FolderDeleteArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "folder delete")?;
    let path = format!("/api/folders/{}", encode_path_value(&args.path));
    let report: mica_core::TrashDeleteReport = client.delete_json(&path)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "deleted folder {} (trash id {})",
            report.entry.original_path, report.entry.id
        );
        Ok(())
    }
}

fn trash_purge(client: &RemoteClient, args: TrashPurgeArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "trash purge")?;
    let path = format!("/api/trash/{}", encode_path_value(&args.id));
    let entry: TrashEntry = client.delete_json(&path)?;
    if args.json {
        emit(&entry)
    } else {
        println!("purged {} ({})", entry.id, entry.original_path);
        Ok(())
    }
}

fn attachments_upload(
    client: &RemoteClient,
    args: crate::commands::attachments::AttachmentsUploadArgs,
) -> Result<(), CommandError> {
    let (files, dir) = attachments::resolve_upload_args(&args.files, args.dir);
    reject_remote_dir(dir.as_ref(), "attachments upload")?;
    let uploads = attachments::read_upload_files(&files)?;
    let text = client.post_multipart("/api/attachments", &uploads)?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|err| CommandError::unavailable(format!("cannot parse server response: {err}")))?;
    if args.json {
        emit(&value)
    } else if let Some(all) = value.get("files").and_then(|v| v.as_array()) {
        for report in all {
            println!(
                "uploaded {}",
                report
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
            );
        }
        Ok(())
    } else {
        println!(
            "uploaded {}",
            value
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
        );
        Ok(())
    }
}

fn attachments_delete(
    client: &RemoteClient,
    args: crate::commands::attachments::AttachmentsDeleteArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "attachments delete")?;
    let path = format!(
        "/api/attachments/{}?force={}",
        encode_path_value(&args.path),
        args.force
    );
    let report: mica_core::AttachmentDeleteReport = client.delete_json(&path)?;
    if args.json {
        emit(&report)
    } else {
        println!("deleted {}", report.path);
        Ok(())
    }
}

fn attachments_cleanup(
    client: &RemoteClient,
    args: crate::commands::attachments::AttachmentsCleanupArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "attachments cleanup-orphans")?;
    if !args.confirm {
        return Err(CommandError::usage(
            "cleanup-orphans requires --confirm (this permanently deletes all orphan attachments)",
        ));
    }
    let path = format!("/api/attachments/cleanup-orphans?confirm={}", args.confirm);
    let report: mica_core::AttachmentCleanupReport =
        client.request_json::<(), mica_core::AttachmentCleanupReport>("POST", &path, None)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "removed {} orphan attachment(s), freed {} bytes",
            report.removed_count, report.freed_bytes
        );
        Ok(())
    }
}
