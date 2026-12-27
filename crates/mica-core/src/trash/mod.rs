//! Soft-delete trash: move notes or folders under `.mica/trash/<id>/` and restore or purge them.

use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;

use crate::error::MicaError;
use crate::index::plaintext::extract_plain_text;
use crate::index::{FileDiagnostic, VaultIndex};
use crate::internal::internal_path;
use crate::model::NoteId;
use crate::parse::extract_frontmatter;
use crate::store::{VaultStore, system_time_to_iso8601};

const META_FILE: &str = "meta.json";
const CONTENT_NAME: &str = "content";
const MAX_ID_ATTEMPTS: u32 = 1_000_000;

/// Kind of item stored in the trash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrashItemKind {
    Note,
    Folder,
}

/// Metadata describing one soft-deleted trash entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashEntry {
    pub id: String,
    pub original_path: String,
    pub kind: TrashItemKind,
    pub deleted_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Short content preview for list surfaces. Derived at list time
    /// from the trashed content, never persisted in `meta.json`
    /// (absent there, so old metadata stays readable).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// Result of moving a note into the trash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashDeleteReport {
    pub entry: TrashEntry,
    pub backlink_count: usize,
}

/// Result of restoring one trash entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashRestoreReport {
    pub id: String,
    pub restored_path: String,
    pub kind: TrashItemKind,
}

/// Result of permanently removing all trash entries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashEmptyReport {
    pub removed_count: usize,
}

/// Validate a trash entry id against path traversal and separators.
pub fn validate_trash_id(id: &str) -> Result<(), MicaError> {
    let valid = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err(MicaError::InvalidOperation(format!(
            "invalid trash id: {id}"
        )));
    }
    Ok(())
}

/// Move note `id` into `.mica/trash/<entry>/` without rewriting any other note.
pub fn trash_note(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
) -> Result<TrashDeleteReport, MicaError> {
    let _lock = store.lock_writes()?;
    let src = store.resolve_write_path(id)?;
    if !src.exists() {
        return Err(MicaError::NoteNotFound(id.clone()));
    }
    let backlink_count = index.backlinks(id).len();
    let title = index.get_note(id).map(|note| note.summary.title.clone());
    let original_path = id.as_str().to_owned();
    let now = SystemTime::now();
    let root = trash_root(store)?;
    fs::create_dir_all(&root).map_err(|source| io_error(&root, source))?;
    let entry_id = next_entry_id(&root, &original_path, now)?;
    let entry_dir = root.join(&entry_id);
    fs::create_dir(&entry_dir).map_err(|source| io_error(&entry_dir, source))?;
    let entry = TrashEntry {
        id: entry_id,
        original_path,
        kind: TrashItemKind::Note,
        deleted_at: system_time_to_iso8601(now),
        title,
        summary: None,
    };
    let content = entry_dir.join(CONTENT_NAME);
    if let Err(source) = fs::rename(&src, &content) {
        cleanup_entry_dir(&entry_dir);
        return Err(io_error(&content, source));
    }
    if let Err(err) = write_meta(&entry_dir, &entry) {
        let _ = fs::rename(&content, &src);
        cleanup_entry_dir(&entry_dir);
        return Err(err);
    }
    index.remove_note(id)?;
    let _ = crate::history::notify_vault_write(store.root());
    Ok(TrashDeleteReport {
        entry,
        backlink_count,
    })
}

/// Move a vault folder into trash, keeping its notes and metadata restorable.
pub fn trash_folder(
    store: &VaultStore,
    index: &mut VaultIndex,
    raw_path: &str,
) -> Result<TrashDeleteReport, MicaError> {
    let _lock = store.lock_writes()?;
    let (normalized, abs) = store.resolve_folder_path(raw_path)?;
    if !abs.is_dir() {
        return Err(MicaError::FolderNotFound(normalized));
    }
    let prefix = format!("{normalized}/");
    let affected: Vec<NoteId> = index
        .notes()
        .keys()
        .filter(|id| id.as_str().starts_with(&prefix))
        .cloned()
        .collect();
    let backlink_count: usize = affected.iter().map(|id| index.backlinks(id).len()).sum();
    let now = SystemTime::now();
    let root = trash_root(store)?;
    fs::create_dir_all(&root).map_err(|source| io_error(&root, source))?;
    let entry_id = next_entry_id(&root, &normalized, now)?;
    let entry_dir = root.join(&entry_id);
    fs::create_dir(&entry_dir).map_err(|source| io_error(&entry_dir, source))?;
    let entry = TrashEntry {
        id: entry_id,
        original_path: normalized.clone(),
        kind: TrashItemKind::Folder,
        deleted_at: system_time_to_iso8601(now),
        title: None,
        summary: None,
    };
    let content = entry_dir.join(CONTENT_NAME);
    if let Err(source) = fs::rename(&abs, &content) {
        cleanup_entry_dir(&entry_dir);
        return Err(io_error(&content, source));
    }
    if let Err(err) = write_meta(&entry_dir, &entry) {
        let _ = fs::rename(&content, &abs);
        cleanup_entry_dir(&entry_dir);
        return Err(err);
    }
    crate::folders::remove_folder_icons(store, &normalized)?;
    for id in affected {
        let _ = index.remove_note(&id);
    }
    let _ = crate::history::notify_vault_write(store.root());
    Ok(TrashDeleteReport {
        entry,
        backlink_count,
    })
}

