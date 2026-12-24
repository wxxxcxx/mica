//! mica: command-line manager and local web panel for a Mica Markdown knowledge base.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::path::PathBuf;
use std::process::ExitCode;

use clap::Parser;

mod cli;
mod commands;
mod serve;

use cli::{Cli, Command};

#[allow(clippy::print_stdout, clippy::print_stderr)] // CLI dispatch prints command output and errors.
#[tokio::main]
async fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Init(args) => commands::finish(commands::init::run(args)),
        Command::Index(args) => commands::finish(commands::index::run(args)),
        Command::Audit(args) => commands::finish(commands::audit::run(args)),
        Command::Parse(args) => commands::finish(commands::parse::run(args)),
        Command::Tags(args) => commands::finish(commands::tags::run(args)),
        Command::Search(args) => commands::finish(commands::search::run(args)),
        Command::Backlinks(args) => commands::finish(commands::backlinks::run(args)),
        Command::Graph(args) => commands::finish(commands::graph::run(args)),
        Command::Serve(args) => {
            let root = args.root.or(args.dir).unwrap_or_else(|| PathBuf::from("."));
            serve::run(args.port, root).await
        }
    }
}
