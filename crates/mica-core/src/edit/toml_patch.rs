//! Format-preserving TOML frontmatter patching.

use serde_json::{Map, Value};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Value as TomlValue};

use super::{
    Frontmatter, FrontmatterPatch, MicaError, NoteId, PatchField, delimited_payload, is_known_key,
    malformed, merge_entries,
};

pub(super) fn patch_toml(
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
    normalize_toml_known_keys(&mut doc);
    if let Some(title) = &patch.title {
        set_toml_known(&mut doc, "title", TomlValue::from(title.as_str()));
    }
    if let Some(created) = &patch.created {
        set_toml_known(&mut doc, "created", TomlValue::from(created.as_str()));
    }
    if !patch.add_tags.is_empty() || !patch.remove_tags.is_empty() {
        let tags = merge_entries(&frontmatter.tags, &patch.remove_tags, &patch.add_tags);
        if !tags.is_empty() || !frontmatter.tags.is_empty() {
            set_toml_known(&mut doc, "tags", toml_string_array(&tags));
        }
    }
    if !patch.add_aliases.is_empty() || !patch.remove_aliases.is_empty() {
        let aliases = merge_entries(
            &frontmatter.aliases,
            &patch.remove_aliases,
            &patch.add_aliases,
        );
        if !aliases.is_empty() || !frontmatter.aliases.is_empty() {
            set_toml_known(&mut doc, "aliases", toml_string_array(&aliases));
        }
    }
    for (key, value) in &patch.set_extra {
        if value.is_null() {
            remove_toml_ci(&mut doc, key);
        } else {
            let converted = json_to_toml_value(value)?;
            remove_toml_ci(&mut doc, key);
            set_toml_value(&mut doc, key, converted);
        }
    }
    for key in &patch.unset_extra {
        remove_toml_ci(&mut doc, key);
    }
    if let Some(updated) = &patch.updated {
        set_toml_known(&mut doc, "updated", TomlValue::from(updated.as_str()));
    }
    apply_toml_patch_field(&mut doc, "cover", &patch.cover);
    apply_toml_patch_field(&mut doc, "icon", &patch.icon);
    match patch.favorite {
        Some(true) => set_toml_known(&mut doc, "favorite", TomlValue::from(true)),
        Some(false) => remove_toml_ci(&mut doc, "favorite"),
        None => {}
    }
    Ok(render_toml(doc))
}

fn normalize_toml_known_keys(doc: &mut DocumentMut) {
    let renames: Vec<(String, String)> = doc
        .iter()
        .filter(|(key, _)| is_known_key(key) && *key != key.to_ascii_lowercase())
        .map(|(key, _)| (key.to_owned(), key.to_ascii_lowercase()))
        .collect();
    for (old, new) in renames {
        if let Some(item) = doc.as_table_mut().remove(&old)
            && !doc.contains_key(&new)
        {
            doc[&new] = item;
        }
    }
}

fn remove_toml_ci(doc: &mut DocumentMut, key: &str) {
    let matches: Vec<String> = doc
        .iter()
        .filter(|(candidate, _)| candidate.eq_ignore_ascii_case(key))
        .map(|(candidate, _)| candidate.to_owned())
        .collect();
    for candidate in matches {
        doc.as_table_mut().remove(&candidate);
    }
}

fn set_toml_known(doc: &mut DocumentMut, key: &str, value: TomlValue) {
    let variants: Vec<String> = doc
        .iter()
        .filter(|(candidate, _)| candidate.eq_ignore_ascii_case(key) && *candidate != key)
        .map(|(candidate, _)| candidate.to_owned())
        .collect();
    for candidate in variants {
        doc.as_table_mut().remove(&candidate);
    }
    set_toml_value(doc, key, value);
}

fn apply_toml_patch_field(doc: &mut DocumentMut, key: &str, field: &PatchField) {
    match field {
        PatchField::Unchanged => {}
        PatchField::Delete => remove_toml_ci(doc, key),
        PatchField::Set(text) => set_toml_known(doc, key, TomlValue::from(text.as_str())),
    }
}

pub(super) fn render_fresh_toml(map: &Map<String, Value>) -> Result<String, MicaError> {
    let mut doc = DocumentMut::new();
    for (key, value) in map {
        let converted = json_to_toml_value(value)?;
        set_toml_value(&mut doc, key, converted);
    }
    Ok(render_toml(doc))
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
