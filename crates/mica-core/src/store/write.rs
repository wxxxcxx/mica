//! Atomic write operations for [`super::VaultStore`].

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use tempfile::NamedTempFile;

use super::{VaultStore, has_ignored_segment, is_hard_ignored};
use crate::error::MicaError;
use crate::model::NoteId;

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

fn is_unsafe_component(component: Component<'_>) -> bool {
    matches!(
        component,
        Component::ParentDir | Component::RootDir | Component::Prefix(_)
    )
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub(super) fn write_temp(
    parent: &Path,
    content: &[u8],
    previous_mtime: Option<SystemTime>,
    permissions_from: Option<&Path>,
) -> Result<NamedTempFile, MicaError> {
    let mut temp = NamedTempFile::new_in(parent).map_err(|source| io_error(parent, source))?;
    temp.write_all(content)
        .map_err(|source| io_error(temp.path(), source))?;
    // Stamp the write time explicitly so rapid same-size rewrites still carry a
    // distinct mtime for the incremental index sync fast path, even on
    // coarse-grained filesystems.
    let now = SystemTime::now();
    let modified = match previous_mtime {
        Some(previous) if now <= previous => {
            previous.checked_add(Duration::from_nanos(1)).unwrap_or(now)
        }
        _ => now,
    };
    temp.as_file()
        .set_modified(modified)
        .map_err(|source| io_error(temp.path(), source))?;
    apply_permissions(temp.path(), permissions_from)?;
    temp.as_file()
        .sync_all()
        .map_err(|source| io_error(temp.path(), source))?;
    Ok(temp)
}

/// Preserve the replaced file's permissions; new files default to 0644 on Unix.
fn apply_permissions(temp_path: &Path, permissions_from: Option<&Path>) -> Result<(), MicaError> {
    if let Some(dest) = permissions_from
        && let Ok(meta) = fs::metadata(dest)
    {
        return fs::set_permissions(temp_path, meta.permissions())
            .map_err(|source| io_error(temp_path, source));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(temp_path, fs::Permissions::from_mode(0o644))
            .map_err(|source| io_error(temp_path, source))?;
    }
    Ok(())
}

pub(super) fn existing_mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
}

