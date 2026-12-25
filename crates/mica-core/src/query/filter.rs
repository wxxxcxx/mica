//! Filtering, sorting and pagination for note queries.

use std::borrow::Cow;
use std::cmp::Ordering;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{NoteRecord, NoteSummary};

/// Predicate evaluated against a note's frontmatter view.
///
/// Standard keys `title`, `created`, `updated`, `cover` and `icon` are always
/// resolved from the note summary; every other key is looked up in
/// `NoteSummary::extra`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FrontmatterPredicate {
    KeyExists(String),
    Equals { key: String, value: Value },
    Contains { key: String, needle: String },
}

/// Sort order applied after filtering.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum NoteSort {
    #[default]
    PathAsc,
    TitleAsc,
    UpdatedDesc,
    CreatedDesc,
}

/// Composable structured filter over indexed notes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteFilter {
    pub tags_all: Vec<String>,
    pub tags_any: Vec<String>,
    pub tags_none: Vec<String>,
    pub path_prefix: Option<String>,
    pub frontmatter: Vec<FrontmatterPredicate>,
    pub favorite: Option<bool>,
    pub has_tasks: Option<bool>,
    pub has_unchecked_tasks: Option<bool>,
    pub created_after: Option<String>,
    pub created_before: Option<String>,
    pub updated_after: Option<String>,
    pub updated_before: Option<String>,
    pub sort: NoteSort,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

impl NoteFilter {
    /// Whether `record` satisfies every active filter condition.
    pub(crate) fn matches(&self, record: &NoteRecord) -> bool {
        let summary = &record.summary;
        if !self.tags_all.iter().all(|tag| summary.tags.contains(tag)) {
            return false;
        }
        if !self.tags_any.is_empty() && !self.tags_any.iter().any(|tag| summary.tags.contains(tag))
        {
            return false;
        }
        if self.tags_none.iter().any(|tag| summary.tags.contains(tag)) {
            return false;
        }
        if let Some(prefix) = &self.path_prefix {
            let prefix = prefix.trim_start_matches('/');
            if !prefix.is_empty() && !summary.id.as_str().starts_with(prefix) {
                return false;
            }
        }
        if !self
            .frontmatter
            .iter()
            .all(|predicate| matches_frontmatter(summary, predicate))
        {
            return false;
        }
        if let Some(expected) = self.favorite
            && summary.favorite != expected
        {
            return false;
        }
        if let Some(expected) = self.has_tasks
            && (record.task_total > 0) != expected
        {
            return false;
        }
        if let Some(expected) = self.has_unchecked_tasks
            && (record.task_unchecked > 0) != expected
        {
            return false;
        }
        if !in_range(&summary.created, &self.created_after, &self.created_before) {
            return false;
        }
        if !in_range(&summary.updated, &self.updated_after, &self.updated_before) {
            return false;
        }
        true
    }

    /// Sort records in place according to `self.sort`.
    pub(crate) fn sort_records(&self, records: &mut [NoteRecord]) {
        records.sort_by(|left, right| compare(left, right, self.sort));
    }

    /// Apply `offset` then `limit` after filtering and sorting.
    pub(crate) fn paginate(&self, records: Vec<NoteRecord>) -> Vec<NoteRecord> {
        let skipped = records.into_iter().skip(self.offset.unwrap_or(0));
        match self.limit {
            Some(limit) => skipped.take(limit).collect(),
            None => skipped.collect(),
        }
    }
}

fn compare(left: &NoteRecord, right: &NoteRecord, sort: NoteSort) -> Ordering {
    let left_id = left.summary.id.as_str();
    let right_id = right.summary.id.as_str();
    match sort {
        NoteSort::PathAsc => left_id.cmp(right_id),
        NoteSort::TitleAsc => left
            .summary
            .title
            .to_lowercase()
            .cmp(&right.summary.title.to_lowercase())
            .then_with(|| left_id.cmp(right_id)),
        NoteSort::UpdatedDesc => desc_option(
            left.summary.updated.as_deref(),
            right.summary.updated.as_deref(),
        )
        .then_with(|| left_id.cmp(right_id)),
        NoteSort::CreatedDesc => desc_option(
            left.summary.created.as_deref(),
            right.summary.created.as_deref(),
        )
        .then_with(|| left_id.cmp(right_id)),
    }
}

fn desc_option(left: Option<&str>, right: Option<&str>) -> Ordering {
    match (left, right) {
        (Some(a), Some(b)) => b.cmp(a),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn matches_frontmatter(summary: &NoteSummary, predicate: &FrontmatterPredicate) -> bool {
    match predicate {
        FrontmatterPredicate::KeyExists(key) => {
            lookup(summary, key).is_some_and(|value| !value.is_null())
        }
        FrontmatterPredicate::Equals { key, value } => {
            lookup(summary, key).is_some_and(|actual| actual.as_ref() == value)
        }
        FrontmatterPredicate::Contains { key, needle } => {
            let Some(value) = lookup(summary, key) else {
                return false;
            };
            contains_value(&value, needle)
        }
    }
}

fn lookup<'a>(summary: &'a NoteSummary, key: &str) -> Option<Cow<'a, Value>> {
    match key {
        "title" => Some(Cow::Owned(Value::String(summary.title.clone()))),
        "created" => Some(Cow::Owned(option_string(&summary.created))),
        "updated" => Some(Cow::Owned(option_string(&summary.updated))),
        "cover" => Some(Cow::Owned(option_string(&summary.cover))),
        "icon" => Some(Cow::Owned(option_string(&summary.icon))),
        "favorite" => Some(Cow::Owned(Value::Bool(summary.favorite))),
        other => summary.extra.get(other).map(Cow::Borrowed),
    }
}

fn option_string(value: &Option<String>) -> Value {
    match value {
        Some(text) => Value::String(text.clone()),
        None => Value::Null,
    }
}

fn contains_value(value: &Value, needle: &str) -> bool {
    let needle_lower = needle.to_lowercase();
    match value {
        Value::Array(items) => items
            .iter()
            .any(|item| leaf_contains(item, needle, &needle_lower)),
        Value::Null => false,
        other => leaf_contains(other, needle, &needle_lower),
    }
}

fn leaf_contains(value: &Value, needle: &str, needle_lower: &str) -> bool {
    if let Value::String(text) = value {
        text.to_lowercase().contains(needle_lower)
    } else {
        value.to_string().to_lowercase().contains(needle_lower)
            || value == &Value::String(needle.to_owned())
    }
}

/// Compare ISO dates, treating a date-only bound as inclusive of that whole day.
fn compare_bound(value: &str, bound: &str) -> Ordering {
    if bound.len() == 10 && value.len() > 10 && value.starts_with(bound) {
        return Ordering::Equal;
    }
    value.cmp(bound)
}

/// Notes without a timestamp never match a date-range bound.
fn in_range(value: &Option<String>, after: &Option<String>, before: &Option<String>) -> bool {
    let Some(value) = value else {
        return after.is_none() && before.is_none();
    };
    if after
        .as_ref()
        .is_some_and(|bound| compare_bound(value, bound) == Ordering::Less)
    {
        return false;
    }
    if before
        .as_ref()
        .is_some_and(|bound| compare_bound(value, bound) == Ordering::Greater)
    {
        return false;
    }
    true
}
