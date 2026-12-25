//! Line-preserving YAML frontmatter patching with fallback warning.

use serde_json::{Map, Value};

use super::{
    Frontmatter, FrontmatterPatch, MicaError, NoteId, PatchField, delimited_payload, is_known_key,
    json_string_array, malformed, merge_entries, render_yaml, yaml_closer,
};

pub(super) fn patch_yaml_with_warning(
    id: &NoteId,
    block: &str,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) -> Result<(String, Option<String>), MicaError> {
    if let Some(block) = try_patch_yaml_lines(block, frontmatter, patch)? {
        return Ok((block, None));
    }
    let payload = delimited_payload(block)
        .ok_or_else(|| malformed(id, "frontmatter delimiters are malformed"))?;
    let mut map = Map::new();
    if !payload.trim().is_empty() {
        let parsed = serde_yaml_ng::from_str::<Value>(payload)
            .map_err(|err| malformed(id, err.to_string()))?;
        map = match parsed {
            Value::Object(map) => map,
            _ => return Err(malformed(id, "frontmatter root must be a mapping")),
        };
    }
    super::apply_map_patch(&mut map, frontmatter, patch);
    let rendered = render_yaml(&map, yaml_closer(block))?;
    Ok((
        rendered,
        Some(
            "YAML frontmatter contains nested/anchored structures; rewrote entire block".to_owned(),
        ),
    ))
}

fn try_patch_yaml_lines(
    block: &str,
    frontmatter: &Frontmatter,
    patch: &FrontmatterPatch,
) -> Result<Option<String>, MicaError> {
    let lines: Vec<&str> = block.split('\n').collect();
    if lines.len() < 2 {
        return Ok(None);
    }
    let opener = lines[0];
    let closer = lines[lines.len() - 1];
    let payload = &lines[1..lines.len() - 1];
    let mut seen_keys: std::collections::BTreeMap<String, usize> =
        std::collections::BTreeMap::new();
    for line in payload {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if line.starts_with([' ', '\t'])
            || trimmed.starts_with('-')
            || trimmed.starts_with('?')
            || trimmed.starts_with('&')
            || trimmed.starts_with('*')
            || trimmed.starts_with("<<")
        {
            return Ok(None);
        }
        let Some((raw_key, raw_value)) = line.split_once(':') else {
            return Ok(None);
        };
        let key = raw_key.trim();
        if key.is_empty() || has_anchor_or_alias(raw_value) {
            return Ok(None);
        }
        let lower = key.to_ascii_lowercase();
        if is_known_key(key) && seen_keys.insert(lower, 1).is_some() {
            return Ok(None);
        }
    }
    let mut out_lines: Vec<String> = payload
        .iter()
        .map(|line| normalize_yaml_line_key(line))
        .collect();
    let render_scalar = |value: &Value| -> Result<Option<String>, MicaError> {
        let text = serde_yaml_ng::to_string(value)
            .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
        let trimmed = text.trim_end_matches('\n');
        if trimmed.contains('\n') {
            Ok(None)
        } else {
            Ok(Some(trimmed.to_owned()))
        }
    };
    if let Some(title) = &patch.title {
        let rendered = render_scalar(&Value::String(title.clone()))?
            .ok_or_else(|| MicaError::InvalidOperation("title cannot be multi-line".to_owned()))?;
        yaml_set_key(&mut out_lines, "title", rendered)?;
    }
    if let Some(created) = &patch.created {
        let rendered = render_scalar(&Value::String(created.clone()))?.ok_or_else(|| {
            MicaError::InvalidOperation("created cannot be multi-line".to_owned())
        })?;
        yaml_set_key(&mut out_lines, "created", rendered)?;
    }
    if !patch.add_tags.is_empty() || !patch.remove_tags.is_empty() {
        let tags = merge_entries(&frontmatter.tags, &patch.remove_tags, &patch.add_tags);
        if !tags.is_empty() || !frontmatter.tags.is_empty() {
            let rendered = serde_json::to_string(&json_string_array(&tags))
                .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
            yaml_set_key(&mut out_lines, "tags", rendered)?;
        }
    }
    if !patch.add_aliases.is_empty() || !patch.remove_aliases.is_empty() {
        let aliases = merge_entries(
            &frontmatter.aliases,
            &patch.remove_aliases,
            &patch.add_aliases,
        );
        if !aliases.is_empty() || !frontmatter.aliases.is_empty() {
            let rendered = serde_json::to_string(&json_string_array(&aliases))
                .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
            yaml_set_key(&mut out_lines, "aliases", rendered)?;
        }
    }
    for (key, value) in &patch.set_extra {
        if value.is_null() {
            yaml_remove_key(&mut out_lines, key);
        } else {
            let Some(rendered) = render_scalar(value)? else {
                return Ok(None);
            };
            yaml_set_key(&mut out_lines, key, rendered)?;
        }
    }
    for key in &patch.unset_extra {
        yaml_remove_key(&mut out_lines, key);
    }
    if let Some(updated) = &patch.updated {
        let rendered = render_scalar(&Value::String(updated.clone()))?.ok_or_else(|| {
            MicaError::InvalidOperation("updated cannot be multi-line".to_owned())
        })?;
        yaml_set_key(&mut out_lines, "updated", rendered)?;
    }
    for (key, field) in [("cover", &patch.cover), ("icon", &patch.icon)] {
        match field {
            PatchField::Unchanged => {}
            PatchField::Delete => yaml_remove_key(&mut out_lines, key),
            PatchField::Set(text) => {
                let rendered = render_scalar(&Value::String(text.clone()))?.ok_or_else(|| {
                    MicaError::InvalidOperation(format!("{key} cannot be multi-line"))
                })?;
                yaml_set_key(&mut out_lines, key, rendered)?;
            }
        }
    }
    match patch.favorite {
        Some(true) => yaml_set_key(&mut out_lines, "favorite", "true".to_owned())?,
        Some(false) => yaml_remove_key(&mut out_lines, "favorite"),
        None => {}
    }
    let mut result = String::new();
    result.push_str(opener);
    result.push('\n');
    for line in out_lines {
        result.push_str(&line);
        result.push('\n');
    }
    result.push_str(closer);
    Ok(Some(result))
}

