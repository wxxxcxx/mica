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

/// Built-in cover preset reference, stored as `preset:<slug>` in frontmatter.
/// Rendered by clients from their preset library; never a vault file.
pub fn is_preset_cover(value: &str) -> bool {
    let Some(slug) = value.trim().strip_prefix("preset:") else {
        return false;
    };
    !slug.is_empty()
        && slug.len() <= 64
        && slug
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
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

/// Validate a `cover` value: http(s) URL, vault-relative path or `preset:<slug>`
/// built-in preset; empty means empty value.
pub fn validate_cover(raw: &str) -> Result<String, MicaError> {
    let trimmed = raw.trim();
    if is_preset_cover(trimmed) {
        return Ok(trimmed.to_owned());
    }
    if trimmed.starts_with("preset:") {
        return Err(MicaError::InvalidOperation(format!(
            "cover preset must be preset:<lowercase-slug>: {trimmed}"
        )));
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_cover_is_accepted_and_recognized() {
        assert_eq!(validate_cover("preset:aurora").unwrap(), "preset:aurora");
        assert!(is_preset_cover("preset:mica"));
        assert!(!is_preset_cover("preset:"));
        assert!(!is_preset_cover("Assets/cover.png"));
        assert!(validate_cover("preset:Bad Slug").is_err());
        assert!(validate_cover("preset:../etc").is_err());
    }
}
