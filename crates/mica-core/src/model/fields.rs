//! Validation for first-class `cover` and `icon` frontmatter fields.

use crate::error::MicaError;

const MAX_FIELD_LEN: usize = 2048;
const MAX_ICON_CHARS: usize = 16;

fn has_control_char(value: &str) -> bool {
    value.chars().any(|ch| ch.is_control() || ch == '\u{7f}')
}

fn is_http_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

pub fn is_http_cover_url(value: &str) -> bool {
    is_http_url(value.trim())
}

fn has_scheme(value: &str) -> bool {
    let Some(colon) = value.find(':') else {
        return false;
    };
    if value[..colon].contains('/') {
        return false;
    }
    let scheme = &value[..colon];
    let mut chars = scheme.chars();
    chars.next().is_some_and(|ch| ch.is_ascii_alphabetic())
        && chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.'))
}

fn validate_asset_or_url(name: &str, raw: &str) -> Result<String, MicaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().count() > MAX_FIELD_LEN {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must be at most {MAX_FIELD_LEN} characters"
        )));
    }
    if has_control_char(trimmed) {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not contain control characters or newlines"
        )));
    }
    if is_http_url(trimmed) {
        let rest = trimmed
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or_default();
        if rest.is_empty() || rest.starts_with('/') || rest.chars().any(char::is_whitespace) {
            return Err(MicaError::InvalidOperation(format!(
                "{name} contains an invalid URL: {trimmed}"
            )));
        }
        return Ok(trimmed.to_owned());
    }
    if has_scheme(trimmed) {
        return Err(MicaError::InvalidOperation(format!(
            "{name} only allows http(s) URLs or vault-relative paths: {trimmed}"
        )));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') || trimmed.contains('\\') {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must be a vault-relative path: {trimmed}"
        )));
    }
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(MicaError::InvalidOperation(format!(
                "{name} contains an unsafe path segment: {trimmed}"
            )));
        }
    }
    Ok(trimmed.to_owned())
}

/// Validate a `cover` value: http(s) URL or vault-relative path; empty means empty value.
pub fn validate_cover(raw: &str) -> Result<String, MicaError> {
    validate_asset_or_url("cover", raw)
}

/// Validate an `icon` value: http(s) URL, vault-relative path or short emoji/text.
pub fn validate_icon(raw: &str) -> Result<String, MicaError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().count() > MAX_FIELD_LEN {
        return Err(MicaError::InvalidOperation(format!(
            "icon must be at most {MAX_FIELD_LEN} characters"
        )));
    }
    if has_control_char(trimmed) {
        return Err(MicaError::InvalidOperation(
            "icon must not contain control characters or newlines".to_owned(),
        ));
    }
    if !is_http_url(trimmed)
        && !has_scheme(trimmed)
        && trimmed.chars().count() <= MAX_ICON_CHARS
        && !trimmed.contains(['/', '\\'])
    {
        return Ok(trimmed.to_owned());
    }
    validate_asset_or_url("icon", trimmed)
}
