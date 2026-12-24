//! `mica tags`: list tags with usage counts from the derived index.

use std::path::PathBuf;

use clap::Args;
use mica_core::{TagCount, list_tags};

use crate::commands::{CommandError, dir_or_current, fail_core, to_json, with_synced_vault};

/// Arguments for `mica tags`.
#[derive(Debug, Args)]
pub struct TagsArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit tag counts as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica tags`.
pub fn run(args: TagsArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let tags = with_synced_vault(&dir, |_, index| fail_core(list_tags(index)))?;
    if args.json {
        print_json(&to_json(&tags)?);
    } else {
        print_human(&tags);
    }
    Ok(())
}

#[allow(clippy::print_stdout)] // CLI prints the serialized JSON tag list on stdout.
fn print_json(rendered: &str) {
    println!("{rendered}");
}

#[allow(clippy::print_stdout)] // CLI prints one tag per line on stdout.
fn print_human(tags: &[TagCount]) {
    for entry in tags {
        println!("{} ({})", entry.tag, entry.count);
    }
}