fn yaml_set_key(lines: &mut Vec<String>, key: &str, rendered: String) -> Result<(), MicaError> {
    if rendered.contains('\n') {
        return Err(MicaError::InvalidOperation(
            "yaml value requires multi-line rendering".to_owned(),
        ));
    }
    let index = lines.iter().position(|line| {
        line.split_once(':')
            .is_some_and(|(candidate, _)| candidate.trim().eq_ignore_ascii_case(key))
    });
    match index {
        Some(index) => lines[index] = format!("{key}: {rendered}"),
        None => lines.push(format!("{key}: {rendered}")),
    }
    Ok(())
}

fn yaml_remove_key(lines: &mut Vec<String>, key: &str) {
    lines.retain(|line| {
        !line
            .split_once(':')
            .is_some_and(|(candidate, _)| candidate.trim().eq_ignore_ascii_case(key))
    });
}

fn has_anchor_or_alias(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with('&')
        || trimmed.starts_with('*')
        || trimmed.contains(" &")
        || trimmed.contains(" *")
}

fn normalize_yaml_line_key(line: &str) -> String {
    let Some((raw_key, rest)) = line.split_once(':') else {
        return line.to_owned();
    };
    let key = raw_key.trim();
    if is_known_key(key) && key != key.to_ascii_lowercase() {
        let leading_len = raw_key.len() - raw_key.trim_start().len();
        let leading = &raw_key[..leading_len];
        format!("{leading}{}:{rest}", key.to_ascii_lowercase())
    } else {
        line.to_owned()
    }
}
