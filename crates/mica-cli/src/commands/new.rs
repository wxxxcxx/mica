//! `mica new`: create a new Markdown note from flags.

use std::path::PathBuf;

use clap::Args;
use mica_core::{CreateNoteOptions, FrontmatterFormat, create_note};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config, parse_note_id, print_json,
    to_json,
};

/// Arguments for `mica new`.
#[derive(Debug, Args)]
pub struct NewArgs {
    /// Title of the new note.
    pub title: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Explicit note id, overriding `--folder` and the naming template.
    #[arg(long)]
    pub path: Option<String>,
    /// Relative folder prefix for the generated note id.
    #[arg(long)]
    pub folder: Option<String>,
    /// Tag to add to the note (repeatable).
    #[arg(long)]
    pub tag: Vec<String>,
    /// Alias to add to the note (repeatable).
    #[arg(long)]
    pub alias: Vec<String>,
    /// Frontmatter format: yaml, toml, json or none.
    #[arg(long)]
    pub format: Option<String>,
    /// Initial Markdown body below the title heading.
    #[arg(long)]
    pub body: Option<String>,
    /// ISO date (YYYY-MM-DD) used for the `created` field and `{{date}}`.
    #[arg(long)]
    pub date: Option<String>,
    /// Cover attachment path or URL.
    #[arg(long)]
    pub cover: Option<String>,
    /// Icon emoji or attachment path.
    #[arg(long)]
    pub icon: Option<String>,
    /// Emit the created note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica new`.
pub fn run(args: NewArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let format = match &args.format {
        Some(raw) => Some(parse_format(raw)?),
        None => None,
    };
    let path = match &args.path {
        Some(raw) => Some(parse_note_id(raw)?),
        None => None,
    };
    let (config, store, mut index) = open_vault_with_config(&dir)?;
    let options = CreateNoteOptions {
        title: args.title,
        path,
        folder: args.folder,
        tags: args.tag,
        aliases: args.alias,
        format,
        body: args.body,
        date: args.date,
        cover: args.cover,
        icon: args.icon,
    };
    let summary = fail_core(create_note(&store, &mut index, &config, &options))?;
    if args.json {
        let rendered = to_json(&summary)?;
        print_json(&rendered);
    } else {
        println!("created {}", summary.id.as_str());
    }
    Ok(())
}

pub(crate) fn parse_format(raw: &str) -> Result<FrontmatterFormat, CommandError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "yaml" => Ok(FrontmatterFormat::Yaml),
        "toml" => Ok(FrontmatterFormat::Toml),
        "json" => Ok(FrontmatterFormat::Json),
        "none" => Ok(FrontmatterFormat::None),
        _ => Err(CommandError::failure(format!(
            "invalid --format value: {raw} (expected yaml, toml, json or none)"
        ))),
    }
}
