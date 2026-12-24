//! Forward parsed CLI commands to a running `mica serve` instance.

use std::collections::BTreeMap;

use mica_core::{
    AttachmentInfo, AuditReport, FolderReport, InboxCaptureRequest, InboxItem, TemplateDetail,
    TemplateInfo, TemplateLocale, TrashDeleteReport, TrashEmptyReport, TrashEntry,
    TrashRestoreReport, VaultGraph,
};
use serde::Serialize;
use serde_json::Value;

use super::RemoteClient;
use super::output::{
    emit, encode_component, encode_path_value, output_tag_op, print_attachment, print_audit,
    print_graph, print_move, print_rename, print_search_hits, print_trash_entry, str_field,
};
use crate::Command;
use crate::commands::attachments::{AttachmentsArgs, AttachmentsCommand, AttachmentsListArgs};
use crate::commands::audit::AuditArgs;
use crate::commands::backlinks::BacklinksArgs;
use crate::commands::capture::CaptureArgs;
use crate::commands::edit::{self, EditArgs};
use crate::commands::folder::{FolderArgs, FolderCommand, FolderCreateArgs, FolderListArgs};
use crate::commands::graph::GraphArgs;
use crate::commands::mv::MvArgs;
use crate::commands::new::NewArgs;
use crate::commands::rename::RenameArgs;
use crate::commands::search::SearchArgs;
use crate::commands::tags::{TagsArgs, TagsCommand};
use crate::commands::template::{
    TemplateArgs, TemplateCommand, TemplateDeleteArgs, TemplateListArgs, TemplateSaveArgs,
    TemplateShowArgs,
};
use crate::commands::trash::{
    TrashArgs, TrashCommand, TrashEmptyArgs, TrashListArgs, TrashRestoreArgs,
};
use crate::commands::{CommandError, parse_note_id, reindex};

/// Execute `command` against a remote server.
pub fn dispatch(client: &RemoteClient, command: Command) -> Result<(), CommandError> {
    match command {
        Command::New(args) => create_note(client, args),
        Command::Edit(args) => edit_note(client, args),
        Command::Rename(args) => rename_note(client, args),
        Command::Mv(args) => move_entry(client, args),
        Command::Folder(args) => folder_command(client, args),
        Command::Audit(args) => run_audit(client, args),
        Command::Tags(args) => tags_command(client, args),
        Command::Search(args) => search_notes(client, args),
        Command::Backlinks(args) => show_backlinks(client, args),
        Command::Graph(args) => show_graph(client, args),
        Command::Trash(args) => trash_command(client, args),
        Command::Attachments(args) => attachments_command(client, args),
        Command::Capture(args) => capture_note(client, args),
        Command::Template(args) => template_command(client, args),
        Command::Reindex(args) => reindex::run_with_client(client, args.json),
        Command::Parse(_) | Command::Index(_) | Command::Serve(_) => Err(CommandError::failure(
            "command is only available in local mode",
        )),
    }
}

#[derive(Serialize)]
struct CreateNoteRequest<'a> {
    title: &'a str,
    path: Option<&'a str>,
    folder: Option<&'a str>,
    tags: &'a [String],
    aliases: &'a [String],
    format: Option<&'a str>,
    body: Option<&'a str>,
    date: Option<&'a str>,
    cover: Option<&'a str>,
    icon: Option<&'a str>,
    template: Option<&'a str>,
    clipboard: Option<&'a str>,
    locale: Option<TemplateLocale>,
    tz_offset_minutes: Option<i32>,
}

fn create_note(client: &RemoteClient, args: NewArgs) -> Result<(), CommandError> {
    let (tz_offset_minutes, locale) =
        crate::commands::new::resolve_tz_and_locale(args.tz.as_deref(), args.locale.as_deref())?;
    let request = CreateNoteRequest {
        title: &args.title,
        path: args.path.as_deref(),
        folder: args.folder.as_deref(),
        tags: &args.tag,
        aliases: &args.alias,
        format: args.format.as_deref(),
        body: args.body.as_deref(),
        date: args.date.as_deref(),
        cover: args.cover.as_deref(),
        icon: args.icon.as_deref(),
        template: args.template.as_deref(),
        clipboard: args.clipboard.as_deref(),
        locale: Some(locale),
        tz_offset_minutes: Some(tz_offset_minutes),
    };
    let created: Value = client.post_json("/api/notes", &request)?;
    if args.json {
        emit(&created)
    } else {
        println!("created {}", str_field(&created, "path"));
        Ok(())
    }
}

