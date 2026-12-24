//! `mica parse`: print parsed metadata for a single Markdown note.

use std::collections::BTreeSet;
use std::path::PathBuf;

use clap::Args;

use crate::commands::CommandError;

/// Arguments for `mica parse`.
#[derive(Debug, Args)]
pub struct ParseArgs {
    /// Path to the Markdown file to parse.
    pub file: PathBuf,
}

/// Entry point for `mica parse`.
pub fn run(args: ParseArgs) -> Result<(), CommandError> {
    let path = args.file;
    let display = path.display().to_string();
    match std::fs::read_to_string(&path) {
        Ok(src) => {
            print_meta(&display, &src);
            Ok(())
        }
        Err(e) => Err(CommandError::failure(format!("{display}: {e}"))),
    }
}

fn note_id_for_path(path: &str) -> Option<mica_core::NoteId> {
    mica_core::NoteId::new(path.to_string()).ok().or_else(|| {
        path.rsplit('/')
            .next()
            .and_then(|name| mica_core::NoteId::new(name.to_string()).ok())
    })
}

#[allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints note metadata and errors to the terminal.
fn print_meta(path: &str, src: &str) {
    let Some(id) = note_id_for_path(path) else {
        eprintln!("mica: invalid note path: {path}");
        return;
    };
    let meta = mica_core::parse_note(id, src, None);
    let links: BTreeSet<String> = meta
        .links
        .iter()
        .map(|link| link.raw_target.clone())
        .collect();
    let mut dates = BTreeSet::new();
    if let Some(created) = &meta.timestamps.created {
        dates.insert(created.clone());
    }
    if let Some(updated) = &meta.timestamps.updated {
        dates.insert(updated.clone());
    }
    println!("title: {}", meta.title);
    println!("tags: {:?}", meta.all_tags());
    println!("dates: {:?}", dates);
    println!("links: {:?}", links);
}
