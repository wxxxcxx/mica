//! Note templates: discovery, variable rendering and saving notes as templates.

mod files;
pub mod vars;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::config::VaultConfig;
use crate::edit::{
    CreateNoteOptions, json_string_array, note_id_from_options, render_fresh_block,
    trimmed_nonempty,
};
use crate::error::MicaError;
use crate::index::{FileDiagnostic, VaultIndex};
use crate::model::{NoteId, validate_cover, validate_icon};
use crate::parse::{extract_frontmatter, frontmatter_raw_map};
use crate::store::VaultStore;
use crate::trash::{TrashDeleteReport, trash_note};

pub use vars::{
    TemplateDateTime, TemplateLocale, VarValues, add_offset, expand_variables, format_date,
    iso_week, local_tz_offset_minutes, parse_date_baseline, parse_tz_offset, system_locale,
    validate_tz_offset_minutes, weekday_name,
};

/// Summary metadata of one template file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TemplateInfo {
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_format: Option<String>,
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Full template details including raw file content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TemplateDetail {
    #[serde(flatten)]
    pub info: TemplateInfo,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<FileDiagnostic>,
}

/// Inputs supplied when rendering a template into a new note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplateContext {
    pub title: Option<String>,
    pub folder: String,
    pub clipboard: Option<String>,
    pub now: TemplateDateTime,
    pub locale: TemplateLocale,
}

/// Result of rendering a template into a note ready to be written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenderedNote {
    pub id: NoteId,
    pub title: String,
    pub content: String,
    /// Cursor offset in UTF-16 code units, matching Web/JavaScript string indexes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_offset: Option<usize>,
}

fn templates_dir(config: &VaultConfig) -> Result<String, MicaError> {
    files::templates_dir(config)
}

fn template_info_from_content(name: &str, path: &str, content: &str) -> TemplateInfo {
    let extraction = extract_frontmatter(content);
    let frontmatter = extraction.frontmatter;
    let title_format = frontmatter
        .extra
        .get("title_format")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    TemplateInfo {
        name: name.to_owned(),
        path: path.to_owned(),
        title_format,
        tags: frontmatter.tags,
        icon: frontmatter.icon,
    }
}

