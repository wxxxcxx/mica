//! Forward parsed CLI commands to a running `mica serve` instance.

use std::path::PathBuf;

use mica_core::TemplateLocale;
use serde::Serialize;
use serde_json::Value;

use super::RemoteClient;
use super::output::{emit, encode_path_value, print_move, print_rename, str_field};
use crate::Command;
use crate::commands::edit::{self, EditArgs};
use crate::commands::mv::MvArgs;
use crate::commands::new::NewArgs;
use crate::commands::rename::RenameArgs;
use crate::commands::{CommandError, parse_note_id, reindex};

#[path = "dispatch_d.rs"]
mod d;
#[path = "dispatch_extra.rs"]
mod extra;
#[path = "dispatch_helpers.rs"]
mod helpers;
#[path = "dispatch_templates.rs"]
mod templates;
#[path = "dispatch_tools.rs"]
mod tools;
use helpers::{index_command, local_note_shape, reject_remote_dir};
use templates::template_command;

/// Execute `command` against a remote server.
pub fn dispatch(client: &RemoteClient, command: Command) -> Result<(), CommandError> {
    match command {
        Command::New(args) => create_note(client, args),
        Command::List(args) => d::list_notes(client, args),
        Command::Show(args) => d::show_note(client, args),
        Command::Delete(args) => d::delete_note(client, args),
        Command::Favorite(args) => d::favorite_note(client, args),
        Command::Duplicate(args) => d::duplicate_note(client, args),
        Command::Activity(args) => d::activity_command(client, args),
        Command::Edit(args) => edit_note(client, args),
        Command::Rename(args) => rename_note(client, args),
        Command::Mv(args) => move_entry(client, args),
        Command::Folder(args) => extra::folder_command(client, args),
        Command::Audit(args) => extra::run_audit(client, args),
        Command::Tags(args) => extra::tags_command(client, args),
        Command::Search(args) => extra::search_notes(client, args),
        Command::Backlinks(args) => extra::show_backlinks(client, args),
        Command::Graph(args) => extra::show_graph(client, args),
        Command::Trash(args) => extra::trash_command(client, args),
        Command::Attachments(args) => extra::attachments_command(client, args),
        Command::Capture(args) => extra::capture_note(client, args),
        Command::Config(args) => tools::config_command(client, args),
        Command::Inbox(args) => tools::inbox_command(client, args),
        Command::Mentions(args) => tools::mentions_command(client, args),
        Command::History(args) => tools::history_command(client, args),
        Command::Tasks(args) => tools::tasks_command(client, args),
        Command::Template(args) => template_command(client, args),
        Command::Reindex(args) => reindex::run_with_client(client, args.json),
        Command::Index(args) => index_command(client, args),
        Command::Parse(_) => Err(CommandError::failure(
            "command is only available in local mode: parse reads a local filesystem path and has no remote API",
        )),
        Command::Serve(_) => Err(CommandError::failure(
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
    let (title, dir) = crate::commands::new::split_title_and_dir(args.title, args.dir);
    reject_remote_dir(dir.as_ref(), "new")?;
    let (tz_offset_minutes, locale) =
        crate::commands::new::resolve_tz_and_locale(args.tz.as_deref(), args.locale.as_deref())?;
    let request = CreateNoteRequest {
        title: title.as_deref().unwrap_or(""),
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
        locale,
        tz_offset_minutes,
    };
    let created: Value = client.post_json("/api/notes", &request)?;
    if args.json {
        emit(&local_note_shape(&created))
    } else {
        let path = created
            .get("path")
            .or_else(|| created.get("id"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        println!("created {path}");
        Ok(())
    }
}

fn edit_note(client: &RemoteClient, args: EditArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "edit")?;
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
    if args.title.is_some() && args.dry_run {
        return Err(CommandError::failure(
            "--dry-run is not supported with --title",
        ));
    }
    if let Some(title) = &args.title {
        let dir = args
            .dir
            .clone()
            .or_else(|| args.to.as_ref().map(PathBuf::from));
        reject_remote_dir(dir.as_ref(), "rename")?;
        let body = serde_json::json!({"path": args.from, "title": title});
        let response: Value = client.post_json("/api/rename-title", &body)?;
        return if args.json {
            emit(&helpers::local_note_shape(&response))
        } else {
            println!(
                "renamed title {} -> {}",
                str_field(&response, "id"),
                str_field(&response, "title")
            );
            Ok(())
        };
    }
    reject_remote_dir(args.dir.as_ref(), "rename")?;
    let to = args.to.as_deref().ok_or_else(|| {
        CommandError::failure(
            "destination note id is required (or use --title to rename only the title)",
        )
    })?;
    let body = serde_json::json!({"from": args.from, "to": to, "dry_run": args.dry_run});
    let response: Value = client.post_json("/api/rename", &body)?;
    if args.json {
        emit(&response)
    } else {
        print_rename(&response, args.dry_run);
        Ok(())
    }
}

fn move_entry(client: &RemoteClient, args: MvArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "mv")?;
    let body = serde_json::json!({"from": args.from, "to": args.to, "dry_run": args.dry_run});
    let response: Value = client.post_json("/api/move", &body)?;
    if args.json {
        emit(&response)
    } else {
        print_move(&response, args.dry_run);
        Ok(())
    }
}
