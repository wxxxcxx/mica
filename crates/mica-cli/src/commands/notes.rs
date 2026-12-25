//! `mica list`, `mica favorite` and `mica duplicate`.

use std::path::PathBuf;

use clap::Args;
use mica_core::{
    NoteFilter, NoteSort, duplicate_note, get_note_detail, list_notes, set_favorite, trash_note,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_for_write,
    open_vault_with_config_for_write, parse_note_id, print_json, to_json, with_synced_vault,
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
    /// Only list notes whose path starts with this prefix.
    #[arg(long, alias = "path_prefix")]
    pub path_prefix: Option<String>,
    /// Maximum number of notes to print.
    #[arg(long)]
    pub limit: Option<usize>,
    /// Skip this many matching notes before printing.
    #[arg(long)]
    pub offset: Option<usize>,
    /// Emit note summaries as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica show`.
#[derive(Debug, Args)]
pub struct ShowArgs {
    /// Note id (vault-relative path ending in `.md`).
    pub note_id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the full API note detail JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica delete`.
#[derive(Debug, Args)]
pub struct DeleteArgs {
    /// Note id (vault-relative path ending in `.md`) to move into the trash.
    pub note_id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the trash delete report as JSON.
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

pub(crate) fn normalize_cli_tags(tags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in tags {
        for part in raw.split(',') {
            let tag = part.trim().trim_start_matches('#');
            if !tag.is_empty() && !out.iter().any(|item| item == tag) {
                out.push(tag.to_owned());
            }
        }
    }
    out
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
        tags_all: normalize_cli_tags(&args.tags),
        favorite: args.favorite.then_some(true),
        path_prefix: args
            .path_prefix
            .as_deref()
            .map(str::trim)
            .filter(|prefix| !prefix.is_empty())
            .map(str::to_owned),
        sort,
        limit: args.limit,
        offset: args.offset,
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

/// Show one note's raw content locally, or the full API detail shape with `--json`.
pub fn run_show(args: ShowArgs) -> Result<(), CommandError> {
    let id = parse_note_id(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let detail = with_synced_vault(&dir, |store, index| {
        let detail = fail_core(get_note_detail(index, store, &id))?;
        detail.ok_or_else(|| CommandError::failure(format!("note not found: {}", id.as_str())))
    })?;
    if args.json {
        let dto = crate::server::detail_dto(detail);
        print_json(&to_json(&dto)?);
    } else {
        print!("{}", detail.content);
        if !detail.content.ends_with('\n') {
            println!();
        }
    }
    Ok(())
}

/// Move one note into the vault trash locally.
pub fn run_delete(args: DeleteArgs) -> Result<(), CommandError> {
    let id = parse_note_id(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(trash_note(&store, &mut index, &id))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "deleted {} (trash id {})",
            report.entry.original_path, report.entry.id
        );
    }
    Ok(())
}