/// List all trash entries, newest first, skipping corrupt metadata.
pub fn list_trash(store: &VaultStore) -> Result<Vec<TrashEntry>, MicaError> {
    Ok(list_trash_with_diagnostics(store)?.0)
}

/// List all trash entries plus diagnostics for entries with unreadable metadata.
pub fn list_trash_with_diagnostics(
    store: &VaultStore,
) -> Result<(Vec<TrashEntry>, Vec<FileDiagnostic>), MicaError> {
    let mut entries = Vec::new();
    let mut diagnostics = Vec::new();
    for path in entry_dirs(store)? {
        match read_meta(&path) {
            Ok(Some(mut entry)) => {
                entry.summary = entry_summary(&path, &entry);
                entries.push(entry);
            }
            Ok(None) => diagnostics.push(FileDiagnostic {
                path: diagnostic_path(store, &path.join(META_FILE)),
                message: "missing meta.json".to_owned(),
            }),
            Err(err) => diagnostics.push(FileDiagnostic {
                path: diagnostic_path(store, &path.join(META_FILE)),
                message: err.to_string(),
            }),
        }
    }
    entries.sort_by(|left, right| {
        right
            .deleted_at
            .cmp(&left.deleted_at)
            .then_with(|| right.id.cmp(&left.id))
    });
    diagnostics.sort_by(|left, right| left.path.cmp(&right.path));
    Ok((entries, diagnostics))
}

/// Preview text for one trash entry: the note body's plain text
/// (frontmatter and Markdown stripped, leading title removed), or for
/// a folder the names of the notes it contains. Best-effort: any read
/// failure yields `None` rather than failing the whole listing.
fn entry_summary(entry_dir: &Path, entry: &TrashEntry) -> Option<String> {
    let content = entry_dir.join(CONTENT_NAME);
    match entry.kind {
        TrashItemKind::Note => {
            // Cap the read: a summary never needs the whole note, and
            // lossy decoding keeps a multi-byte char cut at the cap
            // from voiding the preview.
            let mut bytes = Vec::new();
            fs::File::open(&content)
                .ok()?
                .take(64 * 1024)
                .read_to_end(&mut bytes)
                .ok()?;
            let raw = String::from_utf8_lossy(&bytes);
            let text = extract_plain_text(extract_frontmatter(&raw).body);
            let text = match &entry.title {
                Some(title) if !title.is_empty() => {
                    text.strip_prefix(title.as_str()).unwrap_or(&text).trim_start()
                }
                _ => text.as_str(),
            };
            truncate_summary(text)
        }
        TrashItemKind::Folder => {
            let mut names = Vec::new();
            collect_note_stems(&content, &mut names, 4);
            if names.is_empty() {
                return None;
            }
            let more = names.len() > 3;
            names.truncate(3);
            let mut summary = names.join(" · ");
            if more {
                summary.push_str(" …");
            }
            Some(summary)
        }
    }
}

fn collect_note_stems(dir: &Path, out: &mut Vec<String>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = read_dir.flatten().map(|item| item.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= limit {
            return;
        }
        // Never follow symlinks: a trashed folder may contain one
        // pointing back at itself.
        let is_dir = fs::symlink_metadata(&path)
            .map(|meta| meta.file_type().is_dir())
            .unwrap_or(false);
        if is_dir {
            collect_note_stems(&path, out, limit);
        } else if path.extension().is_some_and(|ext| ext == "md")
            && let Some(stem) = path.file_stem().and_then(|stem| stem.to_str())
        {
            out.push(stem.to_owned());
        }
    }
}

