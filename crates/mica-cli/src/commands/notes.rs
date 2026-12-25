//! `mica list`, `mica favorite` and `mica duplicate`.

use std::path::PathBuf;

use clap::Args;
use mica_core::{NoteFilter, NoteSort, duplicate_note, list_notes, set_favorite};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config_for_write, parse_note_id,
    print_json, to_json,
};

/// Arguments for `mica list`.
#[derive(Debug, Args)]
pub struct ListArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Only list favorite notes.
    #[arg(long)]
    pub favorite: bool,
    /// Require this tag (repeatable, all must match).
    #[arg(long = "tag")]
    pub tags: Vec<String>,
    /// Sort order: path, title, updated or created.
    #[arg(long, default_value = "path")]
    pub sort: String,
    /// Maximum number of notes to print.
    #[arg(long)]
    pub limit: Option<usize>,
    /// Emit note summaries as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica favorite`.
#[derive(Debug, Args)]
pub struct FavoriteArgs {
    /// Note id to favorite or unfavorite.
    pub note_id: String,
    /// Remove the favorite flag instead of setting it.
    #[arg(long)]
    pub off: bool,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the updated note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica duplicate`.
#[derive(Debug, Args)]
pub struct DuplicateArgs {
    /// Note id to duplicate.
    pub note_id: String,
    /// Title suffix locale: en or zh (defaults to system locale).
    #[arg(long)]
    pub locale: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the created note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

pub fn run_list(args: ListArgs) -> Result<(), CommandError> {
    let sort = match args.sort.trim().to_ascii_lowercase().as_str() {
        "path" => NoteSort::PathAsc,
        "title" => NoteSort::TitleAsc,
        "updated" => NoteSort::UpdatedDesc,
        "created" => NoteSort::CreatedDesc,
        other => {
            return Err(CommandError::failure(format!(
                "invalid --sort value: {other} (expected path, title, updated or created)"
            )));
        }
    };
    let filter = NoteFilter {
        tags_all: args.tags.clone(),
        favorite: args.favorite.then_some(true),
        sort,
        limit: args.limit,
        ..NoteFilter::default()
    };
    let dir = dir_or_current(args.dir);
    let (config, store) = crate::commands::load_config_and_store(&dir)?;
    let (index, _) = fail_core(mica_core::VaultIndex::build(
        &store,
        config.search.tokenizer,
    ))?;
    let notes = fail_core(list_notes(&index, &filter))?;
    if args.json {
        print_json(&to_json(&notes)?);
    } else if notes.is_empty() {
        println!("no notes");
    } else {
        for note in &notes {
            let mark = if note.favorite { "*" } else { " " };
            println!("{mark} {}  {}", note.id.as_str(), note.title);
        }
    }
    Ok(())
}

pub fn run_favorite(args: FavoriteArgs) -> Result<(), CommandError> {
    let id = parse_note_id(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let summary = fail_core(set_favorite(&store, &mut index, &config, &id, !args.off))?;
    if args.json {
        print_json(&to_json(&summary)?);
    } else if args.off {
        println!("unfavorited {}", summary.id.as_str());
    } else {
        println!("favorited {}", summary.id.as_str());
    }
    Ok(())
}

pub fn run_duplicate(args: DuplicateArgs) -> Result<(), CommandError> {
    let id = parse_note_id(&args.note_id)?;
    let locale = match args.locale.as_deref() {
        Some(raw) => Some(crate::commands::new::parse_locale(raw)?),
        None => None,
    };
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let summary = fail_core(duplicate_note(&store, &mut index, &config, &id, locale))?;
    if args.json {
        print_json(&to_json(&summary)?);
    } else {
        println!("duplicated {} -> {}", id.as_str(), summary.id.as_str());
    }
    Ok(())
}
