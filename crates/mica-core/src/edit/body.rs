//! Span-based body editing.

use crate::error::MicaError;
use crate::model::{LinkKind, Span};
use crate::parse::body::extract_body;
use crate::parse::extract_frontmatter;

/// Apply non-overlapping span replacements.
pub fn apply_span_edits(content: &str, edits: &[(Span, String)]) -> Result<String, MicaError> {
    for (span, _) in edits {
        validate_span(content, *span)?;
    }
    let mut ordered: Vec<&(Span, String)> = edits.iter().collect();
    ordered.sort_by_key(|item| item.0.start);
    for pair in ordered.windows(2) {
        if pair[1].0.start < pair[0].0.end {
            return Err(MicaError::InvalidOperation(format!(
                "span edits overlap at {}..{}",
                pair[1].0.start, pair[0].0.end
            )));
        }
    }
    let mut out = content.to_string();
    for (span, replacement) in ordered.iter().rev() {
        out.replace_range(span.start..span.end, replacement);
    }
    Ok(out)
}

/// Toggle a task checkbox by index.
pub fn toggle_task(
    content: &str,
    task_index: usize,
    checked: Option<bool>,
) -> Result<String, MicaError> {
    let extraction = extract_frontmatter(content);
    let elements = extract_body(extraction.body, extraction.body_offset);
    let task = elements.tasks.get(task_index).ok_or_else(|| {
        MicaError::InvalidOperation(format!("task index {task_index} is out of range"))
    })?;
    validate_span(content, task.span)?;
    let slice = &content[task.span.start..task.span.end];
    let marker = find_task_marker(slice)
        .ok_or_else(|| MicaError::InvalidOperation("task checkbox marker not found".to_string()))?;
    let new_checked = checked.unwrap_or(!task.checked);
    let marker_char = if new_checked { 'x' } else { ' ' };
    let marker_start = task.span.start + marker;
    let mut out = String::with_capacity(content.len());
    out.push_str(&content[..marker_start + 1]);
    out.push(marker_char);
    out.push_str(&content[marker_start + 2..]);
    Ok(out)
}

/// Replace the entire note body while preserving the raw frontmatter block verbatim.
pub fn replace_body(content: &str, new_body: &str) -> String {
    let extraction = extract_frontmatter(content);
    let mut out = String::with_capacity(extraction.body_offset + new_body.len());
    out.push_str(&content[..extraction.body_offset]);
    out.push_str(new_body);
    out
}

/// Append text to a note body.
pub fn append_body(content: &str, text: &str) -> String {
    if text.is_empty() {
        return content.to_string();
    }
    let mut out = String::with_capacity(content.len() + text.len() + 2);
    out.push_str(content);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(text);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Rewrite the target inside one link span.
pub fn rewrite_link_span(
    content: &str,
    span: Span,
    kind: LinkKind,
    new_target: &str,
) -> Result<String, MicaError> {
    validate_span(content, span)?;
    let slice = &content[span.start..span.end];
    let (rel_start, rel_end) = match kind {
        LinkKind::Wiki => wiki_target_range(slice)?,
        LinkKind::Markdown => markdown_target_range(slice)?,
    };
    let start = span.start + rel_start;
    let end = span.start + rel_end;
    let mut out = String::with_capacity(content.len() - (end - start) + new_target.len());
    out.push_str(&content[..start]);
    out.push_str(new_target);
    out.push_str(&content[end..]);
    Ok(out)
}

/// Verify that `span` still points at a link with shape `kind` and target `old_target`.
pub(super) fn link_span_matches(
    content: &str,
    span: Span,
    kind: LinkKind,
    old_target: &str,
) -> bool {
    let Some(slice) = content.get(span.start..span.end) else {
        return false;
    };
    let range = match kind {
        LinkKind::Wiki => wiki_target_range(slice),
        LinkKind::Markdown => markdown_target_range(slice),
    };
    match range {
        Ok((start, end)) => slice.get(start..end) == Some(old_target),
        Err(_) => false,
    }
}

fn validate_span(content: &str, span: Span) -> Result<(), MicaError> {
    if span.start > span.end || span.end > content.len() {
        return Err(MicaError::InvalidOperation(format!(
            "span {}..{} is out of bounds for content length {}",
            span.start,
            span.end,
            content.len()
        )));
    }
    if !content.is_char_boundary(span.start) || !content.is_char_boundary(span.end) {
        return Err(MicaError::InvalidOperation(format!(
            "span {}..{} does not align to UTF-8 boundaries",
            span.start, span.end
        )));
    }
    Ok(())
}

fn find_task_marker(slice: &str) -> Option<usize> {
    let bytes = slice.as_bytes();
    let mut index = 0;
    while index + 2 < bytes.len() {
        if bytes[index] == b'['
            && matches!(bytes[index + 1], b' ' | b'x' | b'X')
            && bytes[index + 2] == b']'
        {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn wiki_target_range(slice: &str) -> Result<(usize, usize), MicaError> {
    let Some(inner) = slice
        .strip_prefix("[[")
        .and_then(|rest| rest.strip_suffix("]]"))
    else {
        return Err(MicaError::InvalidOperation(
            "wiki link span must start with '[[' and end with ']]'".to_string(),
        ));
    };
    let region_end = inner.find(['#', '|']).unwrap_or(inner.len());
    let region = &inner[..region_end];
    let trimmed = region.trim();
    if trimmed.is_empty() {
        return Err(MicaError::InvalidOperation(
            "wiki link target is empty".to_string(),
        ));
    }
    let leading = region.len() - region.trim_start().len();
    let start = 2 + leading;
    Ok((start, start + trimmed.len()))
}

fn markdown_target_range(slice: &str) -> Result<(usize, usize), MicaError> {
    let open = slice.find("](").ok_or_else(|| {
        MicaError::InvalidOperation("markdown link span is missing ']('".to_string())
    })?;
    let after_open = open + 2;
    let rest = &slice[after_open..];
    let mut start = after_open + (rest.len() - rest.trim_start().len());
    if slice[start..].starts_with('<') {
        start += 1;
    }
    let path_end = slice[start..]
        .char_indices()
        .find(|&(_, ch)| matches!(ch, '#' | '>' | ')') || ch.is_whitespace())
        .map_or(slice.len(), |(rel, _)| start + rel);
    if path_end == start {
        return Err(MicaError::InvalidOperation(
            "markdown link target is empty".to_string(),
        ));
    }
    Ok((start, path_end))
}