fn truncate_summary(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 140;
    if text.chars().count() <= MAX_CHARS {
        return Some(text.to_owned());
    }
    let cut: String = text.chars().take(MAX_CHARS).collect();
    Some(format!("{}…", cut.trim_end()))
}

fn diagnostic_path(store: &VaultStore, path: &Path) -> String {
    path.strip_prefix(store.root())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Restore a trashed note or folder to its original path and refresh the index.
pub fn restore_trash_entry(
    store: &VaultStore,
    index: &mut VaultIndex,
    trash_id: &str,
) -> Result<TrashRestoreReport, MicaError> {
    let _lock = store.lock_writes()?;
    validate_trash_id(trash_id)?;
    let entry_dir = trash_entry_dir(store, trash_id)?;
    let entry = load_meta(&entry_dir, trash_id)?;
    let content = internal_path(
        store.root(),
        Path::new(".mica/trash").join(trash_id).join(CONTENT_NAME),
    )?;
    if !content.exists() {
        return Err(MicaError::TrashEntryNotFound(trash_id.to_owned()));
    }
    let note_id = match entry.kind {
        TrashItemKind::Note => Some(NoteId::new(&entry.original_path)?),
        TrashItemKind::Folder => None,
    };
    let dest = match &note_id {
        Some(id) => store.resolve_write_path(id)?,
        None => {
            let _ = validate_folder_rel(&entry.original_path)?;
            let (_, abs) = store.resolve_folder_path(&entry.original_path)?;
            abs
        }
    };
    if dest.exists() {
        return Err(MicaError::TrashRestoreConflict {
            id: trash_id.to_owned(),
            path: entry.original_path.clone(),
        });
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|source| io_error(parent, source))?;
    }
    fs::rename(&content, &dest).map_err(|source| io_error(&dest, source))?;
    remove_entry_dir(&entry_dir)?;
    match &note_id {
        Some(id) => {
            index.upsert_note(store, id)?;
        }
        None => {
            index.sync(store)?;
        }
    }
    let _ = crate::history::notify_vault_write(store.root());
    Ok(TrashRestoreReport {
        id: trash_id.to_owned(),
        restored_path: entry.original_path,
        kind: entry.kind,
    })
}

/// Permanently delete one trash entry and return its metadata.
pub fn purge_trash_entry(store: &VaultStore, trash_id: &str) -> Result<TrashEntry, MicaError> {
    let _lock = store.lock_writes()?;
    validate_trash_id(trash_id)?;
    let entry_dir = trash_entry_dir(store, trash_id)?;
    let entry = load_meta(&entry_dir, trash_id)?;
    remove_entry_tree(&entry_dir)?;
    Ok(entry)
}

/// Permanently delete every trash entry.
pub fn empty_trash(store: &VaultStore) -> Result<TrashEmptyReport, MicaError> {
    let _lock = store.lock_writes()?;
    let root = trash_root(store)?;
    let mut removed_count = 0;
    let dir = match fs::read_dir(&root) {
        Ok(dir) => dir,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(TrashEmptyReport { removed_count });
        }
        Err(source) => return Err(io_error(&root, source)),
    };
    let mut paths = Vec::new();
    for item in dir {
        let item = item.map_err(|source| io_error(&root, source))?;
        paths.push(item.path());
    }
    for path in paths {
        let meta = fs::symlink_metadata(&path).map_err(|source| io_error(&path, source))?;
        if meta.file_type().is_symlink() {
            fs::remove_file(&path).map_err(|source| io_error(&path, source))?;
            removed_count += 1;
        } else if meta.is_dir() {
            fs::remove_dir_all(&path).map_err(|source| io_error(&path, source))?;
            removed_count += 1;
        }
    }
    Ok(TrashEmptyReport { removed_count })
}

fn trash_root(store: &VaultStore) -> Result<PathBuf, MicaError> {
    crate::internal::internal_dir_path(store.root(), ".mica/trash")
}

fn trash_entry_dir(store: &VaultStore, trash_id: &str) -> Result<PathBuf, MicaError> {
    crate::internal::internal_dir_path(store.root(), Path::new(".mica/trash").join(trash_id))
}

fn entry_dirs(store: &VaultStore) -> Result<Vec<PathBuf>, MicaError> {
    let root = trash_root(store)?;
    let dir = match fs::read_dir(&root) {
        Ok(dir) => dir,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => return Err(io_error(&root, source)),
    };
    let mut paths = Vec::new();
    for item in dir {
        let item = item.map_err(|source| io_error(&root, source))?;
        let path = item.path();
        if item
            .file_type()
            .map_err(|source| io_error(&path, source))?
            .is_dir()
        {
            paths.push(path);
        }
    }
    Ok(paths)
}

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

