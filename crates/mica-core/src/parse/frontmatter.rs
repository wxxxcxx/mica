//! Multi-format frontmatter extraction (YAML, TOML, JSON) with tolerant normalization.

use serde_json::Value;

use crate::error::{Diagnostic, DiagnosticKind};
use crate::model::{Frontmatter, FrontmatterFormat, Span};

/// Result of extracting frontmatter from raw note content.
#[derive(Debug, Clone, PartialEq)]
pub struct FrontmatterExtraction<'a> {
    pub frontmatter: Frontmatter,
    pub body: &'a str,
    pub body_offset: usize,
    pub diagnostics: Vec<Diagnostic>,
}

const BOM: &str = "\u{feff}";
const CREATED_KEYS: &[&str] = &["created", "date", "created_at"];
const UPDATED_KEYS: &[&str] = &["updated", "updated_at", "modified"];

/// Sniff and parse a leading frontmatter block, degrading gracefully on errors.
pub fn extract_frontmatter(content: &str) -> FrontmatterExtraction<'_> {
    let bom_len = if content.starts_with(BOM) {
        BOM.len()
    } else {
        0
    };
    let rest = &content[bom_len..];
    let first_line_end = rest.find('\n').map_or(content.len(), |i| bom_len + i);
    let first_line = content[bom_len..first_line_end].trim();
    if first_line == "---" {
        extract_delimited(
            content,
            bom_len,
            first_line_end,
            &["---", "..."],
            FrontmatterFormat::Yaml,
        )
    } else if first_line == "+++" {
        extract_delimited(
            content,
            bom_len,
            first_line_end,
            &["+++"],
            FrontmatterFormat::Toml,
        )
    } else if first_line.starts_with('{') {
        extract_json(content, bom_len, first_line_end)
    } else {
        plain(content)
    }
}

/// Return the line starting at `start` without its line ending, plus the next line offset.
fn line_at(content: &str, start: usize) -> Option<(usize, &str, usize)> {
    if start >= content.len() {
        return None;
    }
    let rest = &content[start..];
    match rest.find('\n') {
        Some(rel) => {
            let raw = &rest[..rel];
            Some((
                start,
                raw.strip_suffix('\r').unwrap_or(raw),
                start + rel + 1,
            ))
        }
        None => {
            let raw = rest;
            Some((start, raw.strip_suffix('\r').unwrap_or(raw), content.len()))
        }
    }
}

fn extract_delimited<'a>(
    content: &'a str,
    start: usize,
    first_line_end: usize,
    closers: &[&str],
    format: FrontmatterFormat,
) -> FrontmatterExtraction<'a> {
    let payload_start = if first_line_end < content.len() {
        first_line_end + 1
    } else {
        content.len()
    };
    let mut pos = payload_start;
    while let Some((line_start, line, next)) = line_at(content, pos) {
        if closers.contains(&line.trim()) {
            let payload = &content[payload_start..line_start];
            let span = Span {
                start,
                end: line_start + line.len(),
            };
            return finish(content, format, payload, span, next);
        }
        pos = next;
    }
    unclosed(content, start)
}

fn extract_json<'a>(
    content: &'a str,
    start: usize,
    first_line_end: usize,
) -> FrontmatterExtraction<'a> {
    let first_line = &content[start..first_line_end];
    let Some(rel_open) = first_line.find('{') else {
        return unclosed(content, start);
    };
    let open = start + rel_open;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    let mut close = None;
    for (idx, byte) in content.bytes().enumerate().skip(open) {
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    close = Some(idx);
                    break;
                }
            }
            _ => {}
        }
    }
    let Some(close) = close else {
        return unclosed(content, start);
    };
    let payload = &content[open..=close];
    let span = Span {
        start,
        end: close + 1,
    };
    let mut body_offset = close + 1;
    let trailing = &content[body_offset..];
    if trailing.starts_with('\r') {
        body_offset += 1;
    }
    if content[body_offset..].starts_with('\n') {
        body_offset += 1;
    }
    finish(content, FrontmatterFormat::Json, payload, span, body_offset)
}

fn finish<'a>(
    content: &'a str,
    format: FrontmatterFormat,
    payload: &str,
    span: Span,
    body_offset: usize,
) -> FrontmatterExtraction<'a> {
    match parse_payload(format, payload) {
        Ok(Value::Object(map)) => {
            let frontmatter = build_frontmatter(format, Some(span), &map);
            FrontmatterExtraction {
                frontmatter,
                body: &content[body_offset..],
                body_offset,
                diagnostics: Vec::new(),
            }
        }
        Ok(_) => invalid(content, span, "frontmatter root must be a mapping"),
        Err(message) => invalid(content, span, &message),
    }
}

