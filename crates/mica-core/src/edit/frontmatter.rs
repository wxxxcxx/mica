//! Format-preserving frontmatter patching.

use std::collections::BTreeMap;

use serde::de::Deserializer;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Map, Value};

use crate::error::MicaError;
use crate::model::{Frontmatter, FrontmatterFormat, NoteId, validate_cover, validate_icon};
use crate::parse::extract_frontmatter;

#[path = "toml_patch.rs"]
mod toml_patch;
#[path = "yaml_lines.rs"]
mod yaml_lines;

const BOM: &str = "\u{feff}";

/// Patch operation for a nullable scalar field (`null` deletes, `""` sets empty value).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum PatchField {
    #[default]
    Unchanged,
    Delete,
    Set(String),
}

impl PatchField {
    pub fn is_unchanged(&self) -> bool {
        matches!(self, Self::Unchanged)
    }

    pub fn set(&self) -> Option<&str> {
        match self {
            Self::Set(text) => Some(text.as_str()),
            _ => None,
        }
    }
}

impl Serialize for PatchField {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Unchanged | Self::Delete => serializer.serialize_none(),
            Self::Set(text) => serializer.serialize_str(text),
        }
    }
}

impl<'de> Deserialize<'de> for PatchField {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Option::<String>::deserialize(deserializer)?;
        Ok(match value {
            Some(text) => Self::Set(text),
            None => Self::Delete,
        })
    }
}

/// Fields to update in a note's frontmatter block.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FrontmatterPatch {
    pub title: Option<String>,
    /// `None` leaves created untouched; `Some` sets the created timestamp.
    pub created: Option<String>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
    pub add_aliases: Vec<String>,
    pub remove_aliases: Vec<String>,
    pub set_extra: BTreeMap<String, serde_json::Value>,
    pub unset_extra: Vec<String>,
    pub updated: Option<String>,
    /// `null` deletes the key; `""` stores an empty string value.
    #[serde(skip_serializing_if = "PatchField::is_unchanged")]
    pub cover: PatchField,
    /// `null` deletes the key; `""` stores an empty string value.
    #[serde(skip_serializing_if = "PatchField::is_unchanged")]
    pub icon: PatchField,
    /// `Some(true)` writes `favorite: true`; `Some(false)` removes the key.
    pub favorite: Option<bool>,
}

const KNOWN_KEYS: [&str; 12] = [
    "title",
    "tags",
    "aliases",
    "created",
    "date",
    "created_at",
    "updated",
    "updated_at",
    "modified",
    "cover",
    "icon",
    "favorite",
];

fn is_known_key(key: &str) -> bool {
    KNOWN_KEYS
        .iter()
        .any(|known| key.eq_ignore_ascii_case(known))
}

fn validate_patch(id: &NoteId, patch: &FrontmatterPatch) -> Result<FrontmatterPatch, MicaError> {
    for key in patch.set_extra.keys().chain(patch.unset_extra.iter()) {
        if is_known_key(key) {
            return Err(MicaError::InvalidOperation(format!(
                "frontmatter extra cannot target known key `{key}`"
            )));
        }
    }
    let mut normalized = patch.clone();
    normalized.cover = match &patch.cover {
        PatchField::Set(text) => PatchField::Set(validate_cover(text)?),
        other => other.clone(),
    };
    normalized.icon = match &patch.icon {
        PatchField::Set(text) => PatchField::Set(validate_icon(text)?),
        other => other.clone(),
    };
    let _ = id;
    Ok(normalized)
}

/// Apply a patch to a note's frontmatter block.
pub fn update_frontmatter(
    id: &NoteId,
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
) -> Result<String, MicaError> {
    update_frontmatter_with_warning(id, content, patch, default_format).map(|(content, _)| content)
}

/// Apply a patch and return an optional warning when YAML fell back to block rewrite.
pub(crate) fn update_frontmatter_with_warning(
    id: &NoteId,
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
) -> Result<(String, Option<String>), MicaError> {
    update_frontmatter_inner(id, content, patch, default_format, true)
}

/// Internally rewrite a computed relative cover path (may contain safe `..` segments).
pub(crate) fn update_cover_path(
    id: &NoteId,
    content: &str,
    cover: String,
) -> Result<String, MicaError> {
    let patch = FrontmatterPatch {
        cover: PatchField::Set(cover),
        ..FrontmatterPatch::default()
    };
    update_frontmatter_inner(id, content, &patch, FrontmatterFormat::Yaml, false)
        .map(|(content, _)| content)
}

