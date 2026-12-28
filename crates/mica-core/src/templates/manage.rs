//! Template create/update/copy and save-from-note operations.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use super::files;
use super::{
    TemplateDetail, TemplateInfo, get_template, template_info_from_content, template_updated_at,
    templates_directory, usage,
};
use crate::config::VaultConfig;
use crate::edit::{FrontmatterPatch, json_string_array, update_frontmatter};
use crate::error::MicaError;
use crate::model::{FrontmatterFormat, NoteId};
use crate::parse::{extract_frontmatter, frontmatter_raw_map};
use crate::store::VaultStore;

fn apply_description(
    id: &NoteId,
    content: &str,
    description: Option<&str>,
) -> Result<String, MicaError> {
    let Some(description) = description.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(content.to_owned());
    };
    let mut set_extra = BTreeMap::new();
    set_extra.insert(
        "description".to_owned(),
        Value::String(description.to_owned()),
    );
    let patch = FrontmatterPatch {
        set_extra,
        ..FrontmatterPatch::default()
    };
    update_frontmatter(id, content, &patch, FrontmatterFormat::Yaml)
}

/// Create a new blank (or supplied-content) template.
pub fn create_template(
    store: &VaultStore,
    config: &VaultConfig,
    name: &str,
    content: Option<&str>,
    description: Option<&str>,
) -> Result<TemplateInfo, MicaError> {
    let _lock = store.lock_writes()?;
    let normalized = files::validate_template_name(name)?;
    let dir = templates_directory(config)?;
    store.special_dir_path(&dir)?;
    let rel_path = format!("{dir}/{normalized}.md");
    let id = NoteId::new(rel_path.clone())?;
    let base = content.unwrap_or("# {{title}}\n");
    let stored = apply_description(&id, base, description)?;
    let counts = usage::load_counts_lenient(store)?;
    store.create_note_atomic(&id, &stored)?;
    let use_count = counts.get(&normalized).copied().unwrap_or(0);
    Ok(template_info_from_content(
        &normalized,
        &rel_path,
        &stored,
        use_count,
        template_updated_at(&store.root().join(&rel_path)),
    ))
}

/// Update an existing template's content (and optional description).
pub fn update_template(
    store: &VaultStore,
    config: &VaultConfig,
    name: &str,
    content: &str,
    description: Option<&str>,
) -> Result<TemplateDetail, MicaError> {
    let _lock = store.lock_writes()?;
    let (entry, _) = files::load_template(store, config, name)?;
    let id = NoteId::new(entry.rel_path.clone())?;
    let dir = templates_directory(config)?;
    store.verify_under_special_dir(&dir, &entry.rel_path)?;
    let stored = apply_description(&id, content, description)?;
    let extraction = extract_frontmatter(&stored);
    if let Some(diagnostic) = extraction.diagnostics.first() {
        return Err(MicaError::MalformedFrontmatter {
            id,
            message: diagnostic.message.clone(),
        });
    }
    store.write_note_atomic(&id, &stored)?;
    get_template(store, config, &entry.name)
}

/// Copy an existing template to a new template name.
pub fn copy_template(
    store: &VaultStore,
    config: &VaultConfig,
    source_name: &str,
    target_name: &str,
) -> Result<TemplateInfo, MicaError> {
    let _lock = store.lock_writes()?;
    let (_entry, content) = files::load_template(store, config, source_name)?;
    create_template(store, config, target_name, Some(&content), None)
}

/// Save an existing note as a template, dropping `created` and `updated`.
pub fn save_note_as_template(
    store: &VaultStore,
    config: &VaultConfig,
    from_note: &NoteId,
    template_name: &str,
) -> Result<TemplateInfo, MicaError> {
    let _lock = store.lock_writes()?;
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
    let stored = if fm.span.is_some() && fm.format != FrontmatterFormat::None {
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
            let block = crate::edit::render_fresh_block(fm.format, &map)?;
            format!("{block}\n{}", extraction.body)
        }
    } else {
        content.clone()
    };
    let dir = templates_directory(config)?;
    store.special_dir_path(&dir)?;
    let rel_path = format!("{dir}/{normalized}.md");
    let id = NoteId::new(rel_path.clone())?;
    let counts = usage::load_counts_lenient(store)?;
    store.create_note_atomic(&id, &stored)?;
    let use_count = counts.get(&normalized).copied().unwrap_or(0);
    Ok(template_info_from_content(
        &normalized,
        &rel_path,
        &stored,
        use_count,
        template_updated_at(&store.root().join(&rel_path)),
    ))
}
