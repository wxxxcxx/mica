//! Re-validated repair actions for audit findings.

use serde::{Deserialize, Serialize};

use crate::config::VaultConfig;
use crate::edit::{
    CreateNoteOptions, FrontmatterPatch, PatchField, apply_note_edits, apply_span_edits,
    create_note, rewrite_link_span,
};
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId, Span};
use crate::parse::extract_frontmatter;
use crate::store::VaultStore;

use super::dismissed;
use super::{audit_vault, issue_id as make_issue_id};

/// Outcome of one health repair action.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairReport {
    pub issue_id: String,
    pub action: String,
    pub changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<NoteId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
}

/// Repair one audit issue after verifying it still exists in the current vault state.
pub fn repair_issue(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    issue_id: &str,
    action: &str,
) -> Result<RepairReport, MicaError> {
    repair_issue_with_hash(store, index, config, issue_id, action, None)
}

/// Same as [`repair_issue`] with an optional expected content hash for CAS checks.
pub fn repair_issue_with_hash(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    issue_id: &str,
    action: &str,
    expected_hash: Option<&str>,
) -> Result<RepairReport, MicaError> {
    let _lock = store.lock_writes()?;
    index.sync(store)?;
    index.ensure_destructive_ready(store)?;
    let report = audit_vault(index, store)?;
    let normalized_action = action.trim().to_ascii_lowercase();

    if let Some(issue) = report
        .broken_links
        .iter()
        .find(|item| item.id == issue_id)
        .cloned()
    {
        return repair_broken(
            store,
            index,
            config,
            &issue.source_id,
            &issue.raw_target,
            issue.span,
            &normalized_action,
            issue_id,
            expected_hash,
        );
    }
    if let Some(issue) = report
        .ambiguous_links
        .iter()
        .find(|item| item.id == issue_id)
        .cloned()
    {
        return repair_ambiguous(
            store,
            index,
            &issue.source_id,
            &issue.raw_target,
            issue.span,
            &issue.candidates,
            &normalized_action,
            issue_id,
            expected_hash,
        );
    }
    if let Some(issue) = report
        .missing_assets
        .iter()
        .find(|item| item.id == issue_id)
        .cloned()
    {
        return repair_missing(
            store,
            index,
            config,
            &issue.source_id,
            &issue.target,
            issue.span,
            &normalized_action,
            issue_id,
            expected_hash,
        );
    }
    if let Some(issue) = report
        .orphan_issues
        .iter()
        .find(|item| item.id == issue_id)
        .cloned()
    {
        return repair_orphan(store, index, &issue.note_id, &normalized_action, issue_id);
    }
    Err(MicaError::InvalidOperation(format!(
        "audit issue not found or already resolved: {issue_id}"
    )))
}

fn check_expected_hash(
    store: &VaultStore,
    id: &NoteId,
    expected_hash: Option<&str>,
) -> Result<(), MicaError> {
    if let Some(expected) = expected_hash {
        let (_, current) = store.read_note(id)?;
        if !current.eq_ignore_ascii_case(expected.trim()) {
            return Err(MicaError::ContentHashMismatch { current });
        }
    }
    Ok(())
}

fn replace_and_write(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    span: Span,
    replacement: &str,
    expected_hash: Option<&str>,
) -> Result<Option<String>, MicaError> {
    check_expected_hash(store, id, expected_hash)?;
    let content = store.read_existing_note(id)?;
    if span.end > content.len()
        || !content.is_char_boundary(span.start)
        || !content.is_char_boundary(span.end)
    {
        return Err(MicaError::InvalidOperation(format!(
            "stale audit span {}..{} in {}",
            span.start,
            span.end,
            id.as_str()
        )));
    }
    let updated = apply_span_edits(&content, &[(span, replacement.to_owned())])?;
    store.write_note_atomic(id, &updated)?;
    Ok(index.sync(store).err().map(|err| err.to_string()))
}

fn repair_broken(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    source: &NoteId,
    raw_target: &str,
    span: Span,
    action: &str,
    issue_id: &str,
    expected_hash: Option<&str>,
) -> Result<RepairReport, MicaError> {
    match action {
        "remove-link" | "unlink" | "remove" | "strip-link" => {
            let content = store.read_existing_note(source)?;
            let slice = content
                .get(span.start..span.end)
                .ok_or_else(|| MicaError::InvalidOperation("stale broken-link span".to_owned()))?;
            if !slice.contains(raw_target) {
                return Err(MicaError::InvalidOperation(
                    "broken link no longer matches the source note".to_owned(),
                ));
            }
            let replacement = unlink_text(slice);
            let warning =
                replace_and_write(store, index, source, span, &replacement, expected_hash)?;
            Ok(RepairReport {
                issue_id: issue_id.to_owned(),
                action: "remove-link".to_owned(),
                changed: true,
                note_id: Some(source.clone()),
                index_warning: warning,
            })
        }
        "create-note" | "create" | "create-target" => {
            let raw = raw_target.trim().trim_start_matches('/');
            let path = if raw.to_ascii_lowercase().ends_with(".md") {
                raw.to_owned()
            } else {
                format!("{raw}.md")
            };
            let id = NoteId::new(path)?;
            let title = id.stem().to_owned();
            let options = CreateNoteOptions {
                title,
                path: Some(id),
                ..CreateNoteOptions::default()
            };
            let summary = create_note(store, index, config, &options)?;
            Ok(RepairReport {
                issue_id: issue_id.to_owned(),
                action: "create-note".to_owned(),
                changed: true,
                note_id: Some(summary.id),
                index_warning: None,
            })
        }
        other => Err(MicaError::InvalidOperation(format!(
            "unsupported action for broken link: {other}"
        ))),
    }
}