fn edit_note(client: &RemoteClient, args: EditArgs) -> Result<(), CommandError> {
    let id = parse_note_id(&args.note_id)?;
    let patch = edit::build_patch(&args)?;
    if !edit::patch_is_active(&patch) && args.toggle_task.is_none() && args.append.is_none() {
        return Err(CommandError::failure(
            "no edits requested; pass at least one edit flag",
        ));
    }
    let mut body = serde_json::Map::new();
    if edit::patch_is_active(&patch) {
        let value = serde_json::to_value(&patch).map_err(|err| {
            CommandError::failure(format!("cannot serialize request body: {err}"))
        })?;
        body.insert("frontmatter".to_owned(), value);
    }
    if let Some(index) = args.toggle_task {
        body.insert(
            "toggle_task".to_owned(),
            serde_json::json!({"index": index, "checked": null}),
        );
    }
    if let Some(append) = &args.append {
        body.insert("append".to_owned(), Value::String(append.clone()));
    }
    if let Some(expected_hash) = &args.expected_hash {
        body.insert(
            "expected_hash".to_owned(),
            Value::String(expected_hash.clone()),
        );
    }
    let path = format!("/api/note/{}", encode_path_value(id.as_str()));
    let detail: Value = client.patch_json(&path, &Value::Object(body))?;
    if args.json {
        emit(&detail)
    } else {
        if let Some(warning) = detail.get("warning").and_then(Value::as_str) {
            eprintln!("mica: warning: {warning}");
        }
        println!("updated {}", id.as_str());
        Ok(())
    }
}

fn rename_note(client: &RemoteClient, args: RenameArgs) -> Result<(), CommandError> {
    let body = serde_json::json!({"from": args.from, "to": args.to, "dry_run": args.dry_run});
    let response: Value = client.post_json("/api/rename", &body)?;
    if args.json {
        emit(&response)
    } else {
        print_rename(&response, args.dry_run);
        Ok(())
    }
}

fn move_entry(client: &RemoteClient, args: MvArgs) -> Result<(), CommandError> {
    let body = serde_json::json!({"from": args.from, "to": args.to, "dry_run": args.dry_run});
    let response: Value = client.post_json("/api/move", &body)?;
    if args.json {
        emit(&response)
    } else {
        print_move(&response, args.dry_run);
        Ok(())
    }
}

fn folder_command(client: &RemoteClient, args: FolderArgs) -> Result<(), CommandError> {
    match args.command {
        FolderCommand::Create(args) => folder_create(client, args),
        FolderCommand::List(args) => folder_list(client, args),
    }
}

#[derive(Serialize)]
struct CreateFolderRequest<'a> {
    path: &'a str,
}