fn update_frontmatter_inner(
    id: &NoteId,
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
    validate: bool,
) -> Result<(String, Option<String>), MicaError> {
    let patch = if validate {
        validate_patch(id, patch)?
    } else {
        patch.clone()
    };
    let extraction = extract_frontmatter(content);
    if !extraction.diagnostics.is_empty() {
        let message = extraction
            .diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        return Err(MicaError::MalformedFrontmatter {
            id: id.clone(),
            message,
        });
    }
    if patch_is_empty(&patch) {
        return Ok((content.to_string(), None));
    }
    let Some(span) = extraction.frontmatter.span else {
        return Ok((
            insert_fresh_frontmatter(content, &patch, default_format)?,
            None,
        ));
    };
    let block = &content[span.start..span.end];
    let (new_block, warning) = match extraction.frontmatter.format {
        FrontmatterFormat::Toml => (
            toml_patch::patch_toml(id, block, &extraction.frontmatter, &patch)?,
            None,
        ),
        FrontmatterFormat::Yaml => {
            yaml_lines::patch_yaml_with_warning(id, block, &extraction.frontmatter, &patch)?
        }
        FrontmatterFormat::Json => (
            patch_json(id, block, &extraction.frontmatter, &patch)?,
            None,
        ),
        FrontmatterFormat::None => {
            return Err(MicaError::InvalidOperation(
                "frontmatter block has no format".to_string(),
            ));
        }
    };
    let mut out = String::with_capacity(content.len() + new_block.len());
    out.push_str(&content[..span.start]);
    out.push_str(&new_block);
    out.push_str(&content[span.end..]);
    Ok((out, warning))
}

fn insert_fresh_frontmatter(
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
) -> Result<String, MicaError> {
    let mut map = Map::new();
    apply_map_patch(&mut map, &Frontmatter::default(), patch);
    if map.is_empty() {
        return Ok(content.to_string());
    }
    let target_format = match default_format {
        FrontmatterFormat::None => FrontmatterFormat::Yaml,
        other => other,
    };
    let block = render_fresh_block(target_format, &map)?;
    let (bom, body) = match content.strip_prefix(BOM) {
        Some(rest) => (BOM, rest),
        None => ("", content),
    };
    let mut out = String::with_capacity(content.len() + block.len() + 4);
    out.push_str(bom);
    out.push_str(&block);
    out.push_str("\n\n");
    out.push_str(body);
    Ok(out)
}

fn patch_json(
    id: &NoteId,
    block: &str,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) -> Result<String, MicaError> {
    let open = block
        .find('{')
        .ok_or_else(|| malformed(id, "json frontmatter must start with '{'"))?;
    let prefix = &block[..open];
    let parsed = serde_json::from_str::<Value>(&block[open..])
        .map_err(|err| malformed(id, err.to_string()))?;
    let mut map = into_object(parsed, id)?;
    apply_map_patch(&mut map, frontmatter, patch);
    let rendered = serde_json::to_string_pretty(&Value::Object(map))
        .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
    let mut out = String::with_capacity(prefix.len() + rendered.len());
    out.push_str(prefix);
    out.push_str(&rendered);
    Ok(out)
}

fn apply_map_patch(
    map: &mut Map<String, Value>,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) {
    normalize_map_known_keys(map);
    if let Some(title) = &patch.title {
        set_map_known(map, "title", Value::String(title.clone()));
    }
    if let Some(created) = &patch.created {
        set_map_known(map, "created", Value::String(created.clone()));
    }
    if !patch.add_tags.is_empty() || !patch.remove_tags.is_empty() {
        let tags = merge_entries(&frontmatter.tags, &patch.remove_tags, &patch.add_tags);
        if !tags.is_empty() || !frontmatter.tags.is_empty() {
            set_map_known(map, "tags", json_string_array(&tags));
        }
    }
    if !patch.add_aliases.is_empty() || !patch.remove_aliases.is_empty() {
        let aliases = merge_entries(
            &frontmatter.aliases,
            &patch.remove_aliases,
            &patch.add_aliases,
        );
        if !aliases.is_empty() || !frontmatter.aliases.is_empty() {
            set_map_known(map, "aliases", json_string_array(&aliases));
        }
    }
    for (key, value) in &patch.set_extra {
        remove_map_ci(map, key);
        if !value.is_null() {
            map.insert(key.clone(), value.clone());
        }
    }
    for key in &patch.unset_extra {
        remove_map_ci(map, key);
    }
    if let Some(updated) = &patch.updated {
        set_map_known(map, "updated", Value::String(updated.clone()));
    }
    for (key, field) in [("cover", &patch.cover), ("icon", &patch.icon)] {
        match field {
            PatchField::Unchanged => {}
            PatchField::Delete => remove_map_ci(map, key),
            PatchField::Set(text) => set_map_known(map, key, Value::String(text.clone())),
        }
    }
    match patch.favorite {
        Some(true) => set_map_known(map, "favorite", Value::Bool(true)),
        Some(false) => remove_map_ci(map, "favorite"),
        None => {}
    }
}

