//! mica: command-line manager and local web panel for a Mica Markdown knowledge base.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]
#![allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints command output and errors to the terminal.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};

mod commands;
mod serve;

use commands::{audit, backlinks, graph, index, init, parse, search, tags};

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
    /// Write `.mica.toml` interactively or from flags.
    Init(init::InitArgs),
    /// Build or incrementally sync the SQLite index.
    Index(index::IndexArgs),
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
    /// Serve the local web panel.
    Serve(ServeArgs),
}

/// Arguments for `mica serve` (legacy parsing preserved until M3-T4).
#[derive(Debug, clap::Args)]
struct ServeArgs {
    /// Port to bind on 127.0.0.1.
    #[arg(long, short, default_value_t = 7717)]
    port: u16,
    /// Vault root directory.
    #[arg(long, short)]
    root: Option<PathBuf>,
    /// Vault root directory as a positional argument.
    dir: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Init(args) => commands::finish(init::run(args)),
        Command::Index(args) => commands::finish(index::run(args)),
        Command::Audit(args) => commands::finish(audit::run(args)),
        Command::Parse(args) => commands::finish(parse::run(args)),
        Command::Tags(args) => commands::finish(tags::run(args)),
        Command::Search(args) => commands::finish(search::run(args)),
        Command::Backlinks(args) => commands::finish(backlinks::run(args)),
        Command::Graph(args) => commands::finish(graph::run(args)),
        Command::Serve(args) => {
            let root = args.root.or(args.dir).unwrap_or_else(|| PathBuf::from("."));
            serve::run(args.port, root).await
        }
    }
}
