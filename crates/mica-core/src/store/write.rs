//! Atomic write operations for [`super::VaultStore`].

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use tempfile::NamedTempFile;

use super::{VaultStore, has_ignored_segment};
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

fn write_temp(
    parent: &Path,
    content: &str,
    previous_mtime: Option<SystemTime>,
) -> Result<NamedTempFile, MicaError> {
    let mut temp = NamedTempFile::new_in(parent).map_err(|source| io_error(parent, source))?;
    temp.write_all(content.as_bytes())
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
    Ok(temp)
}

fn existing_mtime(path: &Path) -> Option<SystemTime> {
    fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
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
        if has_ignored_segment(rel) {
            return Err(MicaError::InvalidOperation(format!(
                "note id `{}` targets a hidden or ignored path",
                id.as_str()
            )));
        }
        // Walk existing prefixes so a symlink anywhere along the path cannot
        // redirect the write outside the vault.
        let mut prefix = self.root.clone();
        for component in rel.components() {
            prefix.push(component);
            let Ok(canonical) = fs::canonicalize(&prefix) else {
                // A dangling symlink has no canonical target, so resolve its
                // link destination lexically to reject escapes before replacing it.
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
        Ok(self.root.join(rel))
    }

    /// Create the parent directory of `dest`, returning that directory.
    fn prepare_parent_dir(dest: &Path) -> Result<PathBuf, MicaError> {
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
        let dest = self.resolve_write_path(id)?;
        let parent = Self::prepare_parent_dir(&dest)?;
        let temp = write_temp(&parent, content, existing_mtime(&dest))?;
        temp.persist(&dest)
            .map_err(|err| io_error(&dest, err.error))?;
        Ok(dest)
    }

    /// Write `content` to `id`, failing if the note already exists.
    pub fn create_note_atomic(&self, id: &NoteId, content: &str) -> Result<PathBuf, MicaError> {
        let dest = self.resolve_write_path(id)?;
        if dest.exists() {
            return Err(MicaError::NoteAlreadyExists(id.clone()));
        }
        let parent = Self::prepare_parent_dir(&dest)?;
        let temp = write_temp(&parent, content, None)?;
        temp.persist_noclobber(&dest).map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                MicaError::NoteAlreadyExists(id.clone())
            } else {
                io_error(&dest, err.error)
            }
        })?;
        Ok(dest)
    }

    /// Move note `from` to `to`, creating missing destination directories.
    pub fn move_note(&self, from: &NoteId, to: &NoteId) -> Result<PathBuf, MicaError> {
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
        Ok(dst)
    }

    /// Delete note `id` from the vault.
    pub fn delete_note(&self, id: &NoteId) -> Result<(), MicaError> {
        let dest = self.resolve_write_path(id)?;
        if !dest.exists() {
            return Err(MicaError::NoteNotFound(id.clone()));
        }
        fs::remove_file(&dest).map_err(|source| io_error(&dest, source))?;
        Ok(())
    }
}
