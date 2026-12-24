//! Attachment management: scanning, reference ownership, orphan detection, safe storage
//! and protected deletion.

mod cleanup;
mod refs;

pub use cleanup::cleanup_orphan_attachments;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

use crate::config::{VaultConfig, validate_attachments_dir};
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::{VaultStore, has_ignored_segment, system_time_to_iso8601};

use refs::{build_ref_map, relative_slash_path};

const MAX_COLLISION_ATTEMPTS: u32 = 10_000;

/// Metadata about one stored attachment and the notes referencing it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentInfo {
    pub path: String,
    pub size: u64,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
    pub referenced_by: Vec<NoteId>,
    pub is_orphan: bool,
}

/// Result of saving an uploaded attachment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentUploadReport {
    pub path: String,
    pub filename: String,
    pub size: u64,
}

/// Response for single or multi-file uploads; `files` is present only for batches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentUploadResponse {
    #[serde(flatten)]
    pub first: AttachmentUploadReport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<AttachmentUploadReport>>,
}

impl AttachmentUploadResponse {
    pub fn from_reports(reports: Vec<AttachmentUploadReport>) -> Result<Self, MicaError> {
        let mut iter = reports.into_iter();
        let first = iter
            .next()
            .ok_or_else(|| MicaError::InvalidOperation("no files were uploaded".to_owned()))?;
        let rest: Vec<AttachmentUploadReport> = iter.collect();
        let files = if rest.is_empty() {
            None
        } else {
            let mut all = vec![first.clone()];
            all.extend(rest);
            Some(all)
        };
        Ok(Self { first, files })
    }
}

/// Result of deleting all orphan attachments in one call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentCleanupReport {
    pub removed: Vec<String>,
    pub removed_count: usize,
    pub freed_bytes: u64,
}

/// Result of deleting an attachment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentDeleteReport {
    pub path: String,
    pub deleted: bool,
}

/// Structured conflict payload returned when deleting a referenced attachment without force.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentInUseError {
    pub path: String,
    pub referenced_by: Vec<NoteId>,
    pub message: String,
}

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

/// Validate an attachments directory and return it normalized (no trailing slash).
fn normalized_attachments_dir(config: &VaultConfig) -> Result<String, MicaError> {
    validate_attachments_dir(&config.attachments.dir)?;
    let normalized = config
        .attachments
        .dir
        .trim()
        .trim_end_matches('/')
        .to_owned();
    if normalized.is_empty() {
        return Err(MicaError::InvalidOperation(
            "attachments.dir must not be empty".to_owned(),
        ));
    }
    Ok(normalized)
}

/// Validate a vault-relative path, rejecting traversal, absolute and hidden segments.
fn validate_rel_path(rel_path: &str) -> Result<&Path, MicaError> {
    let rel = Path::new(rel_path);
    if rel_path.trim().is_empty() || rel.components().next().is_none() {
        return Err(MicaError::InvalidOperation(
            "attachment path must not be empty".to_owned(),
        ));
    }
    let unsafe_component = rel.components().any(|component| {
        matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    });
    if unsafe_component {
        return Err(MicaError::InvalidOperation(format!(
            "attachment path contains an unsafe component: {rel_path}"
        )));
    }
    if has_ignored_segment(rel) {
        return Err(MicaError::InvalidOperation(format!(
            "attachment path targets a hidden or ignored path: {rel_path}"
        )));
    }
    Ok(rel)
}

/// Map a content type to a file extension for unnamed paste uploads.
fn extension_for_content_type(content_type: Option<&str>) -> &'static str {
    let base = content_type
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "application/pdf" => "pdf",
        _ => "bin",
    }
}

/// Derive a `YYYYMMDD-HHMMSS` slug from the current wall clock.
fn timestamp_slug(now: SystemTime) -> String {
    let iso = system_time_to_iso8601(now);
    let digits: String = iso.chars().filter(char::is_ascii_digit).collect();
    if digits.len() >= 14 {
        format!("{}-{}", &digits[..8], &digits[8..14])
    } else {
        digits
    }
}

/// Clean an uploaded filename: strip path segments, control chars and leading dots.
fn sanitize_filename(original: Option<&str>, content_type: Option<&str>) -> String {
    let cleaned = original
        .map(|raw| {
            let segment = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
            let filtered: String = segment.chars().filter(|c| !c.is_control()).collect();
            let trimmed = filtered.trim().trim_start_matches('.').trim();
            trimmed.to_owned()
        })
        .unwrap_or_default();
    if !cleaned.is_empty() {
        return cleaned;
    }
    let extension = extension_for_content_type(content_type);
    format!("paste-{}.{extension}", timestamp_slug(SystemTime::now()))
}