/// List all templates under the configured templates directory, sorted by name.
pub fn list_templates(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<Vec<TemplateInfo>, MicaError> {
    Ok(list_templates_with_diagnostics(store, config)?.0)
}

/// List readable templates plus diagnostics for unreadable/malformed template files.
pub fn list_templates_with_diagnostics(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<(Vec<TemplateInfo>, Vec<FileDiagnostic>), MicaError> {
    let scan = files::scan_templates(store, config)?;
    let mut templates = Vec::with_capacity(scan.entries.len());
    let mut diagnostics = scan.diagnostics;
    let Some(base) = scan.base_canonical.as_deref() else {
        diagnostics.sort_by(|left, right| left.path.cmp(&right.path));
        return Ok((templates, diagnostics));
    };
    for entry in scan.entries {
        match files::read_entry(base, &entry, &entry.name) {
            Ok(content) => {
                let extraction = extract_frontmatter(&content);
                if !extraction.diagnostics.is_empty() {
                    let message = extraction
                        .diagnostics
                        .iter()
                        .map(|diagnostic| diagnostic.message.as_str())
                        .collect::<Vec<_>>()
                        .join("; ");
                    diagnostics.push(FileDiagnostic {
                        path: entry.rel_path,
                        message: format!("malformed template frontmatter: {message}"),
                    });
                    continue;
                }
                templates.push(template_info_from_content(
                    &entry.name,
                    &entry.rel_path,
                    &content,
                ));
            }
            Err(err) => diagnostics.push(FileDiagnostic {
                path: entry.rel_path,
                message: err.to_string(),
            }),
        }
    }
    templates.sort_by(|left, right| left.name.cmp(&right.name));
    diagnostics.sort_by(|left, right| left.path.cmp(&right.path));
    Ok((templates, diagnostics))
}

/// Load one template by its vault-relative name (without `.md`).
pub fn get_template(
    store: &VaultStore,
    config: &VaultConfig,
    name: &str,
) -> Result<TemplateDetail, MicaError> {
    let (entry, content) = files::load_template(store, config, name)?;
    let extraction = extract_frontmatter(&content);
    let diagnostics = extraction
        .diagnostics
        .iter()
        .map(|diagnostic| FileDiagnostic {
            path: entry.rel_path.clone(),
            message: format!("malformed template frontmatter: {}", diagnostic.message),
        })
        .collect();
    let info = template_info_from_content(&entry.name, &entry.rel_path, &content);
    Ok(TemplateDetail {
        info,
        content,
        diagnostics,
    })
}

/// Move one template into the vault trash so it can be restored later.
pub fn delete_template(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    name: &str,
) -> Result<TrashDeleteReport, MicaError> {
    let (entry, _) = files::load_template(store, config, name)?;
    let id = NoteId::new(entry.rel_path)?;
    trash_note(store, index, &id)
}

fn merge_unique(base: &[String], extra: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in base.iter().chain(extra.iter()) {
        if !out.contains(item) {
            out.push(item.clone());
        }
    }
    out
}

fn iso_from_datetime(dt: TemplateDateTime) -> String {
    let utc = dt.to_utc();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        utc.year, utc.month, utc.day, utc.hour, utc.minute, utc.second
    )
}

/// Render a template into a note id, merged frontmatter/body and cursor offset.
pub fn render_template(
    store: &VaultStore,
    config: &VaultConfig,
    template_name: &str,
    ctx: &TemplateContext,
    extra_options: &CreateNoteOptions,
) -> Result<RenderedNote, MicaError> {
    let fallback_created = iso_from_datetime(ctx.now);
    render_template_with_created(
        store,
        config,
        template_name,
        ctx,
        extra_options,
        &fallback_created,
    )
}

/// Render a template with an explicit UTC fallback for `created` when no date is given.
pub(crate) fn render_template_with_created(
    store: &VaultStore,
    config: &VaultConfig,
    template_name: &str,
    ctx: &TemplateContext,
    extra_options: &CreateNoteOptions,
    fallback_created: &str,
) -> Result<RenderedNote, MicaError> {
    let detail = get_template(store, config, template_name)?;
    let original_extraction = extract_frontmatter(&detail.content);
    if !original_extraction.diagnostics.is_empty() {
        let message = original_extraction
            .diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(MicaError::MalformedFrontmatter {
            id: NoteId::new(detail.info.path.clone())?,
            message,
        });
    }
    let title_format = detail.info.title_format.clone();
    let pre_folder = if let Some(path) = &extra_options.path {
        path.parent_dir().to_owned()
    } else {
        normalize_folder_display(extra_options.folder.as_deref())
    };

    let title = match ctx
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(title) => title.to_owned(),
        None => match title_format {
            Some(format) => {
                let vars = VarValues {
                    now: ctx.now,
                    locale: ctx.locale,
                    title: None,
                    filename: None,
                    folder: Some(pre_folder),
                    clipboard: ctx.clipboard.clone(),
                };
                let (rendered, _) = expand_variables(&format, &vars);
                rendered.trim().to_owned()
            }
            None => String::new(),
        },
    };
    if title.is_empty() {
        return Err(MicaError::InvalidOperation(
            "note title must not be empty".to_string(),
        ));
    }

    let id = note_id_from_options(extra_options, &title, config)?;
    let filename = id.stem().to_owned();
    let folder = id.parent_dir().to_owned();
    let vars = VarValues {
        now: ctx.now,
        locale: ctx.locale,
        title: Some(title.clone()),
        filename: Some(filename),
        folder: Some(folder),
        clipboard: ctx.clipboard.clone(),
    };
    let (expanded_content, cursor_whole) = expand_variables(&detail.content, &vars);
    let extraction = extract_frontmatter(&expanded_content);
    if !extraction.diagnostics.is_empty() {
        let message = extraction
            .diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(MicaError::MalformedFrontmatter {
            id: NoteId::new(detail.info.path.clone())?,
            message,
        });
    }
    let expanded_frontmatter = extraction.frontmatter;
    let tags = merge_unique(&expanded_frontmatter.tags, &extra_options.tags);
    let aliases = merge_unique(&expanded_frontmatter.aliases, &extra_options.aliases);
    let cover = match trimmed_nonempty(&extra_options.cover)
        .map(str::to_owned)
        .or_else(|| expanded_frontmatter.cover.clone())
    {
        Some(value) => {
            let validated = validate_cover(&value)?;
            (!validated.is_empty()).then_some(validated)
        }
        None => None,
    };
    let icon = match trimmed_nonempty(&extra_options.icon)
        .map(str::to_owned)
        .or_else(|| expanded_frontmatter.icon.clone())
    {
        Some(value) => {
            let validated = validate_icon(&value)?;
            (!validated.is_empty()).then_some(validated)
        }
        None => None,
    };
    let mut extra = expanded_frontmatter.extra.clone();
    extra.remove("title_format");
    if let Some((_, raw_map)) = frontmatter_raw_map(&expanded_content) {
        for key in ["date", "modified", "created_at", "updated_at"] {
            if let Some(value) = raw_map.get(key) {
                extra.insert(key.to_owned(), value.clone());
            }
        }
    }
    let created = extra_options
        .date
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| fallback_created.to_owned());
    let updated = created.clone();

    let format = extra_options.format.unwrap_or(config.frontmatter_format);
    if format == crate::model::FrontmatterFormat::None {
        let has_metadata = !tags.is_empty()
            || !aliases.is_empty()
            || cover.is_some()
            || icon.is_some()
            || !extra.is_empty()
            || extra_options
                .date
                .as_deref()
                .is_some_and(|date| !date.trim().is_empty());
        if has_metadata {
            return Err(MicaError::InvalidOperation(
                "template frontmatter fields require a frontmatter format (not `none`)".to_owned(),
            ));
        }
    }
    let prefix = if format == crate::model::FrontmatterFormat::None {
        String::new()
    } else {
        let mut map = Map::new();
        map.insert("title".to_string(), Value::String(title.clone()));
        if !tags.is_empty() {
            map.insert("tags".to_string(), json_string_array(&tags));
        }
        if !aliases.is_empty() {
            map.insert("aliases".to_string(), json_string_array(&aliases));
        }
        map.insert("created".to_string(), Value::String(created));
        map.insert("updated".to_string(), Value::String(updated));
        if let Some(cover) = cover {
            map.insert("cover".to_string(), Value::String(cover));
        }
        if let Some(icon) = icon {
            map.insert("icon".to_string(), Value::String(icon));
        }
        for (key, value) in extra {
            map.insert(key, value);
        }
        let block = render_fresh_block(format, &map)?;
        format!("{block}\n\n")
    };

    let (body_raw, trim_bytes) = if expanded_frontmatter.span.is_some() {
        let trimmed = extraction.body.trim_start_matches(['\r', '\n']);
        (trimmed, extraction.body.len() - trimmed.len())
    } else {
        (extraction.body, 0)
    };
    let body_start_units = expanded_content[..extraction.body_offset + trim_bytes]
        .encode_utf16()
        .count();
    let body_cursor = cursor_whole
        .filter(|offset| *offset >= body_start_units)
        .map(|offset| offset - body_start_units);
    let cursor_offset = body_cursor.map(|offset| prefix.encode_utf16().count() + offset);
    let mut content = prefix;
    content.push_str(body_raw);
    if let Some(body) = extra_options
        .body
        .as_deref()
        .filter(|body| !body.is_empty())
    {
        if !content.is_empty() && !content.ends_with('\n') {
            content.push('\n');
        }
        content.push_str(body);
        if !content.ends_with('\n') {
            content.push('\n');
        }
    }
    Ok(RenderedNote {
        id,
        title,
        content,
        cursor_offset,
    })
}

