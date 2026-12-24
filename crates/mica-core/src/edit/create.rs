//! New note rendering.

use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::frontmatter::{json_string_array, render_fresh_block, trimmed_nonempty};
use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::model::{FrontmatterFormat, NoteId, validate_cover, validate_icon};
use crate::store::system_time_to_iso8601;
use crate::templates::TemplateLocale;

/// Options for rendering a new note.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateNoteOptions {
    pub title: String,
    pub path: Option<NoteId>,
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub format: Option<FrontmatterFormat>,
    pub body: Option<String>,
    pub date: Option<String>,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub template: Option<String>,
    #[serde(default)]
    pub clipboard: Option<String>,
    #[serde(default)]
    pub locale: Option<TemplateLocale>,
    #[serde(default)]
    pub tz_offset_minutes: Option<i32>,
}

/// Convert a title into a filename slug.
pub fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in title.chars() {
        if ch.is_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(ch.to_ascii_lowercase());
        } else {
            pending_dash = true;
        }
    }
    if out.is_empty() {
        "untitled".to_string()
    } else {
        out
    }
}

/// Render a new note id and content from options and vault config.
pub fn render_new_note(
    options: &CreateNoteOptions,
    config: &VaultConfig,
) -> Result<(NoteId, String), MicaError> {
    let fallback = system_time_to_iso8601(SystemTime::now());
    render_new_note_with_created(options, config, &fallback)
}

/// Render a new note using `fallback_created` when no explicit date is given.
pub(crate) fn render_new_note_with_created(
    options: &CreateNoteOptions,
    config: &VaultConfig,
    fallback_created: &str,
) -> Result<(NoteId, String), MicaError> {
    let title = options.title.trim();
    if title.is_empty() {
        return Err(MicaError::InvalidOperation(
            "note title must not be empty".to_string(),
        ));
    }
    let id = note_id_from_options(options, title, config)?;
    let format = options.format.unwrap_or(config.frontmatter_format);
    if format == FrontmatterFormat::None {
        let has_frontmatter_fields = !options.tags.is_empty()
            || !options.aliases.is_empty()
            || trimmed_nonempty(&options.cover).is_some()
            || trimmed_nonempty(&options.icon).is_some()
            || options
                .date
                .as_deref()
                .is_some_and(|date| !date.trim().is_empty());
        if has_frontmatter_fields {
            return Err(MicaError::InvalidOperation(
                "tags, aliases, cover, icon and date require a frontmatter format (not `none`)"
                    .to_owned(),
            ));
        }
    }
    let mut content = String::new();
    if format != FrontmatterFormat::None {
        let mut map = Map::new();
        map.insert("title".to_string(), Value::String(title.to_string()));
        if !options.tags.is_empty() {
            map.insert("tags".to_string(), json_string_array(&options.tags));
        }
        if !options.aliases.is_empty() {
            map.insert("aliases".to_string(), json_string_array(&options.aliases));
        }
        let created = options
            .date
            .as_deref()
            .map(str::trim)
            .filter(|date| !date.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| fallback_created.to_owned());
        map.insert("created".to_string(), Value::String(created.clone()));
        map.insert("updated".to_string(), Value::String(created));
        if let Some(text) = trimmed_nonempty(&options.cover) {
            let validated = validate_cover(text)?;
            if !validated.is_empty() {
                map.insert("cover".to_string(), Value::String(validated));
            }
        }
        if let Some(text) = trimmed_nonempty(&options.icon) {
            let validated = validate_icon(text)?;
            if !validated.is_empty() {
                map.insert("icon".to_string(), Value::String(validated));
            }
        }
        let block = render_fresh_block(format, &map)?;
        content.push_str(&block);
        content.push_str("\n\n");
    }
    content.push_str("# ");
    content.push_str(title);
    content.push('\n');
    if let Some(body) = &options.body
        && !body.is_empty()
    {
        content.push('\n');
        content.push_str(body);
        if !content.ends_with('\n') {
            content.push('\n');
        }
    }
    Ok((id, content))
}

pub(crate) fn note_id_from_options(
    options: &CreateNoteOptions,
    title: &str,
    config: &VaultConfig,
) -> Result<NoteId, MicaError> {
    if let Some(path) = &options.path {
        return Ok(path.clone());
    }
    let date = options.date.as_deref().unwrap_or("");
    let rendered = render_template(&config.naming.template, title, date);
    let mut name = if rendered.trim().is_empty() {
        slugify(title)
    } else {
        rendered
    };
    if !name.to_ascii_lowercase().ends_with(".md") {
        name.push_str(".md");
    }
    if let Some(folder) = options
        .folder
        .as_deref()
        .map(str::trim)
        .filter(|folder| !folder.is_empty())
    {
        name = format!("{folder}/{name}");
    }
    NoteId::new(name)
}

fn render_template(template: &str, title: &str, date: &str) -> String {
    let slug = slugify(title);
    let mut out = String::new();
    let mut rest = template;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 2..];
        let Some(close) = after_open.find("}}") else {
            out.push_str(&rest[open..]);
            return out;
        };
        match &after_open[..close] {
            "slug" => out.push_str(&slug),
            "title" => out.push_str(title),
            "date" => out.push_str(date),
            other => {
                out.push_str("{{");
                out.push_str(other);
                out.push_str("}}");
            }
        }
        rest = &after_open[close + 2..];
    }
    out.push_str(rest);
    out
}
