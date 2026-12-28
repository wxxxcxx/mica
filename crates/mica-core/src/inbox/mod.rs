//! Inbox quick capture, date-grouped listing and promotion into the vault.

use std::collections::BTreeMap;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::config::{DEFAULT_INBOX_DIRECTORY, LEGACY_INBOX_DIRECTORY, VaultConfig};
use crate::edit::{
    CreateNoteOptions, FrontmatterPatch, MoveReport, create_note, move_entry,
    rename_note_with_patch,
};
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::resolve::strip_md_suffix;
use crate::store::{VaultStore, system_time_to_iso8601};

/// Default vault folder holding captured inbox notes (configurable via
/// `[inbox] directory`; this constant is only the default).
pub const INBOX_DIRECTORY: &str = DEFAULT_INBOX_DIRECTORY;

/// Default archive subfolder under the inbox directory.
pub const INBOX_ARCHIVE_DIRECTORY: &str = "Inbox/archive";

fn inbox_directory(config: &VaultConfig) -> String {
    config.inbox.normalized_directory()
}

fn inbox_archive_directory(config: &VaultConfig) -> String {
    format!("{}/archive", inbox_directory(config))
}

const MAX_TITLE_CHARS: usize = 80;
const MAX_COLLISION_ATTEMPTS: u32 = 1_000_000;

/// Request body for capturing a new inbox note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InboxCaptureRequest {
    pub text: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

/// One captured inbox note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxItem {
    pub id: String,
    pub path: NoteId,
    pub title: String,
    pub created: String,
    pub tags: Vec<String>,
    /// Plain-text body excerpt for inbox cards.
    #[serde(default)]
    pub excerpt: String,
    /// Note icon (frontmatter `icon`), shown on inbox cards.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Inbox items sharing one calendar date, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxDateGroup {
    pub date: String,
    pub items: Vec<InboxItem>,
}

/// Request body for promoting an inbox note into the vault.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InboxPromoteRequest {
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

/// Outcome of promoting an inbox note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxPromoteReport {
    pub from: NoteId,
    pub to: NoteId,
    pub registered_alias: String,
    pub rewritten_links: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_warning: Option<String>,
}

/// Capture a new inbox note stamped with the current time.
pub fn capture_inbox_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    req: &InboxCaptureRequest,
) -> Result<InboxItem, MicaError> {
    capture_inbox_note_at(store, index, config, req, SystemTime::now())
}

