//! Note templates: discovery, variable rendering and saving notes as templates.

pub mod vars;

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::config::VaultConfig;
use crate::edit::{
    CreateNoteOptions, json_string_array, note_id_from_options, render_fresh_block,
    trimmed_nonempty,
};
use crate::error::MicaError;
use crate::index::FileDiagnostic;
use crate::model::NoteId;
use crate::parse::extract_frontmatter;
use crate::store::VaultStore;

pub use vars::{
    TemplateDateTime, TemplateLocale, VarValues, add_offset, expand_variables, format_date,
    iso_week, weekday_name,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_offset: Option<usize>,
}

fn templates_dir(config: &VaultConfig) -> String {
    config.templates.normalized_dir()
}

fn validate_template_name(raw: &str) -> Result<String, MicaError> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') {
        return Err(MicaError::InvalidOperation(format!(
            "invalid template name: {raw}"
        )));
    }
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.') {
            return Err(MicaError::InvalidOperation(format!(
                "invalid template name: {raw}"
            )));
        }
    }
    Ok(trimmed)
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

fn collect_template_files(
    dir: &Path,
    base: &Path,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), MicaError> {
    let read = match fs::read_dir(dir) {
        Ok(read) => read,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => {
            return Err(MicaError::Io {
                path: dir.to_path_buf(),
                source,
            });
        }
    };
    let mut paths = Vec::new();
    for entry in read {
        let entry = entry.map_err(|source| MicaError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        paths.push(entry.path());
    }
    paths.sort();
    for path in paths {
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if file_name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_template_files(&path, base, out)?;
            continue;
        }
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            continue;
        }
        let Ok(relative) = path.strip_prefix(base) else {
            continue;
        };
        let Some(rel) = relative.to_str() else {
            continue;
        };
        let rel = rel.replace('\\', "/");
        let name = if rel.len() > 3 && rel[rel.len() - 3..].eq_ignore_ascii_case(".md") {
            rel[..rel.len() - 3].to_owned()
        } else {
            rel.clone()
        };
        out.push((name, path));
    }
    Ok(())
}

fn read_template_file(path: &Path, name: &str) -> Result<String, MicaError> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(content),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            Err(MicaError::TemplateNotFound(name.to_owned()))
        }
        Err(source) => Err(MicaError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

/// List all templates under the configured templates directory, sorted by name.
pub fn list_templates(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<Vec<TemplateInfo>, MicaError> {
    Ok(list_templates_with_diagnostics(store, config)?.0)
}

/// List readable templates plus diagnostics for unreadable template files.
pub fn list_templates_with_diagnostics(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<(Vec<TemplateInfo>, Vec<FileDiagnostic>), MicaError> {
    let dir_name = templates_dir(config);
    let base = store.root().join(&dir_name);
    let mut files = Vec::new();
    collect_template_files(&base, &base, &mut files)?;
    let mut templates = Vec::with_capacity(files.len());
    let mut diagnostics = Vec::new();
    for (name, path) in files {
        let rel_path = format!("{dir_name}/{name}.md");
        match read_template_file(&path, &name) {
            Ok(content) => {
                templates.push(template_info_from_content(&name, &rel_path, &content));
            }
            Err(err) => diagnostics.push(FileDiagnostic {
                path: rel_path,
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
    let normalized = validate_template_name(name)?;
    let rel_path = format!("{}/{normalized}.md", templates_dir(config));
    let path = store.root().join(&rel_path);
    let content = read_template_file(&path, &normalized)?;
    if let Ok(canonical) = fs::canonicalize(&path)
        && !canonical.starts_with(store.root())
    {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    let info = template_info_from_content(&normalized, &rel_path, &content);
    Ok(TemplateDetail { info, content })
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
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second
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
    let extraction = extract_frontmatter(&detail.content);
    let frontmatter = extraction.frontmatter;
    let title_format = detail.info.title_format.clone();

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
                    folder: Some(ctx.folder.clone()),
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
    let tags = merge_unique(&frontmatter.tags, &extra_options.tags);
    let aliases = merge_unique(&frontmatter.aliases, &extra_options.aliases);
    let cover = trimmed_nonempty(&extra_options.cover)
        .map(str::to_owned)
        .or_else(|| frontmatter.cover.clone());
    let icon = trimmed_nonempty(&extra_options.icon)
        .map(str::to_owned)
        .or_else(|| frontmatter.icon.clone());
    let mut extra = frontmatter.extra.clone();
    extra.remove("title_format");
    let created = extra_options
        .date
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| fallback_created.to_owned());

    let format = extra_options.format.unwrap_or(config.frontmatter_format);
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

    let body_raw = if frontmatter.span.is_some() {
        extraction.body.trim_start_matches(['\r', '\n'])
    } else {
        extraction.body
    };
    let vars = VarValues {
        now: ctx.now,
        locale: ctx.locale,
        title: Some(title.clone()),
        filename: Some(filename),
        folder: Some(ctx.folder.clone()),
        clipboard: ctx.clipboard.clone(),
    };
    let (rendered_body, body_cursor) = expand_variables(body_raw, &vars);
    let cursor_offset = body_cursor.map(|offset| prefix.chars().count() + offset);
    let mut content = prefix;
    content.push_str(&rendered_body);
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

/// Save an existing note as a template, dropping `created` and `updated`.
pub fn save_note_as_template(
    store: &VaultStore,
    config: &VaultConfig,
    from_note: &NoteId,
    template_name: &str,
) -> Result<TemplateInfo, MicaError> {
    let normalized = validate_template_name(template_name)?;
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
        if map.is_empty() {
            extraction.body.trim_start_matches(['\r', '\n']).to_owned()
        } else {
            let block = render_fresh_block(fm.format, &map)?;
            format!("{block}\n{}", extraction.body)
        }
    } else {
        content.clone()
    };
    let rel_path = format!("{}/{normalized}.md", templates_dir(config));
    let id = NoteId::new(rel_path.clone())?;
    store.create_note_atomic(&id, &stored)?;
    Ok(template_info_from_content(&normalized, &rel_path, &stored))
}
