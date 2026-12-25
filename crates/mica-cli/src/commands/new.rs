//! `mica new`: create a new Markdown note from flags.

use std::path::{Path, PathBuf};

use clap::Args;
use mica_core::{
    CreateNoteOptions, FrontmatterFormat, TemplateLocale, create_note_with_cursor_outcome,
    local_tz_offset_minutes, parse_tz_offset, system_locale,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config, parse_note_id, print_json,
    to_json,
};

/// Arguments for `mica new`.
#[derive(Debug, Args)]
pub struct NewArgs {
    /// Title of the new note (optional when a template provides title_format).
    pub title: Option<String>,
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
    /// Template name to render the new note from.
    #[arg(long)]
    pub template: Option<String>,
    /// Clipboard text available to `{{clipboard}}` in templates.
    #[arg(long)]
    pub clipboard: Option<String>,
    /// Timezone offset for template dates, e.g. +08:00 (defaults to local timezone).
    #[arg(long)]
    pub tz: Option<String>,
    /// Template locale: en or zh (defaults to system locale).
    #[arg(long)]
    pub locale: Option<String>,
    /// Emit the created note summary as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica new`.
pub fn run(args: NewArgs) -> Result<(), CommandError> {
    let (title, dir) = split_title_and_dir(args.title, args.dir);
    let dir = dir_or_current(dir);
    let format = match &args.format {
        Some(raw) => Some(parse_format(raw)?),
        None => None,
    };
    let path = match &args.path {
        Some(raw) => Some(parse_note_id(raw)?),
        None => None,
    };
    let (config, store, mut index) = open_vault_with_config(&dir)?;
    let (tz_offset_minutes, locale) =
        resolve_tz_and_locale(args.tz.as_deref(), args.locale.as_deref())?;
    let options = CreateNoteOptions {
        title: title.unwrap_or_default(),
        path,
        folder: args.folder,
        tags: args.tag,
        aliases: args.alias,
        format,
        body: args.body,
        date: args.date,
        cover: args.cover,
        icon: args.icon,
        template: args.template,
        clipboard: args.clipboard,
        locale: Some(locale),
        tz_offset_minutes: Some(tz_offset_minutes),
    };
    let outcome = fail_core(create_note_with_cursor_outcome(
        &store, &mut index, &config, &options,
    ))?;
    let (summary, cursor_offset) = outcome.value;
    if args.json {
        let mut value = serde_json::to_value(&summary)
            .map_err(|err| CommandError::failure(format!("cannot serialize output: {err}")))?;
        if let Some(offset) = cursor_offset
            && let Some(object) = value.as_object_mut()
        {
            object.insert("cursor_offset".to_owned(), serde_json::json!(offset));
        }
        if let Some(warning) = &outcome.index_warning
            && let Some(object) = value.as_object_mut()
        {
            object.insert(
                "index_warning".to_owned(),
                serde_json::Value::String(warning.clone()),
            );
        }
        print_json(&to_json(&value)?);
    } else {
        if let Some(warning) = &outcome.index_warning {
            eprintln!("mica: warning: {warning}");
        }
        println!("created {}", summary.id.as_str());
    }
    Ok(())
}

pub(crate) fn split_title_and_dir(
    title: Option<String>,
    dir: Option<PathBuf>,
) -> (Option<String>, Option<PathBuf>) {
    match (title, dir) {
        (Some(value), None) if Path::new(&value).is_dir() => (None, Some(PathBuf::from(value))),
        (title, dir) => (title, dir),
    }
}

pub(crate) fn resolve_tz_and_locale(
    tz: Option<&str>,
    locale: Option<&str>,
) -> Result<(i32, TemplateLocale), CommandError> {
    let offset = match tz {
        Some(raw) => parse_tz_offset(raw).ok_or_else(|| {
            CommandError::failure(format!(
                "invalid --tz value: {raw} (expected e.g. +08:00, -05:30, UTC or minutes within +/-840)"
            ))
        })?,
        None => local_tz_offset_minutes(),
    };
    let locale = match locale {
        Some(raw) => parse_locale(raw)?,
        None => system_locale(),
    };
    Ok((offset, locale))
}

pub(crate) fn parse_locale(raw: &str) -> Result<TemplateLocale, CommandError> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("zh") {
        Ok(TemplateLocale::Zh)
    } else if lower.starts_with("en") {
        Ok(TemplateLocale::En)
    } else {
        Err(CommandError::failure(format!(
            "invalid --locale value: {raw} (expected en or zh)"
        )))
    }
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
