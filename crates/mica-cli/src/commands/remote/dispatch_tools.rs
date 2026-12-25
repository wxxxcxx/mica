//! Remote handlers for config, inbox, mentions, history and tasks commands.

use mica_core::{
    HistoryCommit, HistoryRestoreReport, HistoryRevisionContent, HistoryStatus, InboxDateGroup,
    InboxPromoteReport, InboxPromoteRequest, LinkMentionReport, ResolvedVaultConfig, TaskRecord,
    TaskToggleReport, UnlinkedMention,
};

use super::super::output::{emit, encode_component, encode_path_value};
use super::RemoteClient;
use super::helpers::reject_remote_dir;
use crate::commands::CommandError;
use crate::commands::config::{self, ConfigArgs, ConfigCommand};
use crate::commands::history::{
    HistoryArgs, HistoryCommand, HistoryInitArgs, HistoryListArgs, HistoryRestoreArgs,
    HistoryShowArgs, HistoryStatusArgs,
};
use crate::commands::inbox::{InboxArgs, InboxCommand, InboxListArgs, InboxPromoteArgs};
use crate::commands::mentions::{
    MentionsArgs, MentionsCommand, MentionsLinkArgs, MentionsListArgs,
};
use crate::commands::tasks::{TasksArgs, TasksCommand, TasksListArgs, TasksToggleArgs};

pub(super) fn config_command(client: &RemoteClient, args: ConfigArgs) -> Result<(), CommandError> {
    match args.command {
        ConfigCommand::Get(args) => {
            reject_remote_dir(args.dir.as_ref(), "config get")?;
            let resolved: ResolvedVaultConfig = client.get_json("/api/config")?;
            if args.json {
                emit(&resolved)
            } else {
                config::print_resolved(&resolved);
                Ok(())
            }
        }
        ConfigCommand::Set(args) => {
            let (tokens, dir) = config::split_trailing_dir(args.args);
            reject_remote_dir(dir.as_ref(), "config set")?;
            let patch = config::parse_patch(&tokens)?;
            let resolved: ResolvedVaultConfig =
                client.request_json("PUT", "/api/config", Some(&patch))?;
            if args.json {
                emit(&resolved)
            } else {
                config::print_resolved(&resolved);
                Ok(())
            }
        }
    }
}

pub(super) fn inbox_command(client: &RemoteClient, args: InboxArgs) -> Result<(), CommandError> {
    match args.command {
        InboxCommand::List(args) => inbox_list(client, args),
        InboxCommand::Promote(args) => inbox_promote(client, args),
        InboxCommand::Archive(args) => super::d::inbox_archive(client, args, true),
        InboxCommand::Unarchive(args) => super::d::inbox_archive(client, args, false),
    }
}

fn inbox_list(client: &RemoteClient, args: InboxListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "inbox list")?;
    let path = if args.archived {
        "/api/inbox?archived=true"
    } else {
        "/api/inbox"
    };
    let groups: Vec<InboxDateGroup> = client.get_json(path)?;
    if args.json {
        emit(&groups)
    } else {
        crate::commands::inbox::print_groups(&groups);
        Ok(())
    }
}

fn inbox_promote(client: &RemoteClient, args: InboxPromoteArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "inbox promote")?;
    let request = InboxPromoteRequest {
        folder: args.folder,
        title: args.title,
    };
    let path = format!("/api/inbox/{}/promote", encode_path_value(&args.id));
    let report: InboxPromoteReport = client.post_json(&path, &request)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "promoted {} -> {}",
            report.from.as_str(),
            report.to.as_str()
        );
        Ok(())
    }
}

pub(super) fn mentions_command(
    client: &RemoteClient,
    args: MentionsArgs,
) -> Result<(), CommandError> {
    match args.command {
        MentionsCommand::List(args) => mentions_list(client, args),
        MentionsCommand::Link(args) => mentions_link(client, args),
    }
}

fn mentions_list(client: &RemoteClient, args: MentionsListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "mentions list")?;
    let path = format!("/api/mentions/{}", encode_path_value(&args.note_id));
    let mentions: Vec<UnlinkedMention> = client.get_json(&path)?;
    if args.json {
        emit(&mentions)
    } else {
        crate::commands::mentions::print_mentions(&mentions);
        Ok(())
    }
}

fn mentions_link(client: &RemoteClient, args: MentionsLinkArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "mentions link")?;
    let span = crate::commands::mentions::parse_span(args.span.as_deref(), args.start, args.end)?;
    let path = format!("/api/mentions/link/{}", encode_path_value(&args.note_id));
    let body = serde_json::json!({"source_id": args.source, "span": span});
    let report: LinkMentionReport = client.post_json(&path, &body)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "linked {} -> {}: {}",
            report.source_id.as_str(),
            report.target_id.as_str(),
            report.replacement
        );
        Ok(())
    }
}