fn normalize_map_known_keys(map: &mut Map<String, Value>) {
    let old = std::mem::take(map);
    for (key, value) in old {
        let normalized = if is_known_key(&key) {
            key.to_ascii_lowercase()
        } else {
            key
        };
        map.insert(normalized, value);
    }
}

fn remove_map_ci(map: &mut Map<String, Value>, key: &str) {
    let matches: Vec<String> = map
        .keys()
        .filter(|candidate| candidate.eq_ignore_ascii_case(key))
        .cloned()
        .collect();
    for candidate in matches {
        map.remove(&candidate);
    }
}

fn set_map_known(map: &mut Map<String, Value>, key: &str, value: Value) {
    remove_map_ci(map, key);
    map.insert(key.to_ascii_lowercase(), value);
}

/// Render a complete frontmatter block from a fresh map, without a trailing newline.
pub(crate) fn render_fresh_block(
    format: FrontmatterFormat,
    map: &Map<String, Value>,
) -> Result<String, MicaError> {
    match format {
        FrontmatterFormat::Yaml => render_yaml(map, "---"),
        FrontmatterFormat::Toml => toml_patch::render_fresh_toml(map),
        FrontmatterFormat::Json => serde_json::to_string_pretty(&Value::Object(map.clone()))
            .map_err(|err| MicaError::InvalidOperation(err.to_string())),
        FrontmatterFormat::None => Err(MicaError::InvalidOperation(
            "cannot render frontmatter without a format".to_string(),
        )),
    }
}

fn render_yaml(map: &Map<String, Value>, closer: &str) -> Result<String, MicaError> {
    let mut yaml = serde_yaml_ng::to_string(&Value::Object(map.clone()))
        .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
    if !yaml.ends_with('\n') {
        yaml.push('\n');
    }
    let mut out = String::with_capacity(yaml.len() + 8);
    out.push_str("---\n");
    out.push_str(&yaml);
    out.push_str(closer);
    Ok(out)
}

fn yaml_closer(block: &str) -> &'static str {
    if block.rsplit('\n').next().map(str::trim) == Some("...") {
        "..."
    } else {
        "---"
    }
}

fn merge_entries(base: &[String], remove: &[String], add: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for entry in base {
        if !remove.contains(entry) && !out.contains(entry) {
            out.push(entry.clone());
        }
    }
    for entry in add {
        if !out.contains(entry) {
            out.push(entry.clone());
        }
    }
    out
}

pub(crate) fn trimmed_nonempty(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn patch_is_empty(patch: &FrontmatterPatch) -> bool {
    patch.title.is_none()
        && patch.created.is_none()
        && patch.add_tags.is_empty()
        && patch.remove_tags.is_empty()
        && patch.add_aliases.is_empty()
        && patch.remove_aliases.is_empty()
        && patch.set_extra.is_empty()
        && patch.unset_extra.is_empty()
        && patch.updated.is_none()
        && patch.cover.is_unchanged()
        && patch.icon.is_unchanged()
        && patch.favorite.is_none()
}

pub(crate) fn json_string_array(items: &[String]) -> Value {
    Value::Array(items.iter().cloned().map(Value::String).collect())
}

fn delimited_payload(block: &str) -> Option<&str> {
    let open_end = block.find('\n')? + 1;
    let close_start = block.rfind('\n')? + 1;
    (close_start >= open_end).then(|| &block[open_end..close_start])
}

fn into_object(value: Value, id: &NoteId) -> Result<Map<String, Value>, MicaError> {
    match value {
        Value::Object(map) => Ok(map),
        _ => Err(malformed(id, "frontmatter root must be a mapping")),
    }
}

fn malformed(id: &NoteId, message: impl Into<String>) -> MicaError {
    MicaError::MalformedFrontmatter {
        id: id.clone(),
        message: message.into(),
    }
}
