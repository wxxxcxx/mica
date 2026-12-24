//! `mica backlinks`: list notes that link to a given note.

use std::path::PathBuf;

use clap::Args;
use mica_core::{Backlink, NoteId, backlinks};

use crate::commands::{CommandError, dir_or_current, fail_core, to_json, with_synced_vault};

/// Arguments for `mica backlinks`.
#[derive(Debug, Args)]
pub struct BacklinksArgs {
    /// Note identifier (relative path within the vault).
    pub note_id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit backlinks as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica backlinks`.
pub fn run(args: BacklinksArgs) -> Result<(), CommandError> {
    let id = fail_core(NoteId::new(args.note_id))?;
    let dir = dir_or_current(args.dir);
    let links = with_synced_vault(&dir, |_, index| fail_core(backlinks(index, &id)))?;
    if args.json {
        print_json(&to_json(&links)?);
    } else {
        print_human(&links);
    }
    Ok(())
}

#[allow(clippy::print_stdout)] // CLI prints the serialized JSON backlink list on stdout.
fn print_json(rendered: &str) {
    println!("{rendered}");
}

#[allow(clippy::print_stdout)] // CLI prints one backlink per line on stdout.
fn print_human(links: &[Backlink]) {
    for link in links {
        println!("{}\t{}", link.source_id.as_str(), link.source_title);
    }
}