/// Split a filename into stem and optional non-empty extension.
fn split_name(name: &str) -> (String, Option<String>) {
    match name.rfind('.') {
        Some(index) if index > 0 && index + 1 < name.len() => {
            (name[..index].to_owned(), Some(name[index + 1..].to_owned()))
        }
        _ => (name.to_owned(), None),
    }
}

/// Build the candidate filename for a collision attempt (1-based).
fn candidate_name(stem: &str, extension: Option<&str>, attempt: u32) -> String {
    let base = if attempt <= 1 {
        stem.to_owned()
    } else {
        format!("{stem}-{attempt}")
    };
    match extension {
        Some(extension) => format!("{base}.{extension}"),
        None => base,
    }
}

/// Save uploaded bytes under `<attachments.dir>`, preserving the original filename and
/// adding `-2`, `-3`, ... suffixes on name collisions.
pub fn save_attachment(
    store: &VaultStore,
    config: &VaultConfig,
    original_filename: Option<&str>,
    content_type: Option<&str>,
    bytes: &[u8],
) -> Result<AttachmentUploadReport, MicaError> {
    let _lock = store.lock_writes()?;
    let dir = normalized_attachments_dir(config)?;
    let root = store.root();
    let (_, target_dir) = store.resolve_folder_path(&dir)?;
    fs::create_dir_all(&target_dir).map_err(|source| io_error(&target_dir, source))?;
    let canonical_dir =
        fs::canonicalize(&target_dir).map_err(|source| io_error(&target_dir, source))?;
    if !canonical_dir.starts_with(root) {
        return Err(MicaError::PathOutsideVault(canonical_dir));
    }
    let is_paste = original_filename.map(str::trim).is_none_or(str::is_empty);
    if is_paste && !config.attachments.paste_image {
        return Err(MicaError::InvalidOperation(
            "pasted image saving is disabled (attachments.paste_image=false)".to_owned(),
        ));
    }
    let filename = sanitize_filename(original_filename, content_type);
    let (stem, extension) = split_name(&filename);

    let mut temp =
        NamedTempFile::new_in(&canonical_dir).map_err(|source| io_error(&canonical_dir, source))?;
    temp.write_all(bytes)
        .map_err(|source| io_error(temp.path(), source))?;
    temp.flush()
        .map_err(|source| io_error(temp.path(), source))?;

    let mut attempt = 1u32;
    loop {
        if attempt > MAX_COLLISION_ATTEMPTS {
            return Err(MicaError::InvalidOperation(format!(
                "too many filename collisions for {filename}"
            )));
        }
        let name = candidate_name(&stem, extension.as_deref(), attempt);
        let dest = canonical_dir.join(&name);
        match temp.persist_noclobber(&dest) {
            Ok(_) => {
                let rel = relative_slash_path(root, &dest).ok_or_else(|| {
                    MicaError::InvalidOperation(format!(
                        "attachment escaped vault root: {}",
                        dest.display()
                    ))
                })?;
                return Ok(AttachmentUploadReport {
                    path: rel,
                    filename: name,
                    size: bytes.len() as u64,
                });
            }
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = err.file;
                attempt += 1;
            }
            Err(err) => return Err(io_error(&dest, err.error)),
        }
    }
}

/// Recursively collect regular files under `dir`, skipping hidden/ignored segments.
fn collect_files(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), MicaError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => return Err(io_error(dir, source)),
    };
    for entry in entries {
        let entry = entry.map_err(|source| io_error(dir, source))?;
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        if has_ignored_segment(rel) {
            continue;
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(source) => return Err(io_error(&path, source)),
        };
        let file_type = meta.file_type();
        if file_type.is_dir() {
            collect_files(root, &path, out)?;
        } else if file_type.is_file() {
            out.push(path);
        }
    }
    Ok(())
}

fn attachment_kind(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" => "image".to_owned(),
        "pdf" | "doc" | "docx" | "txt" | "md" | "csv" | "xls" | "xlsx" | "ppt" | "pptx" => {
            "document".to_owned()
        }
        "json" | "yaml" | "yml" | "toml" | "xml" | "sql" | "bin" => "data".to_owned(),
        _ => "other".to_owned(),
    }
}

