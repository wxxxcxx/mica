//! mica: command-line manager and local web panel for a Mica Markdown knowledge base.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]
#![allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints command output and errors to the terminal.

use std::process::ExitCode;

use clap::{Parser, Subcommand};

mod commands;
mod server;

use commands::{
    attachments, audit, backlinks, capture, edit, folder, graph, index, mv, new, parse, reindex,
    rename, search, tags, trash,
};

/// Mica: command-line manager and local web panel for a Markdown knowledge base.
#[derive(Debug, Parser)]
#[command(name = "mica", version, about)]
struct Cli {
    /// Subcommand to execute.
    #[command(subcommand)]
    command: Command,
}

/// Every supported `mica` subcommand.
#[derive(Debug, Subcommand)]
enum Command {
    /// Create a new Markdown note.
    New(new::NewArgs),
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
    /// Serve the local web panel.
    Serve(server::ServeArgs),
}

#[tokio::main]
async fn main() -> ExitCode {
    match Cli::parse().command {
        Command::New(args) => commands::finish(new::run(args)),
        Command::Edit(args) => commands::finish(edit::run(args)),
        Command::Rename(args) => commands::finish(rename::run(args)),
        Command::Mv(args) => commands::finish(mv::run(args)),
        Command::Folder(args) => commands::finish(folder::run(args)),
        Command::Index(args) => commands::finish(index::run(args)),
        Command::Reindex(args) => commands::finish(reindex::run(args)),
        Command::Audit(args) => commands::finish(audit::run(args)),
        Command::Parse(args) => commands::finish(parse::run(args)),
        Command::Tags(args) => commands::finish(tags::run(args)),
        Command::Search(args) => commands::finish(search::run(args)),
        Command::Backlinks(args) => commands::finish(backlinks::run(args)),
        Command::Graph(args) => commands::finish(graph::run(args)),
        Command::Trash(args) => commands::finish(trash::run(args)),
        Command::Attachments(args) => commands::finish(attachments::run(args)),
        Command::Capture(args) => commands::finish(capture::run(args)),
        Command::Serve(args) => commands::finish(server::run(args).await),
    }
}