fn repair_ambiguous(
    store: &VaultStore,
    index: &mut VaultIndex,
    source: &NoteId,
    raw_target: &str,
    span: Span,
    candidates: &[NoteId],
    action: &str,
    issue_id: &str,
    expected_hash: Option<&str>,
) -> Result<RepairReport, MicaError> {
    if !matches!(
        action,
        "full-path" | "full-path-link" | "disambiguate" | "resolve"
    ) {
        return Err(MicaError::InvalidOperation(format!(
            "unsupported action for ambiguous link: {action}"
        )));
    }
    let Some(candidate) = candidates.first() else {
        return Err(MicaError::InvalidOperation(
            "ambiguous link has no candidates".to_owned(),
        ));
    };
    check_expected_hash(store, source, expected_hash)?;
    let content = store.read_existing_note(source)?;
    let slice = content
        .get(span.start..span.end)
        .ok_or_else(|| MicaError::InvalidOperation("stale ambiguous-link span".to_owned()))?;
    if !slice.contains(raw_target) {
        return Err(MicaError::InvalidOperation(
            "ambiguous link no longer matches the source note".to_owned(),
        ));
    }
    let kind = if slice.starts_with("[[") || slice.starts_with("![[") {
        LinkKind::Wiki
    } else {
        LinkKind::Markdown
    };
    let new_target = format!("/{}", candidate.as_str());
    let updated = rewrite_link_span(&content, span, kind, &new_target)?;
    store.write_note_atomic(source, &updated)?;
    let warning = index.sync(store).err().map(|err| err.to_string());
    Ok(RepairReport {
        issue_id: issue_id.to_owned(),
        action: "full-path".to_owned(),
        changed: true,
        note_id: Some(source.clone()),
        index_warning: warning,
    })
}

fn repair_missing(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    source: &NoteId,
    target: &str,
    span: Span,
    action: &str,
    issue_id: &str,
    expected_hash: Option<&str>,
) -> Result<RepairReport, MicaError> {
    if !matches!(
        action,
        "remove-reference" | "remove" | "remove-ref" | "remove-asset"
    ) {
        return Err(MicaError::InvalidOperation(format!(
            "unsupported action for missing asset: {action}"
        )));
    }
    let content = store.read_existing_note(source)?;
    let extraction = extract_frontmatter(&content);
    let is_cover = extraction.frontmatter.cover.as_deref() == Some(target)
        && extraction.frontmatter.span == Some(span);
    if is_cover {
        let patch = FrontmatterPatch {
            cover: PatchField::Delete,
            ..FrontmatterPatch::default()
        };
        let outcome = apply_note_edits(
            store,
            index,
            config,
            source,
            Some(&patch),
            None,
            None,
            expected_hash,
        )?;
        return Ok(RepairReport {
            issue_id: issue_id.to_owned(),
            action: "remove-reference".to_owned(),
            changed: true,
            note_id: Some(source.clone()),
            index_warning: outcome.index_warning,
        });
    }
    let slice = content
        .get(span.start..span.end)
        .ok_or_else(|| MicaError::InvalidOperation("stale missing-asset span".to_owned()))?;
    if !slice.contains(target) {
        return Err(MicaError::InvalidOperation(
            "missing asset reference no longer matches the source note".to_owned(),
        ));
    }
    let replacement = unlink_text(slice);
    let warning = replace_and_write(store, index, source, span, &replacement, expected_hash)?;
    Ok(RepairReport {
        issue_id: issue_id.to_owned(),
        action: "remove-reference".to_owned(),
        changed: true,
        note_id: Some(source.clone()),
        index_warning: warning,
    })
}

fn repair_orphan(
    store: &VaultStore,
    index: &VaultIndex,
    note_id: &NoteId,
    action: &str,
    issue_id: &str,
) -> Result<RepairReport, MicaError> {
    if !matches!(action, "dismiss" | "mark-dismissed" | "ignore") {
        return Err(MicaError::InvalidOperation(format!(
            "unsupported action for orphan note: {action}"
        )));
    }
    let note = index
        .get_note(note_id)
        .ok_or_else(|| MicaError::NoteNotFound(note_id.clone()))?;
    let expected_id = make_issue_id("orphan", note_id.as_str(), "");
    if expected_id != issue_id {
        return Err(MicaError::InvalidOperation(
            "orphan issue id does not match note".to_owned(),
        ));
    }
    dismissed::dismiss(store, issue_id, &note.content_hash)?;
    Ok(RepairReport {
        issue_id: issue_id.to_owned(),
        action: "dismiss".to_owned(),
        changed: true,
        note_id: Some(note_id.clone()),
        index_warning: None,
    })
}

fn unlink_text(slice: &str) -> String {
    let trimmed = slice.trim();
    if let Some(rest) = trimmed.strip_prefix("![[") {
        return wiki_display(rest.strip_suffix("]]").unwrap_or(rest));
    }
    if let Some(rest) = trimmed.strip_prefix("[[") {
        return wiki_display(rest.strip_suffix("]]").unwrap_or(rest));
    }
    if let Some(rest) = trimmed.strip_prefix("![")
        && let Some(end) = rest.find("](")
    {
        return rest[..end].to_owned();
    }
    if let Some(rest) = trimmed.strip_prefix('[')
        && let Some(end) = rest.find("](")
    {
        return rest[..end].to_owned();
    }
    String::new()
}

fn wiki_display(inner: &str) -> String {
    let without_heading = inner.split('|').next().unwrap_or(inner);
    if let Some((_, alias)) = inner.split_once('|') {
        return alias.trim().to_owned();
    }
    without_heading
        .split('#')
        .next()
        .unwrap_or(without_heading)
        .trim()
        .to_owned()
}