fn normalize_folder_display(raw: Option<&str>) -> String {
    raw.map(|folder| {
        folder
            .trim()
            .replace('\\', "/")
            .split('/')
            .filter(|segment| !segment.is_empty() && *segment != ".")
            .collect::<Vec<_>>()
            .join("/")
    })
    .unwrap_or_default()
}

/// Save an existing note as a template, dropping `created` and `updated`.
pub fn save_note_as_template(
    store: &VaultStore,
    config: &VaultConfig,
    from_note: &NoteId,
    template_name: &str,
) -> Result<TemplateInfo, MicaError> {
    let normalized = files::validate_template_name(template_name)?;
    let content = store.read_existing_note(from_note)?;
    let extraction = extract_frontmatter(&content);
    if let Some(diagnostic) = extraction.diagnostics.first() {
        return Err(MicaError::MalformedFrontmatter {
            id: from_note.clone(),
            message: diagnostic.message.clone(),
        });
    }
    let fm = &extraction.frontmatter;
    let stored = if fm.span.is_some() && fm.format != crate::model::FrontmatterFormat::None {
        let mut map = Map::new();
        if let Some(title) = &fm.title {
            map.insert("title".to_string(), Value::String(title.clone()));
        }
        if !fm.tags.is_empty() {
            map.insert("tags".to_string(), json_string_array(&fm.tags));
        }
        if !fm.aliases.is_empty() {
            map.insert("aliases".to_string(), json_string_array(&fm.aliases));
        }
        if let Some(cover) = &fm.cover {
            map.insert("cover".to_string(), Value::String(cover.clone()));
        }
        if let Some(icon) = &fm.icon {
            map.insert("icon".to_string(), Value::String(icon.clone()));
        }
        for (key, value) in &fm.extra {
            map.insert(key.clone(), value.clone());
        }
        if let Some((_, raw_map)) = frontmatter_raw_map(&content) {
            for key in ["date", "modified", "created_at", "updated_at"] {
                if let Some(value) = raw_map.get(key) {
                    map.insert(key.to_owned(), value.clone());
                }
            }
        }
        if map.is_empty() {
            extraction.body.trim_start_matches(['\r', '\n']).to_owned()
        } else {
            let block = render_fresh_block(fm.format, &map)?;
            format!("{block}\n{}", extraction.body)
        }
    } else {
        content.clone()
    };
    let rel_path = format!("{}/{normalized}.md", templates_dir(config)?);
    let id = NoteId::new(rel_path.clone())?;
    store.create_note_atomic(&id, &stored)?;
    Ok(template_info_from_content(&normalized, &rel_path, &stored))
}
