//! `mica search`: full-text or fuzzy search over indexed notes.

use std::path::PathBuf;

use clap::Args;
use mica_core::{FuzzyMatch, NoteFilter, VaultIndex, fuzzy_find, search_notes};

use crate::commands::{CommandError, dir_or_current, fail_core, to_json, with_synced_vault};

/// Arguments for `mica search`.
#[derive(Debug, Args)]
pub struct SearchArgs {
    /// Query text.
    pub query: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Require this tag (repeatable, all must match).
    #[arg(long)]
    pub tag: Vec<String>,
    /// Use fuzzy matching instead of full-text search.
    #[arg(long)]
    pub fuzzy: bool,
    /// Maximum number of results.
    #[arg(long, default_value_t = 20)]
    pub limit: usize,
    /// Emit results as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica search`.
pub fn run(args: SearchArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let filter = NoteFilter {
        tags_all: args.tag.clone(),
        ..NoteFilter::default()
    };
    with_synced_vault(&dir, |store, index| {
        if args.fuzzy {
            let matches = run_fuzzy(index, &args.query, &filter.tags_all, args.limit)?;
            if args.json {
                print_json(&to_json(&matches)?);
            } else {
                let rows: Vec<Row<'_>> = matches
                    .iter()
                    .map(|hit| Row {
                        id: hit.note.id.as_str(),
                        title: &hit.note.title,
                        snippet: None,
                    })
                    .collect();
                print_human(&rows);
            }
        } else {
            let hits = fail_core(search_notes(
                index,
                Some(store),
                &args.query,
                &filter,
                args.limit,
            ))?;
            if args.json {
                print_json(&to_json(&hits)?);
            } else {
                let rows: Vec<Row<'_>> = hits
                    .iter()
                    .map(|hit| Row {
                        id: hit.note.id.as_str(),
                        title: &hit.note.title,
                        snippet: hit.snippet.as_deref(),
                    })
                    .collect();
                print_human(&rows);
            }
        }
        Ok(())
    })
}

fn run_fuzzy(
    index: &VaultIndex,
    query: &str,
    tags: &[String],
    limit: usize,
) -> Result<Vec<FuzzyMatch>, CommandError> {
    let matches = fail_core(fuzzy_find(index, query, usize::MAX))?;
    Ok(matches
        .into_iter()
        .filter(|hit| tags.iter().all(|tag| hit.note.tags.contains(tag)))
        .take(limit)
        .collect())
}

struct Row<'a> {
    id: &'a str,
    title: &'a str,
    snippet: Option<&'a str>,
}

#[allow(clippy::print_stdout)] // CLI prints the serialized JSON search results on stdout.
fn print_json(rendered: &str) {
    println!("{rendered}");
}

#[allow(clippy::print_stdout)] // CLI prints one search result per line on stdout.
fn print_human(rows: &[Row<'_>]) {
    for row in rows {
        println!("{}\t{}", row.id, row.title);
        if let Some(snippet) = row.snippet {
            println!("  {snippet}");
        }
    }
}