/// List all managed attachments with their reverse references and orphan flags.
pub fn list_attachments(
    store: &VaultStore,
    index: &VaultIndex,
    config: &VaultConfig,
) -> Result<Vec<AttachmentInfo>, MicaError> {
    let dir = normalized_attachments_dir(config)?;
    let root = store.root();
    let base = root.join(&dir);
    if !base.is_dir() {
        return Ok(Vec::new());
    }
    let canonical_base = fs::canonicalize(&base).map_err(|source| io_error(&base, source))?;
    if !canonical_base.starts_with(root) {
        return Err(MicaError::PathOutsideVault(canonical_base));
    }
    let ref_map = build_ref_map(store, index)?;
    let mut files = Vec::new();
    collect_files(root, &canonical_base, &mut files)?;
    let mut items = Vec::with_capacity(files.len());
    for path in files {
        let Some(rel) = relative_slash_path(root, &path) else {
            continue;
        };
        let meta = fs::metadata(&path).map_err(|source| io_error(&path, source))?;
        let referenced_by: Vec<NoteId> = ref_map
            .get(&rel)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        let modified = meta.modified().ok().map(system_time_to_iso8601);
        items.push(AttachmentInfo {
            path: rel.clone(),
            size: meta.len(),
            kind: attachment_kind(&path),
            modified,
            is_orphan: referenced_by.is_empty(),
            referenced_by,
        });
    }
    items.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(items)
}

/// List only attachments not referenced by any indexed note.
pub fn list_orphan_attachments(
    store: &VaultStore,
    index: &VaultIndex,
    config: &VaultConfig,
) -> Result<Vec<AttachmentInfo>, MicaError> {
    let mut items = list_attachments(store, index, config)?;
    items.retain(|item| item.is_orphan);
    Ok(items)
}

/// Read raw bytes of a managed attachment inside `attachments.dir`.
pub fn read_asset_bytes(
    store: &VaultStore,
    config: &VaultConfig,
    rel_path: &str,
) -> Result<Vec<u8>, MicaError> {
    let dir = normalized_attachments_dir(config)?;
    let rel = validate_rel_path(rel_path)?;
    let within_dir = rel_path == dir
        || rel_path
            .strip_prefix(&dir)
            .is_some_and(|rest| rest.starts_with('/'));
    if !within_dir {
        return Err(MicaError::InvalidOperation(format!(
            "asset path is outside attachments.dir `{dir}`: {rel_path}"
        )));
    }
    let root = store.root();
    let abs = root.join(rel);
    let canonical = match fs::canonicalize(&abs) {
        Ok(canonical) => canonical,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
        }
        Err(source) => return Err(io_error(&abs, source)),
    };
    if !canonical.starts_with(root) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    let base = root.join(&dir);
    let canonical_base = fs::canonicalize(&base).map_err(|source| io_error(&base, source))?;
    if !canonical.starts_with(&canonical_base) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    if !canonical.is_file() {
        return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
    }
    fs::read(&canonical).map_err(|source| io_error(&canonical, source))
}

/// Delete an attachment, refusing to remove referenced files unless `force` is set.
pub fn delete_attachment(
    store: &VaultStore,
    index: &VaultIndex,
    config: &VaultConfig,
    rel_path: &str,
    force: bool,
) -> Result<AttachmentDeleteReport, MicaError> {
    let _lock = store.lock_writes()?;
    let dir = normalized_attachments_dir(config)?;
    let rel = validate_rel_path(rel_path)?;
    let within_dir = rel_path == dir
        || rel_path
            .strip_prefix(&dir)
            .is_some_and(|rest| rest.starts_with('/'));
    if !within_dir {
        return Err(MicaError::InvalidOperation(format!(
            "attachment path is outside attachments.dir `{dir}`: {rel_path}"
        )));
    }
    let root = store.root();
    let abs = root.join(rel);
    let canonical = match fs::canonicalize(&abs) {
        Ok(canonical) => canonical,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
        }
        Err(source) => return Err(io_error(&abs, source)),
    };
    if !canonical.starts_with(root) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    let base = root.join(&dir);
    if let Ok(canonical_base) = fs::canonicalize(&base)
        && !canonical.starts_with(&canonical_base)
    {
        return Err(MicaError::InvalidOperation(format!(
            "attachment path resolves outside attachments.dir: {rel_path}"
        )));
    }
    if !canonical.is_file() {
        return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
    }
    let canonical_rel =
        relative_slash_path(root, &canonical).unwrap_or_else(|| rel_path.to_owned());
    let ref_map: BTreeMap<String, BTreeSet<NoteId>> = build_ref_map(store, index)?;
    let referenced_by: Vec<NoteId> = ref_map
        .get(&canonical_rel)
        .map(|set| set.iter().cloned().collect())
        .unwrap_or_default();
    if !force && !referenced_by.is_empty() {
        return Err(MicaError::AttachmentInUse {
            path: canonical_rel,
            referenced_by,
        });
    }
    fs::remove_file(&canonical).map_err(|source| io_error(&canonical, source))?;
    Ok(AttachmentDeleteReport {
        path: canonical_rel,
        deleted: true,
    })
}