/// Capture a new inbox note using an explicit timestamp.
pub fn capture_inbox_note_at(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    req: &InboxCaptureRequest,
    now: SystemTime,
) -> Result<InboxItem, MicaError> {
    let _lock = store.lock_writes()?;
    if req.text.trim().is_empty() {
        return Err(MicaError::InvalidOperation(
            "inbox capture text must not be empty".to_string(),
        ));
    }
    let created = system_time_to_iso8601(now);
    let stamp = inbox_stamp(now, &config.timezone)?;
    let title = capture_title(req, &stamp);
    let mut suffix = 1u32;
    loop {
        let stem = if suffix == 1 {
            stamp.clone()
        } else {
            format!("{stamp}-{suffix}")
        };
        let note_id = NoteId::new(format!("{}/{stem}.md", inbox_directory(config)))?;
        let options = CreateNoteOptions {
            title: title.clone(),
            path: Some(note_id.clone()),
            tags: req.tags.clone(),
            body: Some(req.text.clone()),
            date: Some(created.clone()),
            ..Default::default()
        };
        match create_note(store, index, config, &options) {
            Ok(summary) => {
                return Ok(InboxItem {
                    id: stem,
                    path: note_id,
                    title: summary.title,
                    created: summary.created.unwrap_or(created),
                    tags: summary.tags,
                    excerpt: summary.excerpt,
                    icon: summary.icon,
                });
            }
            Err(MicaError::NoteAlreadyExists(_)) => {
                if suffix >= MAX_COLLISION_ATTEMPTS {
                    return Err(MicaError::InvalidOperation(format!(
                        "too many inbox notes for timestamp {stamp}"
                    )));
                }
                suffix += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

fn inbox_stamp(now: SystemTime, timezone: &str) -> Result<String, MicaError> {
    let offset = crate::timezone::timezone_offset_minutes(timezone, now)?;
    let dt = crate::templates::TemplateDateTime::from_system_time_offset(now, offset);
    Ok(format!(
        "{:04}-{:02}-{:02}-{:02}{:02}",
        dt.year, dt.month, dt.day, dt.hour, dt.minute
    ))
}

fn capture_title(req: &InboxCaptureRequest, stamp: &str) -> String {
    if let Some(title) = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        return title.to_owned();
    }
    let first_line = req
        .text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let stripped = first_line.trim_start_matches('#').trim();
    let truncated: String = stripped.chars().take(MAX_TITLE_CHARS).collect();
    if truncated.is_empty() {
        stamp.to_owned()
    } else {
        truncated
    }
}

/// Group active inbox notes by vault-time-zone calendar date, newest first.
pub fn list_inbox_groups(index: &VaultIndex) -> Vec<InboxDateGroup> {
    let config = VaultConfig::default();
    list_inbox_groups_with_config(index, &config)
}

/// Group active inbox notes by calendar date in the configured vault time zone.
pub fn list_inbox_groups_with_config(
    index: &VaultIndex,
    config: &VaultConfig,
) -> Vec<InboxDateGroup> {
    list_inbox_groups_in(index, &inbox_directory(config), &config.timezone)
}

/// Group archived inbox notes by calendar date in the default vault time zone.
pub fn list_archived_inbox_groups(index: &VaultIndex) -> Vec<InboxDateGroup> {
    let config = VaultConfig::default();
    list_archived_inbox_groups_with_config(index, &config)
}

/// Group archived inbox notes by calendar date in the configured vault time zone.
pub fn list_archived_inbox_groups_with_config(
    index: &VaultIndex,
    config: &VaultConfig,
) -> Vec<InboxDateGroup> {
    list_inbox_groups_in(index, &inbox_archive_directory(config), &config.timezone)
}

fn list_inbox_groups_in(index: &VaultIndex, folder: &str, timezone: &str) -> Vec<InboxDateGroup> {
    let mut groups: BTreeMap<String, Vec<InboxItem>> = BTreeMap::new();
    for note in index.notes().values() {
        let summary = &note.summary;
        if summary.id.parent_dir() != folder {
            continue;
        }
        let created = summary
            .created
            .clone()
            .or_else(|| summary.updated.clone())
            .unwrap_or_default();
        let date = crate::timezone::local_date_in_timezone(&created, timezone)
            .or_else(|| created.get(..10).map(str::to_owned))
            .unwrap_or_else(|| "unknown".to_string());
        let item = InboxItem {
            id: summary.id.stem().to_owned(),
            path: summary.id.clone(),
            title: summary.title.clone(),
            created,
            tags: summary.tags.clone(),
            excerpt: summary.excerpt.clone(),
            icon: summary.icon.clone(),
        };
        groups.entry(date).or_default().push(item);
    }
    groups
        .into_iter()
        .rev()
        .map(|(date, mut items)| {
            items.sort_by(|left, right| {
                right
                    .created
                    .cmp(&left.created)
                    .then_with(|| right.id.cmp(&left.id))
            });
            InboxDateGroup { date, items }
        })
        .collect()
}

/// Move an inbox note out of the inbox directory, keeping its timestamp filename and registering
/// the timestamp as an alias while rewriting links.
pub fn promote_inbox_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    config: &VaultConfig,
    raw_id: &str,
    req: &InboxPromoteRequest,
) -> Result<InboxPromoteReport, MicaError> {
    let _lock = store.lock_writes()?;
    let directory = inbox_directory(config);
    let stem = normalize_inbox_stem(raw_id, &directory)?;
    let from = NoteId::new(format!("{directory}/{stem}.md"))?;
    let folder = req
        .folder
        .as_deref()
        .map(str::trim)
        .filter(|folder| !folder.is_empty());
    let to = match folder {
        Some(raw_folder) => {
            let (normalized, _abs) = store.resolve_folder_path(raw_folder)?;
            if normalized.eq_ignore_ascii_case(&directory)
                || normalized
                    .to_ascii_lowercase()
                    .starts_with(&format!("{}/", directory.to_ascii_lowercase()))
            {
                return Err(MicaError::InvalidOperation(format!(
                    "cannot promote into `{normalized}`"
                )));
            }
            NoteId::new(format!("{normalized}/{stem}.md"))?
        }
        None => NoteId::new(format!("{stem}.md"))?,
    };
    let patch = FrontmatterPatch {
        title: req.title.clone(),
        add_aliases: vec![stem.clone()],
        ..Default::default()
    };
    let report = rename_note_with_patch(store, index, &from, &to, Some((config, &patch)))?;
    Ok(InboxPromoteReport {
        from,
        to,
        registered_alias: stem,
        rewritten_links: report.rewritten_links,
        index_warning: report.index_warning,
    })
}

/// Move an active inbox capture into `<inbox>/archive/`, keeping its timestamp filename.
pub fn archive_inbox_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    raw_id: &str,
) -> Result<MoveReport, MicaError> {
    let directory = store.inbox_directory().to_owned();
    let stem = normalize_inbox_stem(raw_id, &directory)?;
    let from = NoteId::new(format!("{directory}/{stem}.md"))?;
    move_entry(
        store,
        index,
        from.as_str(),
        &format!("{directory}/archive/"),
    )
}

/// Move an archived inbox capture back into the inbox directory, keeping its timestamp filename.
pub fn unarchive_inbox_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    raw_id: &str,
) -> Result<MoveReport, MicaError> {
    let directory = store.inbox_directory().to_owned();
    let stem = normalize_archived_inbox_stem(raw_id, &directory)?;
    let from = NoteId::new(format!("{directory}/archive/{stem}.md"))?;
    move_entry(store, index, from.as_str(), &format!("{directory}/"))
}