fn cleanup_entry_dir(entry_dir: &Path) {
    let _ = remove_entry_tree(entry_dir);
}

fn remove_entry_dir(entry_dir: &Path) -> Result<(), MicaError> {
    remove_entry_tree(entry_dir)
}

fn remove_entry_tree(entry_dir: &Path) -> Result<(), MicaError> {
    match fs::symlink_metadata(entry_dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::remove_file(entry_dir).map_err(|source| io_error(entry_dir, source))
        }
        Ok(_) => fs::remove_dir_all(entry_dir).map_err(|source| io_error(entry_dir, source)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(io_error(entry_dir, source)),
    }
}

fn compact_timestamp(now: SystemTime) -> String {
    system_time_to_iso8601(now)
        .chars()
        .filter(|c| *c != '-' && *c != ':')
        .collect()
}

fn nanos_since_epoch(now: SystemTime) -> u128 {
    match now.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_nanos(),
        Err(err) => err.duration().as_nanos(),
    }
}

fn next_entry_id(
    trash_root: &Path,
    original_path: &str,
    now: SystemTime,
) -> Result<String, MicaError> {
    let timestamp = compact_timestamp(now);
    let nanos = nanos_since_epoch(now);
    for attempt in 0..MAX_ID_ATTEMPTS {
        let input = format!("{nanos}{original_path}{attempt}");
        let digest = blake3::hash(input.as_bytes()).to_hex().to_string();
        let short = digest.get(..8).unwrap_or(digest.as_str());
        let candidate = format!("{timestamp}-{short}");
        if !trash_root.join(&candidate).exists() {
            return Ok(candidate);
        }
    }
    Err(MicaError::InvalidOperation(
        "cannot allocate a unique trash entry id".to_owned(),
    ))
}

fn write_meta(entry_dir: &Path, entry: &TrashEntry) -> Result<(), MicaError> {
    let path = entry_dir.join(META_FILE);
    let json = serde_json::to_string_pretty(entry).map_err(|err| {
        MicaError::InvalidOperation(format!("cannot serialize trash meta: {err}"))
    })?;
    let mut temp =
        NamedTempFile::new_in(entry_dir).map_err(|source| io_error(entry_dir, source))?;
    temp.write_all(json.as_bytes())
        .map_err(|source| io_error(temp.path(), source))?;
    temp.persist(&path)
        .map_err(|err| io_error(&path, err.error))?;
    Ok(())
}

fn read_meta(entry_dir: &Path) -> Result<Option<TrashEntry>, MicaError> {
    let path = entry_dir.join(META_FILE);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(MicaError::InternalPathSymlink(path));
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(io_error(&path, source)),
    }
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|err| {
            MicaError::Index(format!(
                "invalid trash metadata at {}: {err}",
                path.display()
            ))
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(io_error(&path, source)),
    }
}

fn load_meta(entry_dir: &Path, trash_id: &str) -> Result<TrashEntry, MicaError> {
    read_meta(entry_dir)?.ok_or_else(|| MicaError::TrashEntryNotFound(trash_id.to_owned()))
}

fn validate_folder_rel(raw: &str) -> Result<PathBuf, MicaError> {
    let invalid = || MicaError::InvalidOperation(format!("invalid trash folder path: {raw}"));
    if raw.trim().is_empty() {
        return Err(invalid());
    }
    let mut out = PathBuf::new();
    for component in Path::new(raw).components() {
        let Component::Normal(name) = component else {
            return Err(invalid());
        };
        let Some(text) = name.to_str() else {
            return Err(invalid());
        };
        if text.starts_with('.') {
            return Err(invalid());
        }
        out.push(name);
    }
    if out.as_os_str().is_empty() {
        return Err(invalid());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::validate_trash_id;

    #[test]
    fn trash_id_validation_accepts_safe_ids_and_rejects_traversal() {
        assert!(validate_trash_id("20261225T010500Z-abcd1234").is_ok());
        assert!(validate_trash_id("a_b-9").is_ok());
        assert!(validate_trash_id("").is_err());
        assert!(validate_trash_id("../x").is_err());
        assert!(validate_trash_id("a/b").is_err());
        assert!(validate_trash_id("a\\b").is_err());
        assert!(validate_trash_id("a b").is_err());
    }
}
