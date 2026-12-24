//! Format-preserving frontmatter patching.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Value as TomlValue};

use crate::error::MicaError;
use crate::model::{Frontmatter, FrontmatterFormat, NoteId};
use crate::parse::extract_frontmatter;

const BOM: &str = "\u{feff}";

/// Fields to update in a note's frontmatter block.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrontmatterPatch {
    pub title: Option<String>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
    pub add_aliases: Vec<String>,
    pub remove_aliases: Vec<String>,
    pub set_extra: BTreeMap<String, serde_json::Value>,
    pub unset_extra: Vec<String>,
    pub updated: Option<String>,
    /// Empty or whitespace-only values clear the `cover` key.
    #[serde(default)]
    pub cover: Option<String>,
    /// Empty or whitespace-only values clear the `icon` key.
    #[serde(default)]
    pub icon: Option<String>,
}

/// Apply a patch to a note's frontmatter block.
pub fn update_frontmatter(
    id: &NoteId,
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
) -> Result<String, MicaError> {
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
    if patch_is_empty(patch) {
        return Ok(content.to_string());
    }
    let Some(span) = extraction.frontmatter.span else {
        return insert_fresh_frontmatter(content, patch, default_format);
    };
    let block = &content[span.start..span.end];
    let new_block = match extraction.frontmatter.format {
        FrontmatterFormat::Toml => patch_toml(id, block, &extraction.frontmatter, patch)?,
        FrontmatterFormat::Yaml => patch_yaml(id, block, &extraction.frontmatter, patch)?,
        FrontmatterFormat::Json => patch_json(id, block, &extraction.frontmatter, patch)?,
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
    Ok(out)
}

fn insert_fresh_frontmatter(
    content: &str,
    patch: &FrontmatterPatch,
    default_format: FrontmatterFormat,
) -> Result<String, MicaError> {
    let tags = merge_entries(&[], &patch.remove_tags, &patch.add_tags);
    let aliases = merge_entries(&[], &patch.remove_aliases, &patch.add_aliases);
    let extras = extras_to_set(patch);
    let cover = trimmed_nonempty(&patch.cover);
    let icon = trimmed_nonempty(&patch.icon);
    if patch.title.is_none()
        && tags.is_empty()
        && aliases.is_empty()
        && patch.updated.is_none()
        && cover.is_none()
        && icon.is_none()
        && extras.is_empty()
    {
        return Ok(content.to_string());
    }
    let mut map = Map::new();
    if let Some(title) = &patch.title {
        map.insert("title".to_string(), Value::String(title.clone()));
    }
    if !tags.is_empty() {
        map.insert("tags".to_string(), json_string_array(&tags));
    }
    if !aliases.is_empty() {
        map.insert("aliases".to_string(), json_string_array(&aliases));
    }
    if let Some(updated) = &patch.updated {
        map.insert("updated".to_string(), Value::String(updated.clone()));
    }
    if let Some(cover) = cover {
        map.insert("cover".to_string(), Value::String(cover.to_string()));
    }
    if let Some(icon) = icon {
        map.insert("icon".to_string(), Value::String(icon.to_string()));
    }
    for (key, value) in extras {
        map.insert(key.to_string(), value.clone());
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

fn patch_toml(
    id: &NoteId,
    block: &str,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) -> Result<String, MicaError> {
    let payload = delimited_payload(block)
        .ok_or_else(|| malformed(id, "frontmatter delimiters are malformed"))?;
    let mut doc = payload
        .parse::<DocumentMut>()
        .map_err(|err| malformed(id, err.to_string()))?;
    if let Some(title) = &patch.title {
        set_toml_value(&mut doc, "title", TomlValue::from(title.as_str()));
    }
    if !patch.add_tags.is_empty() || !patch.remove_tags.is_empty() {
        let tags = merge_entries(&frontmatter.tags, &patch.remove_tags, &patch.add_tags);
        set_toml_value(&mut doc, "tags", toml_string_array(&tags));
    }
    if !patch.add_aliases.is_empty() || !patch.remove_aliases.is_empty() {
        let aliases = merge_entries(
            &frontmatter.aliases,
            &patch.remove_aliases,
            &patch.add_aliases,
        );
        set_toml_value(&mut doc, "aliases", toml_string_array(&aliases));
    }
    for (key, value) in &patch.set_extra {
        let converted = json_to_toml_value(value)?;
        set_toml_value(&mut doc, key, converted);
    }
    for key in &patch.unset_extra {
        let _ = doc.remove(key);
    }
    if let Some(updated) = &patch.updated {
        set_toml_value(&mut doc, "updated", TomlValue::from(updated.as_str()));
    }
    for (key, value) in [("cover", &patch.cover), ("icon", &patch.icon)] {
        match scalar_edit(value) {
            ScalarEdit::Set(text) => set_toml_value(&mut doc, key, TomlValue::from(text)),
            ScalarEdit::Clear => {
                let _ = doc.remove(key);
            }
            ScalarEdit::Unchanged => {}
        }
    }
    Ok(render_toml(doc))
}

fn patch_yaml(
    id: &NoteId,
    block: &str,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) -> Result<String, MicaError> {
    let payload = delimited_payload(block)
        .ok_or_else(|| malformed(id, "frontmatter delimiters are malformed"))?;
    let mut map = Map::new();
    if !payload.trim().is_empty() {
        let parsed = serde_yaml_ng::from_str::<Value>(payload)
            .map_err(|err| malformed(id, err.to_string()))?;
        map = into_object(parsed, id)?;
    }
    apply_map_patch(&mut map, frontmatter, patch);
    render_yaml(&map, yaml_closer(block))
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
    if let Some(title) = &patch.title {
        map.insert("title".to_string(), Value::String(title.clone()));
    }
    if !patch.add_tags.is_empty() || !patch.remove_tags.is_empty() {
        let tags = merge_entries(&frontmatter.tags, &patch.remove_tags, &patch.add_tags);
        map.insert("tags".to_string(), json_string_array(&tags));
    }
    if !patch.add_aliases.is_empty() || !patch.remove_aliases.is_empty() {
        let aliases = merge_entries(
            &frontmatter.aliases,
            &patch.remove_aliases,
            &patch.add_aliases,
        );
        map.insert("aliases".to_string(), json_string_array(&aliases));
    }
    for (key, value) in &patch.set_extra {
        map.insert(key.clone(), value.clone());
    }
    for key in &patch.unset_extra {
        map.remove(key);
    }
    if let Some(updated) = &patch.updated {
        map.insert("updated".to_string(), Value::String(updated.clone()));
    }
    for (key, value) in [("cover", &patch.cover), ("icon", &patch.icon)] {
        match scalar_edit(value) {
            ScalarEdit::Set(text) => {
                map.insert(key.to_string(), Value::String(text.to_string()));
            }
            ScalarEdit::Clear => {
                map.remove(key);
            }
            ScalarEdit::Unchanged => {}
        }
    }
}

/// Render a complete frontmatter block from a fresh map, without a trailing newline.
pub(crate) fn render_fresh_block(
    format: FrontmatterFormat,
    map: &Map<String, Value>,
) -> Result<String, MicaError> {
    match format {
        FrontmatterFormat::Yaml => render_yaml(map, "---"),
        FrontmatterFormat::Toml => {
            let mut doc = DocumentMut::new();
            for (key, value) in map {
                let converted = json_to_toml_value(value)?;
                set_toml_value(&mut doc, key, converted);
            }
            Ok(render_toml(doc))
        }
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

fn render_toml(doc: DocumentMut) -> String {
    let text = doc.to_string();
    if text.trim().is_empty() {
        return "+++\n+++".to_string();
    }
    let mut out = String::with_capacity(text.len() + 8);
    out.push_str("+++\n");
    out.push_str(&text);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str("+++");
    out
}

fn set_toml_value(doc: &mut DocumentMut, key: &str, value: TomlValue) {
    if let Some(item) = doc.get_mut(key) {
        if let Some(existing) = item.as_value_mut() {
            let decor = existing.decor().clone();
            *existing = value;
            *existing.decor_mut() = decor;
            return;
        }
        *item = Item::Value(value);
        return;
    }
    doc[key] = Item::Value(value);
}

fn toml_string_array(items: &[String]) -> TomlValue {
    let mut array = Array::new();
    for item in items {
        array.push(item.as_str());
    }
    TomlValue::from(array)
}

fn json_to_toml_value(value: &Value) -> Result<TomlValue, MicaError> {
    match value {
        Value::Null => Err(MicaError::InvalidOperation(
            "TOML frontmatter cannot encode null".to_string(),
        )),
        Value::Bool(flag) => Ok(TomlValue::from(*flag)),
        Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Ok(TomlValue::from(integer))
            } else if let Some(float) = number.as_f64()
                && number.as_u64().is_none()
            {
                Ok(TomlValue::from(float))
            } else {
                Err(MicaError::InvalidOperation(format!(
                    "TOML frontmatter cannot encode number: {number}"
                )))
            }
        }
        Value::String(text) => Ok(TomlValue::from(text.as_str())),
        Value::Array(items) => {
            let mut array = Array::new();
            for item in items {
                array.push(json_to_toml_value(item)?);
            }
            Ok(TomlValue::from(array))
        }
        Value::Object(map) => {
            let mut table = InlineTable::new();
            for (key, item) in map {
                table.insert(key.as_str(), json_to_toml_value(item)?);
            }
            Ok(TomlValue::from(table))
        }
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

enum ScalarEdit<'a> {
    Unchanged,
    Clear,
    Set(&'a str),
}

fn scalar_edit(value: &Option<String>) -> ScalarEdit<'_> {
    match value.as_deref().map(str::trim) {
        None => ScalarEdit::Unchanged,
        Some("") => ScalarEdit::Clear,
        Some(text) => ScalarEdit::Set(text),
    }
}

pub(crate) fn trimmed_nonempty(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn extras_to_set(patch: &FrontmatterPatch) -> Vec<(&str, &Value)> {
    patch
        .set_extra
        .iter()
        .filter(|(key, _)| !patch.unset_extra.contains(*key))
        .map(|(key, value)| (key.as_str(), value))
        .collect()
}

fn patch_is_empty(patch: &FrontmatterPatch) -> bool {
    patch.title.is_none()
        && patch.add_tags.is_empty()
        && patch.remove_tags.is_empty()
        && patch.add_aliases.is_empty()
        && patch.remove_aliases.is_empty()
        && patch.set_extra.is_empty()
        && patch.unset_extra.is_empty()
        && patch.updated.is_none()
        && patch.cover.is_none()
        && patch.icon.is_none()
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
