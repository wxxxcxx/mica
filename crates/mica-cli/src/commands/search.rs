//! `mica search`: full-text or fuzzy search over indexed notes.

use std::path::PathBuf;

use clap::Args;
use mica_core::{
    FuzzyMatch, NoteFilter, SearchOptions, VaultIndex, fuzzy_find_with_options, is_tag_query,
    search_by_tag, search_notes_with_options,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, load_config_and_store, print_json, to_json,
};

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
    let (config, store) = load_config_and_store(&dir)?;
    let (index, _) = fail_core(VaultIndex::build(&store, config.search.tokenizer))?;
    let options = SearchOptions {
        aliases: config.search.aliases,
        tags: config.search.tags,
        attachments: config.search.attachments,
    };
    (|| -> Result<(), CommandError> {
        if is_tag_query(&args.query) {
            let hits = fail_core(search_by_tag(&index, &args.query, &filter, args.limit))?;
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
        } else if args.fuzzy {
            let matches = run_fuzzy(&index, &args.query, &filter.tags_all, args.limit, options)?;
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
            let hits = fail_core(search_notes_with_options(
                &index,
                Some(&store),
                &args.query,
                &filter,
                args.limit,
                options,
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
    })()
}

fn run_fuzzy(
    index: &VaultIndex,
    query: &str,
    tags: &[String],
    limit: usize,
    options: SearchOptions,
) -> Result<Vec<FuzzyMatch>, CommandError> {
    if tags.is_empty() {
        return fail_core(fuzzy_find_with_options(index, query, limit, options));
    }
    let matches = fail_core(fuzzy_find_with_options(index, query, usize::MAX, options))?;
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

fn print_human(rows: &[Row<'_>]) {
    for row in rows {
        println!("{}\t{}", row.id, row.title);
        if let Some(snippet) = row.snippet {
            println!("  {snippet}");
        }
    }
}
