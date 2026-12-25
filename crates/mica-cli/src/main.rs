//! mica: command-line manager and local web panel for a Mica Markdown knowledge base.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]
#![allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints command output and errors to the terminal.

use std::process::ExitCode;

use clap::{Parser, Subcommand};

mod commands;
mod server;

use commands::remote::RemoteClient;
use commands::{
    CommandError, activity, attachments, audit, backlinks, capture, config, edit, folder, graph,
    history, inbox, index, mentions, mv, new, notes, parse, reindex, rename, search, tags, tasks,
    template, trash,
};

/// Mica: command-line manager and local web panel for a Markdown knowledge base.
#[derive(Debug, Parser)]
#[command(name = "mica", version, about)]
struct Cli {
    /// Remote Mica server URL (overrides MICA_SERVER; requires MICA_API_TOKEN).
    #[arg(long, global = true)]
    server: Option<String>,
    /// Subcommand to execute.
    #[command(subcommand)]
    command: Command,
}

/// Every supported `mica` subcommand.
#[derive(Debug, Subcommand)]
enum Command {
    /// Create a new Markdown note (alias: create).
    #[command(visible_alias = "create")]
    New(new::NewArgs),
    /// List notes with optional favorite/tag filters.
    List(notes::ListArgs),
    /// Show a note's raw content or full detail JSON.
    Show(notes::ShowArgs),
    /// Move a note into the vault trash.
    Delete(notes::DeleteArgs),
    /// Mark or unmark a note as favorite.
    Favorite(notes::FavoriteArgs),
    /// Duplicate a note in the same folder.
    Duplicate(notes::DuplicateArgs),
    /// List recent vault activity.
    Activity(activity::ActivityArgs),
    /// Edit frontmatter, tasks or body of a note.
    Edit(edit::EditArgs),
    /// Safely rename or move a note and rewrite links.
    Rename(rename::RenameArgs),
    /// Move a note or folder and rewrite links.
    Mv(mv::MvArgs),
    /// Create vault folders or list every folder.
    Folder(folder::FolderArgs),
    /// Build or incrementally sync the in-memory index.
    Index(index::IndexArgs),
    /// Trigger an atomic full reindex on a running `mica serve` instance.
    Reindex(reindex::ReindexArgs),
    /// Sync the index and report vault health findings.
    Audit(audit::AuditArgs),
    /// Print parsed metadata for a single Markdown note.
    Parse(parse::ParseArgs),
    /// List tags with usage counts.
    Tags(tags::TagsArgs),
    /// Full-text or fuzzy search over indexed notes.
    Search(search::SearchArgs),
    /// Show notes linking to a given note.
    Backlinks(backlinks::BacklinksArgs),
    /// Export the vault graph or a local neighborhood.
    Graph(graph::GraphArgs),
    /// List, restore or empty soft-deleted vault entries.
    Trash(trash::TrashArgs),
    /// List managed attachments or orphaned ones.
    Attachments(attachments::AttachmentsArgs),
    /// Quickly capture a note into the inbox folder.
    Capture(capture::CaptureArgs),
    /// List, show or save note templates.
    Template(template::TemplateArgs),
    /// Read or patch vault configuration.
    Config(config::ConfigArgs),
    /// List or promote inbox captures.
    Inbox(inbox::InboxArgs),
    /// List or link unlinked mentions.
    Mentions(mentions::MentionsArgs),
    /// Inspect, initialize or restore version history.
    History(history::HistoryArgs),
    /// List tasks or toggle task checkboxes.
    Tasks(tasks::TasksArgs),
    /// Serve the local web panel.
    Serve(server::ServeArgs),
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let env_server = std::env::var("MICA_SERVER")
        .ok()
        .filter(|value| !value.trim().is_empty());
    commands::finish(run(cli.command, cli.server, env_server).await)
}

async fn run(
    command: Command,
    cli_server: Option<String>,
    env_server: Option<String>,
) -> Result<(), CommandError> {
    let remote_url = cli_server.clone().or_else(|| env_server.clone());
    match command {
        Command::Serve(args) => match remote_url {
            Some(_) => Err(CommandError::failure(
                "command is only available in local mode",
            )),
            None => server::run(args).await,
        },
        Command::Reindex(args) => {
            let url = args.server.clone().or(remote_url);
            match url {
                Some(url) => {
                    if let Some(dir) = &args.dir {
                        return Err(CommandError::failure(format!(
                            "reindex: local directory argument `{}` is not supported in remote mode; \
                             omit DIR when using --server/MICA_SERVER",
                            dir.display()
                        )));
                    }
                    let token = commands::remote::env_api_token().ok_or_else(|| {
                        CommandError::failure(
                            "MICA_API_TOKEN environment variable is required in remote mode",
                        )
                    })?;
                    let client = RemoteClient::new(&url, Some(token))?;
                    reindex::run_with_client(&client, args.json)
                }
                None => reindex::run_local(args),
            }
        }
        other => match remote_url {
            Some(url) => run_remote(&url, other),
            None => run_local(other).await,
        },
    }
}

fn run_remote(url: &str, command: Command) -> Result<(), CommandError> {
    let token = commands::remote::env_api_token().ok_or_else(|| {
        CommandError::failure("MICA_API_TOKEN environment variable is required in remote mode")
    })?;
    let client = RemoteClient::new(url, Some(token))?;
    commands::remote::dispatch(&client, command)
}

async fn run_local(command: Command) -> Result<(), CommandError> {
    match command {
        Command::New(args) => new::run(args),
        Command::List(args) => notes::run_list(args),
        Command::Show(args) => notes::run_show(args),
        Command::Delete(args) => notes::run_delete(args),
        Command::Favorite(args) => notes::run_favorite(args),
        Command::Duplicate(args) => notes::run_duplicate(args),
        Command::Activity(args) => activity::run(args),
        Command::Edit(args) => edit::run(args),
        Command::Rename(args) => rename::run(args),
        Command::Mv(args) => mv::run(args),
        Command::Folder(args) => folder::run(args),
        Command::Index(args) => index::run(args),
        Command::Reindex(args) => reindex::run_local(args),
        Command::Audit(args) => audit::run(args),
        Command::Parse(args) => parse::run(args),
        Command::Tags(args) => tags::run(args),
        Command::Search(args) => search::run(args),
        Command::Backlinks(args) => backlinks::run(args),
        Command::Graph(args) => graph::run(args),
        Command::Trash(args) => trash::run(args),
        Command::Attachments(args) => attachments::run(args),
        Command::Capture(args) => capture::run(args),
        Command::Template(args) => template::run(args),
        Command::Config(args) => config::run(args),
        Command::Inbox(args) => inbox::run(args),
        Command::Mentions(args) => mentions::run(args),
        Command::History(args) => history::run(args),
        Command::Tasks(args) => tasks::run(args),
        Command::Serve(args) => server::run(args).await,
    }
}
