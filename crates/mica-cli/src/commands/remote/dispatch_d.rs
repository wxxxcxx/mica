//! Remote handlers for favorite, duplicate, list, activity, folder icons, inbox archive and audit repair.

use mica_core::{ActivityEvent, FolderIconEntry, MoveReport, RepairReport, TrashDeleteReport};
use serde_json::Value;

use super::super::RemoteClient;
use super::super::output::{emit, encode_component, encode_path_value};
use super::helpers::{local_note_shape, reject_remote_dir};
use crate::commands::CommandError;
use crate::commands::activity::ActivityArgs;
use crate::commands::audit::AuditRepairArgs;
use crate::commands::folder::FolderIconArgs;
use crate::commands::inbox::InboxArchiveArgs;
use crate::commands::notes::{
    DeleteArgs, DuplicateArgs, FavoriteArgs, ListArgs, ShowArgs, normalize_cli_tags,
};

pub(super) fn list_notes(client: &RemoteClient, args: ListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "list")?;
    let mut params = vec![format!("sort={}", encode_component(&args.sort))];
    if args.favorite {
        params.push("favorite=true".to_owned());
    }
    for tag in normalize_cli_tags(&args.tags) {
        params.push(format!("tag={}", encode_component(&tag)));
    }
    if let Some(prefix) = args
        .path_prefix
        .as_deref()
        .map(str::trim)
        .filter(|prefix| !prefix.is_empty())
    {
        params.push(format!("path_prefix={}", encode_component(prefix)));
    }
    if let Some(limit) = args.limit {
        params.push(format!("limit={limit}"));
    }
    if let Some(offset) = args.offset {
        params.push(format!("offset={offset}"));
    }
    let path = format!("/api/notes?{}", params.join("&"));
    let notes: Vec<Value> = client.get_json(&path)?;
    let shaped: Vec<Value> = notes.iter().map(local_note_shape).collect();
    if args.json {
        emit(&shaped)
    } else if shaped.is_empty() {
        println!("no notes");
        Ok(())
    } else {
        for note in &shaped {
            let mark = if note
                .get("favorite")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                "*"
            } else {
                " "
            };
            println!(
                "{mark} {}  {}",
                note.get("id").and_then(Value::as_str).unwrap_or_default(),
                note.get("title")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
            );
        }
        Ok(())
    }
}

pub(super) fn show_note(client: &RemoteClient, args: ShowArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "show")?;
    let id = crate::commands::parse_note_id(&args.note_id)?;
    let path = format!("/api/note/{}", encode_path_value(id.as_str()));
    let detail: Value = client.get_json(&path)?;
    if args.json {
        return emit(&detail);
    }
    if let Some(content) = detail.get("content").and_then(Value::as_str) {
        print!("{content}");
        if !content.ends_with('\n') {
            println!();
        }
    }
    Ok(())
}

pub(super) fn delete_note(client: &RemoteClient, args: DeleteArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "delete")?;
    let id = crate::commands::parse_note_id(&args.note_id)?;
    let path = format!("/api/note/{}", encode_path_value(id.as_str()));
    let report: TrashDeleteReport = client.delete_json(&path)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "deleted {} (trash id {})",
            report.entry.original_path, report.entry.id
        );
        Ok(())
    }
}

pub(super) fn favorite_note(client: &RemoteClient, args: FavoriteArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "favorite")?;
    let id = crate::commands::parse_note_id(&args.note_id)?;
    let path = format!("/api/notes/{}/favorite", encode_path_value(id.as_str()));
    let response: Value = client.post_json(&path, &serde_json::json!({"favorite": !args.off}))?;
    let shaped = local_note_shape(&response);
    if args.json {
        emit(&shaped)
    } else if args.off {
        println!(
            "unfavorited {}",
            shaped.get("id").and_then(Value::as_str).unwrap_or_default()
        );
        Ok(())
    } else {
        println!(
            "favorited {}",
            shaped.get("id").and_then(Value::as_str).unwrap_or_default()
        );
        Ok(())
    }
}

pub(super) fn duplicate_note(
    client: &RemoteClient,
    args: DuplicateArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "duplicate")?;
    let id = crate::commands::parse_note_id(&args.note_id)?;
    if let Some(raw) = args.locale.as_deref() {
        crate::commands::new::parse_locale(raw)?;
    }
    let path = format!("/api/notes/{}/duplicate", encode_path_value(id.as_str()));
    let body = serde_json::json!({"locale": args.locale});
    let response: Value = client.post_json(&path, &body)?;
    let shaped = local_note_shape(&response);
    if args.json {
        emit(&shaped)
    } else {
        println!(
            "duplicated {} -> {}",
            id.as_str(),
            shaped.get("id").and_then(Value::as_str).unwrap_or_default()
        );
        Ok(())
    }
}

pub(super) fn activity_command(
    client: &RemoteClient,
    args: ActivityArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "activity")?;
    let path = format!("/api/activity?limit={}", args.limit);
    let events: Vec<ActivityEvent> = client.get_json(&path)?;
    if args.json {
        emit(&events)
    } else if events.is_empty() {
        println!("no activity");
        Ok(())
    } else {
        crate::commands::activity::print_events(&events);
        Ok(())
    }
}

pub(super) fn folder_icon(client: &RemoteClient, args: FolderIconArgs) -> Result<(), CommandError> {
    let (icon, dir) = if args.clear {
        (None, args.rest.first().map(std::path::PathBuf::from))
    } else {
        let Some(icon) = args.rest.first().cloned() else {
            return Err(CommandError::failure(
                "folder icon requires an emoji or --clear",
            ));
        };
        (Some(icon), args.rest.get(1).map(std::path::PathBuf::from))
    };
    reject_remote_dir(dir.as_ref(), "folder icon")?;
    let body = serde_json::json!({"path": args.path, "icon": icon});
    let entry: FolderIconEntry = client.request_json("PUT", "/api/folders/icon", Some(&body))?;
    if args.json {
        emit(&entry)
    } else if let Some(value) = &entry.icon {
        println!("set icon for {} to {}", entry.path, value);
        Ok(())
    } else {
        println!("cleared icon for {}", entry.path);
        Ok(())
    }
}

pub(super) fn inbox_archive(
    client: &RemoteClient,
    args: InboxArchiveArgs,
    archive: bool,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "inbox archive")?;
    let trimmed = args.note.trim().trim_matches('/');
    let stem = trimmed
        .strip_prefix("inbox/archive/")
        .or_else(|| trimmed.strip_prefix("inbox/"))
        .unwrap_or(trimmed)
        .trim_end_matches(".md");
    let action = if archive { "archive" } else { "unarchive" };
    let path = format!("/api/inbox/{}/{}", encode_component(stem), action);
    let report: MoveReport = client.request_json::<(), MoveReport>("POST", &path, None)?;
    if args.json {
        emit(&report)
    } else if archive {
        println!(
            "archived {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
        Ok(())
    } else {
        println!(
            "unarchived {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
        Ok(())
    }
}

pub(super) fn audit_repair(
    client: &RemoteClient,
    args: AuditRepairArgs,
) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "audit repair")?;
    let body = serde_json::json!({
        "issue_id": args.issue_id,
        "action": args.action,
        "expected_hash": args.expected_hash,
    });
    let report: RepairReport = client.post_json("/api/audit/repair", &body)?;
    if args.json {
        emit(&report)
    } else {
        println!("repaired {} ({})", report.issue_id, report.action);
        Ok(())
    }
}