/// Flush a directory entry after a rename so the new name is durable.
pub(super) fn sync_dir(dir: &Path) -> Result<(), MicaError> {
    #[cfg(unix)]
    {
        let file = fs::File::open(dir).map_err(|source| io_error(dir, source))?;
        file.sync_all().map_err(|source| io_error(dir, source))?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn sync_parent(path: &Path) -> Result<(), MicaError> {
    if let Some(parent) = path.parent() {
        sync_dir(parent)?;
    }
    Ok(())
}

fn normalize_folder_rel(raw: &str) -> Result<String, MicaError> {
    let replaced = raw.trim().replace('\\', "/");
    let trimmed = replaced.trim_matches('/');
    if trimmed.is_empty() {
        return Err(MicaError::InvalidOperation(
            "folder path must not be empty".to_string(),
        ));
    }
    if Path::new(trimmed).components().any(is_unsafe_component) {
        return Err(MicaError::InvalidOperation(format!(
            "folder path `{raw}` contains an unsafe path component"
        )));
    }
    let mut segments = Vec::new();
    for segment in trimmed.split('/') {
        match segment {
            "" | "." | ".." => {
                return Err(MicaError::InvalidOperation(format!(
                    "folder path `{raw}` contains an unsafe path component"
                )));
            }
            other => segments.push(other),
        }
    }
    let normalized = segments.join("/");
    if has_ignored_segment(Path::new(&normalized)) {
        return Err(MicaError::InvalidOperation(format!(
            "folder path `{raw}` targets a hidden or ignored path"
        )));
    }
    Ok(normalized)
}
impl VaultStore {
    /// Resolve a note id to a vault-internal destination path.
    ///
    /// Rejects traversal/absolute components, hidden or hard-ignored segments
    /// and any existing prefix that canonicalizes outside the vault root, which
    /// catches symlinked ancestors and symlinked targets escaping the vault.
    pub(crate) fn resolve_write_path(&self, id: &NoteId) -> Result<PathBuf, MicaError> {
        let rel = Path::new(id.as_str());
        if rel.components().next().is_none() || rel.components().any(is_unsafe_component) {
            return Err(MicaError::InvalidOperation(format!(
                "note id `{}` contains an unsafe path component",
                id.as_str()
            )));
        }
        // Templates live in `.mica/templates`; that subtree is the one
        // hidden path note writes may target (template create/update/trash).
        // Every other hidden segment stays rejected.
        let in_templates = self.is_template_rel(rel)
            && rel
                .components()
                .skip(2)
                .all(|c| matches!(c, Component::Normal(name) if !name.to_string_lossy().starts_with('.')));
        if has_ignored_segment(rel) && !in_templates {
            return Err(MicaError::InvalidOperation(format!(
                "note id `{}` targets a hidden or ignored path",
                id.as_str()
            )));
        }
        self.ensure_confined(rel)?;
        Ok(self.root.join(rel))
    }

    /// Reject any existing prefix of `rel` that resolves outside the vault root.
    ///
    /// Walks existing prefixes so a symlink anywhere along the path cannot
    /// redirect a write or rename outside the vault. Dangling symlinks have no
    /// canonical target, so their link destination is resolved lexically.
    fn ensure_confined(&self, rel: &Path) -> Result<(), MicaError> {
        let mut prefix = self.root.clone();
        for component in rel.components() {
            prefix.push(component);
            let Ok(canonical) = fs::canonicalize(&prefix) else {
                if let Ok(meta) = fs::symlink_metadata(&prefix)
                    && meta.file_type().is_symlink()
                    && let Ok(target) = fs::read_link(&prefix)
                {
                    let resolved = if target.is_absolute() {
                        normalize_lexical(&target)
                    } else {
                        let parent = prefix.parent().unwrap_or(&self.root);
                        normalize_lexical(&parent.join(&target))
                    };
                    if !resolved.starts_with(&self.root) {
                        return Err(MicaError::PathOutsideVault(resolved));
                    }
                }
                continue;
            };
            if !canonical.starts_with(&self.root) {
                return Err(MicaError::PathOutsideVault(canonical));
            }
        }
        Ok(())
    }

    /// Validate and normalize a vault-relative folder path.
    ///
    /// Rejects empty paths, `.`/`..` segments, absolute or prefixed components,
    /// hidden or hard-ignored segments and symlink prefixes escaping the vault.
    pub(crate) fn resolve_folder_path(&self, raw: &str) -> Result<(String, PathBuf), MicaError> {
        let normalized = normalize_folder_rel(raw)?;
        let abs = self.root.join(&normalized);
        self.ensure_confined(Path::new(&normalized))?;
        Ok((normalized, abs))
    }

    /// Return the normalized path when `raw` names an existing vault folder.
    pub fn existing_folder(&self, raw: &str) -> Option<String> {
        let Ok((normalized, abs)) = self.resolve_folder_path(raw) else {
            return None;
        };
        if abs.is_dir() { Some(normalized) } else { None }
    }

    /// Validate a folder move and return `(from_norm, to_norm, from_abs, to_abs)`.
    pub(crate) fn validate_folder_move(
        &self,
        from: &str,
        to: &str,
    ) -> Result<(String, String, PathBuf, PathBuf), MicaError> {
        let (from_norm, from_abs) = self.resolve_folder_path(from)?;
        let (to_norm, to_abs) = self.resolve_folder_path(to)?;
        if !from_abs.is_dir() {
            return Err(MicaError::FolderNotFound(from_norm));
        }
        if to_norm == from_norm || to_norm.starts_with(&format!("{from_norm}/")) {
            return Err(MicaError::InvalidOperation(format!(
                "cannot move folder `{from_norm}` into `{to_norm}`"
            )));
        }
        if to_abs.exists() {
            return Err(MicaError::FolderAlreadyExists(to_norm));
        }
        Ok((from_norm, to_norm, from_abs, to_abs))
    }

    /// Create a folder (and any missing parents), returning its normalized path.
    pub fn create_folder(&self, raw: &str) -> Result<String, MicaError> {
        let _lock = self.lock_writes()?;
        let (normalized, abs) = self.resolve_folder_path(raw)?;
        if abs.is_dir() {
            return Err(MicaError::FolderAlreadyExists(normalized));
        }
        if abs.exists() {
            return Err(MicaError::InvalidOperation(format!(
                "path `{normalized}` exists and is not a folder"
            )));
        }
        fs::create_dir_all(&abs).map_err(|source| io_error(&abs, source))?;
        Ok(normalized)
    }

    /// Recursively list vault folders (including empty ones) sorted lexicographically.
    pub fn list_folders(&self) -> Result<Vec<String>, MicaError> {
        let overrides = self.build_overrides()?;
        let mut builder = ignore::WalkBuilder::new(&self.root);
        builder
            .hidden(true)
            .git_ignore(true)
            .git_global(false)
            .git_exclude(false)
            .require_git(false)
            .overrides(overrides)
            .filter_entry(|entry| entry.depth() == 0 || !is_hard_ignored(entry.file_name()));
        let mut folders = Vec::new();
        for result in builder.build() {
            let entry = result.map_err(|err| self.walk_error(err))?;
            if entry.depth() == 0 || !entry.file_type().is_some_and(|kind| kind.is_dir()) {
                continue;
            }
            let Ok(relative) = entry.path().strip_prefix(&self.root) else {
                continue;
            };
            if self.is_ignored_rel(relative) {
                continue;
            }
            if let Some(text) = relative.to_str() {
                folders.push(text.replace('\\', "/"));
            }
        }
        folders.sort();
        Ok(folders)
    }

    /// Move a folder to a new vault-relative path, creating missing parents.
    pub(crate) fn move_folder_raw(
        &self,
        from: &str,
        to: &str,
    ) -> Result<(String, String), MicaError> {
        let _lock = self.lock_writes()?;
        let (from_norm, to_norm, from_abs, to_abs) = self.validate_folder_move(from, to)?;
        Self::prepare_parent_dir(&to_abs)?;
        fs::rename(&from_abs, &to_abs).map_err(|source| io_error(&to_abs, source))?;
        sync_parent(&to_abs)?;
        if let Some(parent) = from_abs.parent() {
            sync_dir(parent)?;
        }
        let _ = crate::history::notify_vault_write(&self.root);
        Ok((from_norm, to_norm))
    }

    /// Create the parent directory of `dest`, returning that directory.
    pub(super) fn prepare_parent_dir(dest: &Path) -> Result<PathBuf, MicaError> {
        let Some(parent) = dest.parent() else {
            return Err(MicaError::InvalidOperation(format!(
                "path `{}` has no parent directory",
                dest.display()
            )));
        };
        fs::create_dir_all(parent).map_err(|source| io_error(parent, source))?;
        Ok(parent.to_path_buf())
    }

    /// Write `content` to `id`, replacing any existing file atomically.
    pub fn write_note_atomic(&self, id: &NoteId, content: &str) -> Result<PathBuf, MicaError> {
        let _lock = self.lock_writes()?;
        let dest = self.resolve_write_path(id)?;
        let parent = Self::prepare_parent_dir(&dest)?;
        let temp = write_temp(
            &parent,
            content.as_bytes(),
            existing_mtime(&dest),
            Some(&dest),
        )?;
        temp.persist(&dest)
            .map_err(|err| io_error(&dest, err.error))?;
        sync_dir(&parent)?;
        let _ = crate::history::notify_vault_write(&self.root);
        Ok(dest)
    }

    /// Write `content` to `id`, failing if the note already exists.
    pub fn create_note_atomic(&self, id: &NoteId, content: &str) -> Result<PathBuf, MicaError> {
        let _lock = self.lock_writes()?;
        let dest = self.resolve_write_path(id)?;
        if dest.exists() {
            return Err(MicaError::NoteAlreadyExists(id.clone()));
        }
        let parent = Self::prepare_parent_dir(&dest)?;
        let temp = write_temp(&parent, content.as_bytes(), None, None)?;
        temp.persist_noclobber(&dest).map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                MicaError::NoteAlreadyExists(id.clone())
            } else {
                io_error(&dest, err.error)
            }
        })?;
        sync_dir(&parent)?;
        let _ = crate::history::notify_vault_write(&self.root);
        Ok(dest)
    }

    /// Move note `from` to `to`, creating missing destination directories.
    pub fn move_note(&self, from: &NoteId, to: &NoteId) -> Result<PathBuf, MicaError> {
        let _lock = self.lock_writes()?;
        let src = self.resolve_write_path(from)?;
        let dst = self.resolve_write_path(to)?;
        if !src.exists() {
            return Err(MicaError::NoteNotFound(from.clone()));
        }
        if dst.exists() {
            return Err(MicaError::NoteAlreadyExists(to.clone()));
        }
        Self::prepare_parent_dir(&dst)?;
        fs::rename(&src, &dst).map_err(|source| io_error(&dst, source))?;
        sync_parent(&dst)?;
        if let Some(parent) = src.parent() {
            sync_dir(parent)?;
        }
        let _ = crate::history::notify_vault_write(&self.root);
        Ok(dst)
    }

    /// Delete note `id` from the vault.
    pub fn delete_note(&self, id: &NoteId) -> Result<(), MicaError> {
        let _lock = self.lock_writes()?;
        let dest = self.resolve_write_path(id)?;
        if !dest.exists() {
            return Err(MicaError::NoteNotFound(id.clone()));
        }
        fs::remove_file(&dest).map_err(|source| io_error(&dest, source))?;
        let _ = crate::history::notify_vault_write(&self.root);
        Ok(())
    }
}
