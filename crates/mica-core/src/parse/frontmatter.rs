//! Multi-format frontmatter extraction (YAML, TOML, JSON) with tolerant normalization.

use serde_json::Value;

use crate::error::{Diagnostic, DiagnosticKind};
use crate::model::{Frontmatter, FrontmatterFormat, Span};

/// Result of extracting frontmatter from raw note content.
///
/// Invariant: `body == &content[body_offset..]` for the content passed to
/// [`extract_frontmatter`].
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
const KNOWN_KEYS: &[&str] = &[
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

/// Return the raw top-level frontmatter map when frontmatter parses cleanly.
pub(crate) fn frontmatter_raw_map(
    content: &str,
) -> Option<(FrontmatterFormat, serde_json::Map<String, Value>)> {
    let extraction = extract_frontmatter(content);
    if !extraction.diagnostics.is_empty() {
        return None;
    }
    let span = extraction.frontmatter.span?;
    let format = extraction.frontmatter.format;
    if format == FrontmatterFormat::None {
        return None;
    }
    let block = &content[span.start..span.end];
    let payload = match format {
        FrontmatterFormat::Yaml | FrontmatterFormat::Toml => {
            let first_newline = block.find('\n')?;
            let after = &block[first_newline + 1..];
            match after.rfind('\n') {
                Some(last_newline) => &after[..last_newline],
                None => "",
            }
        }
        FrontmatterFormat::Json => {
            let open = block.find('{')?;
            let close = block.rfind('}')?;
            &block[open..=close]
        }
        FrontmatterFormat::None => return None,
    };
    match parse_payload(format, payload).ok()? {
        Value::Object(map) => Some((format, map)),
        _ => None,
    }
}

/// Return the line at `start` without its line ending, plus the next line offset.
fn line_at(content: &str, start: usize) -> Option<(&str, usize)> {
    if start >= content.len() {
        return None;
    }
    let rest = &content[start..];
    match rest.find('\n') {
        Some(rel) => {
            let raw = &rest[..rel];
            Some((raw.strip_suffix('\r').unwrap_or(raw), start + rel + 1))
        }
        None => {
            let raw = rest;
            Some((raw.strip_suffix('\r').unwrap_or(raw), content.len()))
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
    while let Some((line, next)) = line_at(content, pos) {
        if closers.contains(&line.trim()) {
            let payload = &content[payload_start..pos];
            let span = Span {
                start,
                end: pos + line.len(),
            };
            return build_extraction(content, format, payload, span, next);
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
    let open = start + (first_line.len() - first_line.trim_start().len());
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
    build_extraction(content, FrontmatterFormat::Json, payload, span, body_offset)
}

fn build_extraction<'a>(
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
    frontmatter.title = get_ci(map, "title").and_then(scalar_string);
    frontmatter.tags = get_ci(map, "tags").map(normalize_list).unwrap_or_default();
    frontmatter.aliases = get_ci(map, "aliases")
        .map(normalize_list)
        .unwrap_or_default();
    frontmatter.created = pick_scalar(map, CREATED_KEYS);
    frontmatter.updated = pick_scalar(map, UPDATED_KEYS);
    frontmatter.cover = get_ci(map, "cover").and_then(scalar_string_allow_empty);
    frontmatter.icon = get_ci(map, "icon").and_then(scalar_string_allow_empty);
    frontmatter.favorite = get_ci(map, "favorite")
        .map(|value| match value {
            Value::Bool(flag) => *flag,
            Value::String(text) => matches!(
                text.trim().to_ascii_lowercase().as_str(),
                "true" | "1" | "yes"
            ),
            Value::Number(number) => number.as_i64() == Some(1),
            _ => false,
        })
        .unwrap_or(false);
    for (key, value) in map {
        if !is_known_key(key) {
            frontmatter.extra.insert(key.clone(), value.clone());
        }
    }
    frontmatter
}

fn is_known_key(key: &str) -> bool {
    KNOWN_KEYS
        .iter()
        .any(|known| key.eq_ignore_ascii_case(known))
}

fn get_ci<'a>(map: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a Value> {
    map.iter()
        .find(|(candidate, _)| candidate.eq_ignore_ascii_case(key))
        .map(|(_, value)| value)
}

fn pick_scalar(map: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| get_ci(map, key).and_then(scalar_string))
        .map(|value| normalize_iso_date(&value))
}

/// Convert `YYYY-MM-DD HH:MM:SS...` timestamps to ISO `T` form; other values pass through.
fn normalize_iso_date(value: &str) -> String {
    let bytes = value.as_bytes();
    let looks_like_date = bytes.len() > 10
        && bytes[10] == b' '
        && bytes[..10].iter().enumerate().all(|(idx, byte)| match idx {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        });
    if looks_like_date {
        let mut out = String::with_capacity(value.len());
        out.push_str(&value[..10]);
        out.push('T');
        out.push_str(&value[11..]);
        out
    } else {
        value.to_string()
    }
}

fn scalar_string_allow_empty(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.trim().to_owned()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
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
    degraded(content, None)
}

fn unclosed(content: &str, start: usize) -> FrontmatterExtraction<'_> {
    degraded(
        content,
        Some(Diagnostic {
            kind: DiagnosticKind::UnclosedFrontmatter,
            message: "frontmatter delimiter is not closed".to_string(),
            span: Some(Span {
                start,
                end: content.len(),
            }),
        }),
    )
}

fn invalid<'a>(content: &'a str, span: Span, message: &str) -> FrontmatterExtraction<'a> {
    degraded(
        content,
        Some(Diagnostic {
            kind: DiagnosticKind::InvalidFrontmatter,
            message: message.to_string(),
            span: Some(span),
        }),
    )
}

fn degraded(content: &str, diagnostic: Option<Diagnostic>) -> FrontmatterExtraction<'_> {
    FrontmatterExtraction {
        frontmatter: Frontmatter::default(),
        body: content,
        body_offset: 0,
        diagnostics: diagnostic.into_iter().collect(),
    }
}