pub(super) fn history_command(
    client: &RemoteClient,
    args: HistoryArgs,
) -> Result<(), CommandError> {
    match args.command {
        HistoryCommand::Status(args) => history_status(client, args),
        HistoryCommand::Init(args) => history_init(client, args),
        HistoryCommand::List(args) => history_list(client, args),
        HistoryCommand::Show(args) => history_show(client, args),
        HistoryCommand::Restore(args) => history_restore(client, args),
    }
}

fn history_status(client: &RemoteClient, args: HistoryStatusArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "history status")?;
    let status: HistoryStatus = client.get_json("/api/history/status")?;
    if args.json {
        emit(&status)
    } else {
        crate::commands::history::print_status(&status);
        Ok(())
    }
}

fn history_init(client: &RemoteClient, args: HistoryInitArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "history init")?;
    let status: HistoryStatus =
        client.request_json::<(), HistoryStatus>("POST", "/api/history/init", None)?;
    if args.json {
        emit(&status)
    } else {
        crate::commands::history::print_status(&status);
        Ok(())
    }
}

fn history_list(client: &RemoteClient, args: HistoryListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "history list")?;
    let path = format!(
        "/api/history/note/{}?limit={}",
        encode_path_value(&args.note_id),
        args.limit
    );
    let commits: Vec<HistoryCommit> = client.get_json(&path)?;
    if args.json {
        emit(&commits)
    } else {
        crate::commands::history::print_commits(&commits);
        Ok(())
    }
}

fn history_show(client: &RemoteClient, args: HistoryShowArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "history show")?;
    let path = format!(
        "/api/history/rev/{}/{}",
        encode_component(&args.rev),
        encode_path_value(&args.note_id)
    );
    let revision: HistoryRevisionContent = client.get_json(&path)?;
    if args.json {
        emit(&revision)
    } else {
        print!("{}", revision.content);
        if !revision.content.ends_with('\n') {
            println!();
        }
        Ok(())
    }
}

fn history_restore(client: &RemoteClient, args: HistoryRestoreArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "history restore")?;
    if !args.confirm {
        return Err(CommandError::failure(
            "restore requires --confirm (this overwrites the current note content)",
        ));
    }
    let path = format!(
        "/api/history/restore/{}/{}",
        encode_component(&args.rev),
        encode_path_value(&args.note_id)
    );
    let body = serde_json::json!({"confirm": true});
    let report: HistoryRestoreReport = client.post_json(&path, &body)?;
    if args.json {
        emit(&report)
    } else {
        println!("restored {} to {}", report.path.as_str(), report.rev);
        Ok(())
    }
}

pub(super) fn tasks_command(client: &RemoteClient, args: TasksArgs) -> Result<(), CommandError> {
    match args.command {
        TasksCommand::List(args) => tasks_list(client, args),
        TasksCommand::Toggle(args) => tasks_toggle(client, args),
    }
}

fn tasks_list(client: &RemoteClient, args: TasksListArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "tasks list")?;
    let mut params = Vec::new();
    if let Some(checked) = args.checked {
        params.push(format!("checked={checked}"));
    }
    if let Some(tag) = &args.tag {
        params.push(format!("tag={}", encode_component(tag)));
    }
    if let Some(note) = &args.note {
        params.push(format!("note={}", encode_component(note)));
    }
    let path = if params.is_empty() {
        "/api/tasks".to_owned()
    } else {
        format!("/api/tasks?{}", params.join("&"))
    };
    let tasks: Vec<TaskRecord> = client.get_json(&path)?;
    if args.json {
        emit(&tasks)
    } else {
        crate::commands::tasks::print_tasks(&tasks);
        Ok(())
    }
}

fn tasks_toggle(client: &RemoteClient, args: TasksToggleArgs) -> Result<(), CommandError> {
    reject_remote_dir(args.dir.as_ref(), "tasks toggle")?;
    let body = serde_json::json!({
        "note_id": args.note_id,
        "index": args.index,
        "checked": args.checked,
    });
    let report: TaskToggleReport = client.post_json("/api/tasks/toggle", &body)?;
    if args.json {
        emit(&report)
    } else {
        println!(
            "{} task {}: {}",
            report.note_id.as_str(),
            report.index,
            if report.checked {
                "checked"
            } else {
                "unchecked"
            }
        );
        Ok(())
    }
}