fn parse_payload(format: FrontmatterFormat, payload: &str) -> Result<Value, String> {
    match format {
        FrontmatterFormat::Yaml => {
            if payload.trim().is_empty() {
                return Ok(Value::Object(serde_json::Map::new()));
            }
            serde_yaml_ng::from_str::<Value>(payload).map_err(|err| err.to_string())
        }
        FrontmatterFormat::Toml => toml::from_str::<toml::Value>(payload)
            .map(toml_to_json)
            .map_err(|err| err.to_string()),
        FrontmatterFormat::Json => {
            serde_json::from_str::<Value>(payload).map_err(|err| err.to_string())
        }
        FrontmatterFormat::None => Ok(Value::Object(serde_json::Map::new())),
    }
}

fn toml_to_json(value: toml::Value) -> Value {
    match value {
        toml::Value::String(s) => Value::String(s),
        toml::Value::Integer(i) => Value::Number(i.into()),
        toml::Value::Float(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        toml::Value::Boolean(b) => Value::Bool(b),
        toml::Value::Datetime(dt) => Value::String(dt.to_string()),
        toml::Value::Array(items) => Value::Array(items.into_iter().map(toml_to_json).collect()),
        toml::Value::Table(table) => {
            let mut map = serde_json::Map::new();
            for (key, item) in table {
                map.insert(key, toml_to_json(item));
            }
            Value::Object(map)
        }
    }
}

fn build_frontmatter(
    format: FrontmatterFormat,
    span: Option<Span>,
    map: &serde_json::Map<String, Value>,
) -> Frontmatter {
    let mut frontmatter = Frontmatter {
        format,
        span,
        ..Frontmatter::default()
    };
    frontmatter.title = map.get("title").and_then(scalar_string);
    frontmatter.tags = map.get("tags").map(normalize_list).unwrap_or_default();
    frontmatter.aliases = map.get("aliases").map(normalize_list).unwrap_or_default();
    frontmatter.created = pick_scalar(map, CREATED_KEYS);
    frontmatter.updated = pick_scalar(map, UPDATED_KEYS);
    for (key, value) in map {
        if !is_known_key(key) {
            frontmatter.extra.insert(key.clone(), value.clone());
        }
    }
    frontmatter
}

fn is_known_key(key: &str) -> bool {
    matches!(key, "title" | "tags" | "aliases")
        || CREATED_KEYS.contains(&key)
        || UPDATED_KEYS.contains(&key)
}

fn pick_scalar(map: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| map.get(*key).and_then(scalar_string))
}

fn scalar_string(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn normalize_list(value: &Value) -> Vec<String> {
    let mut out = Vec::new();
    match value {
        Value::String(s) => {
            for token in s.split(|c: char| c == ',' || c.is_whitespace()) {
                push_token(&mut out, token);
            }
        }
        Value::Array(items) => {
            for item in items {
                if let Value::String(s) = item {
                    push_token(&mut out, s);
                }
            }
        }
        _ => {}
    }
    out
}

fn push_token(out: &mut Vec<String>, raw: &str) {
    let token = raw.trim().trim_start_matches('#').trim();
    if !token.is_empty() && !out.iter().any(|existing| existing == token) {
        out.push(token.to_string());
    }
}

fn plain(content: &str) -> FrontmatterExtraction<'_> {
    FrontmatterExtraction {
        frontmatter: Frontmatter::default(),
        body: content,
        body_offset: 0,
        diagnostics: Vec::new(),
    }
}

fn unclosed(content: &str, start: usize) -> FrontmatterExtraction<'_> {
    let diagnostic = Diagnostic {
        kind: DiagnosticKind::UnclosedFrontmatter,
        message: "frontmatter delimiter is not closed".to_string(),
        span: Some(Span {
            start,
            end: content.len(),
        }),
    };
    FrontmatterExtraction {
        frontmatter: Frontmatter::default(),
        body: content,
        body_offset: 0,
        diagnostics: vec![diagnostic],
    }
}

fn invalid<'a>(content: &'a str, span: Span, message: &str) -> FrontmatterExtraction<'a> {
    let diagnostic = Diagnostic {
        kind: DiagnosticKind::InvalidFrontmatter,
        message: message.to_string(),
        span: Some(span),
    };
    FrontmatterExtraction {
        frontmatter: Frontmatter::default(),
        body: content,
        body_offset: 0,
        diagnostics: vec![diagnostic],
    }
}
