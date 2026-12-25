//! Convert one unlinked mention span into a wiki link.

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{NoteId, Span};
use crate::parse::body::extract_plain_mention_ranges;
use crate::parse::extract_frontmatter;
use crate::query::mentions::str_eq_ignore_case;
use crate::query::{LinkMentionReport, NoteSummary};
use crate::resolve::strip_md_suffix;
use crate::store::{NoteWrite, VaultStore};

use super::body::apply_span_edits;
use super::index_warning;

/// Replace the mention at `span` in `source_id` with a wiki link to `target_id`.
pub fn link_mention(
    store: &VaultStore,
    index: &mut VaultIndex,
    target_id: &NoteId,
    source_id: &NoteId,
    span: Span,
) -> Result<LinkMentionReport, MicaError> {
    let _lock = store.lock_writes()?;
    index.sync(store)?;
    let target = index
        .get_note(target_id)
        .ok_or_else(|| MicaError::NoteNotFound(target_id.clone()))?;
    let target_summary = target.summary.clone();
    if index.get_note(source_id).is_none() {
        return Err(MicaError::NoteNotFound(source_id.clone()));
    }
    if target_id == source_id {
        return Err(MicaError::InvalidOperation(
            "source and target notes must differ".to_string(),
        ));
    }

    let content = store.read_note(source_id)?.0;
    if span.start > span.end
        || span.end > content.len()
        || !content.is_char_boundary(span.start)
        || !content.is_char_boundary(span.end)
    {
        return Err(MicaError::InvalidOperation(
            "mention span no longer matches target note".to_string(),
        ));
    }
    let extraction = extract_frontmatter(&content);
    let ranges = extract_plain_mention_ranges(extraction.body, extraction.body_offset);
    let in_safe_range = ranges
        .iter()
        .any(|range| range.start <= span.start && span.end <= range.end);
    if !in_safe_range {
        return Err(MicaError::InvalidOperation(
            "mention span no longer matches target note".to_string(),
        ));
    }
    let matched_text = &content[span.start..span.end];
    if !matches_target(&target_summary, matched_text) {
        return Err(MicaError::InvalidOperation(
            "mention span no longer matches target note".to_string(),
        ));
    }

    let wiki_dest = wiki_destination(index, target_id);
    let replacement = if matched_text.eq_ignore_ascii_case(&wiki_dest) {
        format!("[[{wiki_dest}]]")
    } else {
        format!("[[{wiki_dest}|{matched_text}]]")
    };
    let updated = apply_span_edits(&content, &[(span, replacement.clone())])?;
    store.commit_transaction(
        None,
        vec![NoteWrite {
            id: source_id.clone(),
            content: updated,
            create_only: false,
            expected_hash: Some(VaultStore::hash_content(&content)),
        }],
    )?;
    let index_warning = index
        .upsert_note(store, source_id)
        .err()
        .map(|err| index_warning(&err));
    Ok(LinkMentionReport {
        source_id: source_id.clone(),
        target_id: target_id.clone(),
        replacement,
        span,
        index_warning,
    })
}

fn matches_target(summary: &NoteSummary, text: &str) -> bool {
    std::iter::once(&summary.title)
        .chain(summary.aliases.iter())
        .any(|candidate| str_eq_ignore_case(candidate.trim(), text))
}

/// Use the stem when unique vault-wide, otherwise the full vault-relative path.
fn wiki_destination(index: &VaultIndex, target_id: &NoteId) -> String {
    let stem = target_id.stem();
    let stem_count = index
        .notes()
        .keys()
        .filter(|id| id.stem().eq_ignore_ascii_case(stem))
        .count();
    if stem_count <= 1 {
        stem.to_string()
    } else {
        strip_md_suffix(target_id.as_str()).to_string()
    }
}