fn normalize_archived_inbox_stem(raw_id: &str, directory: &str) -> Result<String, MicaError> {
    let trimmed = raw_id.trim().replace('\\', "/");
    let without_archive = strip_archive_prefix(&trimmed, directory);
    let without_inbox = strip_inbox_prefix(without_archive, directory);
    let stem = strip_md_suffix(without_inbox);
    let valid = !without_inbox.contains('/') && !stem.is_empty() && stem != "." && stem != "..";
    if !valid {
        return Err(MicaError::InvalidOperation(format!(
            "invalid inbox id: {raw_id}"
        )));
    }
    Ok(stem.to_owned())
}

fn strip_archive_prefix<'a>(raw: &'a str, directory: &str) -> &'a str {
    let archive = format!("{directory}/archive");
    let legacy_archive = format!("{LEGACY_INBOX_DIRECTORY}/archive");
    strip_prefix_case_insensitive(raw, &archive)
        .or_else(|| strip_prefix_case_insensitive(raw, &legacy_archive))
        .unwrap_or(raw)
}

fn strip_prefix_case_insensitive<'a>(raw: &'a str, prefix: &str) -> Option<&'a str> {
    let boundary = prefix.len();
    if raw.len() > boundary
        && raw.is_char_boundary(boundary)
        && raw[..boundary].eq_ignore_ascii_case(prefix)
        && raw[boundary..].starts_with('/')
    {
        Some(&raw[boundary + 1..])
    } else {
        None
    }
}

fn normalize_inbox_stem(raw_id: &str, directory: &str) -> Result<String, MicaError> {
    let trimmed = raw_id.trim().replace('\\', "/");
    let without_prefix = strip_inbox_prefix(&trimmed, directory);
    let stem = strip_md_suffix(without_prefix);
    let valid = !without_prefix.contains('/') && !stem.is_empty() && stem != "." && stem != "..";
    if !valid {
        return Err(MicaError::InvalidOperation(format!(
            "invalid inbox id: {raw_id}"
        )));
    }
    Ok(stem.to_owned())
}

fn strip_inbox_prefix<'a>(raw: &'a str, directory: &str) -> &'a str {
    // Accept the configured directory and the legacy `inbox/` prefix.
    strip_prefix_case_insensitive(raw, directory)
        .or_else(|| strip_prefix_case_insensitive(raw, LEGACY_INBOX_DIRECTORY))
        .unwrap_or(raw)
}