fn folder_create(client: &RemoteClient, args: FolderCreateArgs) -> Result<(), CommandError> {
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

fn run_audit(client: &RemoteClient, args: AuditArgs) -> Result<(), CommandError> {
    let report: AuditReport = client.get_json("/api/audit")?;
    if args.json {
        emit(&report)
    } else {
        print_audit(&report);
        Ok(())
    }
}

fn tags_command(client: &RemoteClient, args: TagsArgs) -> Result<(), CommandError> {
    match args.command {
        None => tags_list(client, args.json),
        Some(TagsCommand::Rename {
            from,
            to,
            dry_run,
            json,
            ..
        }) => {
            let body = serde_json::json!({"from": from, "to": to, "dry_run": dry_run});
            let response: Value = client.post_json("/api/tags/rename", &body)?;
            output_tag_op(&response, json)
        }
        Some(TagsCommand::Merge {
            target,
            from,
            dry_run,
            json,
            ..
        }) => {
            let body = serde_json::json!({"sources": from, "target": target, "dry_run": dry_run});
            let response: Value = client.post_json("/api/tags/merge", &body)?;
            output_tag_op(&response, json)
        }
        Some(TagsCommand::Delete {
            tag, dry_run, json, ..
        }) => {
            let path = format!("/api/tags/{}?dry_run={dry_run}", encode_path_value(&tag));
            let response: Value = client.delete_json(&path)?;
            output_tag_op(&response, json)
        }
    }
}

fn tags_list(client: &RemoteClient, json: bool) -> Result<(), CommandError> {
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

fn search_notes(client: &RemoteClient, args: SearchArgs) -> Result<(), CommandError> {
    let mode = if args.fuzzy { "fuzzy" } else { "fts" };
    let mut path = format!(
        "/api/search?q={}&mode={mode}&limit={}",
        encode_component(&args.query),
        args.limit,
    );
    if let Some(tag) = args.tag.first() {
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

fn show_backlinks(client: &RemoteClient, args: BacklinksArgs) -> Result<(), CommandError> {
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

fn show_graph(client: &RemoteClient, args: GraphArgs) -> Result<(), CommandError> {
    let mut params = Vec::new();
    if let Some(center) = &args.center {
        params.push(format!("center={}", encode_component(center)));
    }
    if let Some(depth) = args.depth {
        params.push(format!("depth={depth}"));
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

fn trash_command(client: &RemoteClient, args: TrashArgs) -> Result<(), CommandError> {
    match args.command {
        TrashCommand::List(args) => trash_list(client, args),
        TrashCommand::Restore(args) => trash_restore(client, args),
        TrashCommand::Empty(args) => trash_empty(client, args),
    }
}

fn trash_list(client: &RemoteClient, args: TrashListArgs) -> Result<(), CommandError> {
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
    let report: TrashEmptyReport =
        client.request_json::<(), TrashEmptyReport>("POST", "/api/trash/empty", None)?;
    if args.json {
        emit(&report)
    } else {
        println!("emptied {} item(s)", report.removed_count);
        Ok(())
    }
}

fn attachments_command(client: &RemoteClient, args: AttachmentsArgs) -> Result<(), CommandError> {
    match args.command {
        AttachmentsCommand::List(args) => attachments_list(client, args, false),
        AttachmentsCommand::Orphans(args) => attachments_list(client, args, true),
    }
}

fn attachments_list(
    client: &RemoteClient,
    args: AttachmentsListArgs,
    orphans_only: bool,
) -> Result<(), CommandError> {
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

fn capture_note(client: &RemoteClient, args: CaptureArgs) -> Result<(), CommandError> {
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

fn template_command(client: &RemoteClient, args: TemplateArgs) -> Result<(), CommandError> {
    match args.command {
        TemplateCommand::List(args) => template_list(client, args),
        TemplateCommand::Show(args) => template_show(client, args),
        TemplateCommand::Save(args) => template_save(client, args),
        TemplateCommand::Delete(args) => template_delete(client, args),
    }
}

fn template_list(client: &RemoteClient, args: TemplateListArgs) -> Result<(), CommandError> {
    let templates: Vec<TemplateInfo> = client.get_json("/api/templates")?;
    if args.json {
        emit(&templates)
    } else if templates.is_empty() {
        println!("no templates");
        Ok(())
    } else {
        for info in &templates {
            println!("{}", info.name);
        }
        Ok(())
    }
}

fn template_show(client: &RemoteClient, args: TemplateShowArgs) -> Result<(), CommandError> {
    let path = format!("/api/templates/{}", encode_path_value(&args.name));
    let detail: TemplateDetail = client.get_json(&path)?;
    if args.json {
        emit(&detail)
    } else {
        print!("{}", detail.content);
        if !detail.content.ends_with('\n') {
            println!();
        }
        Ok(())
    }
}

fn template_save(client: &RemoteClient, args: TemplateSaveArgs) -> Result<(), CommandError> {
    let body = serde_json::json!({"from_note": args.note_path, "name": args.name});
    let info: TemplateInfo = client.post_json("/api/templates", &body)?;
    if args.json {
        emit(&info)
    } else {
        println!("saved template {}", info.name);
        Ok(())
    }
}

fn template_delete(client: &RemoteClient, args: TemplateDeleteArgs) -> Result<(), CommandError> {
    let path = format!("/api/templates/{}", encode_path_value(&args.name));
    let report: TrashDeleteReport = client.delete_json(&path)?;
    if args.json {
        emit(&report)
    } else {
        println!("deleted template {}", args.name);
        Ok(())
    }
}
