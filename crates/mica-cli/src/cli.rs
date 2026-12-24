//! Clap command-line definitions for `mica`.

use clap::{Parser, Subcommand};

use crate::commands::{audit, backlinks, graph, index, init, parse, search, tags};

/// Mica: command-line manager and local web panel for a Markdown knowledge base.
#[derive(Debug, Parser)]
#[command(name = "mica", version, about)]
pub struct Cli {
    /// Subcommand to execute.
    #[command(subcommand)]
    pub command: Command,
}

/// Every supported `mica` subcommand.
#[derive(Debug, Subcommand)]
pub enum Command {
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
pub struct ServeArgs {
    /// Port to bind on 127.0.0.1.
    #[arg(long, short, default_value_t = 7717)]
    pub port: u16,
    /// Vault root directory.
    #[arg(long, short)]
    pub root: Option<std::path::PathBuf>,
    /// Vault root directory as a positional argument.
    pub dir: Option<std::path::PathBuf>,
}
