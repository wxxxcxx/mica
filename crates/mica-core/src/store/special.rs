//! Confinement helpers for configured special directories.

use std::fs;
use std::path::{Component, Path, PathBuf};

use super::VaultStore;
use crate::error::MicaError;

impl VaultStore {
    /// Resolve a configured special directory while rejecting symlinked prefixes
    /// that would redirect its directory semantics.
    pub(crate) fn special_dir_path(&self, rel_dir: &str) -> Result<PathBuf, MicaError> {
        let rel = Path::new(rel_dir);
        if rel.components().next().is_none()
            || rel
                .components()
                .any(|component| !matches!(component, Component::Normal(_)))
        {
            return Err(MicaError::InvalidOperation(format!(
                "invalid special directory: {rel_dir}"
            )));
        }
        let mut prefix = self.root.clone();
        for component in rel.components() {
            prefix.push(component);
            match fs::symlink_metadata(&prefix) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    if let Ok(canonical) = fs::canonicalize(&prefix) {
                        if !canonical.starts_with(&self.root) {
                            return Err(MicaError::PathOutsideVault(canonical));
                        }
                        return Err(MicaError::InvalidOperation(format!(
                            "directory `{rel_dir}` must not traverse symlinks"
                        )));
                    }
                    return Err(MicaError::InvalidOperation(format!(
                        "directory `{rel_dir}` must not traverse symlinks"
                    )));
                }
                Ok(meta) if !meta.is_dir() => {
                    return Err(MicaError::InvalidOperation(format!(
                        "path component `{}` is not a directory",
                        prefix.strip_prefix(&self.root).unwrap_or(&prefix).display()
                    )));
                }
                Ok(_) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
                Err(source) => {
                    return Err(MicaError::Io {
                        path: prefix,
                        source,
                    });
                }
            }
        }
        let abs = self.root.join(rel);
        if abs.exists() {
            let canonical = fs::canonicalize(&abs).map_err(|source| MicaError::Io {
                path: abs.clone(),
                source,
            })?;
            if canonical != abs {
                return Err(MicaError::InvalidOperation(format!(
                    "directory `{rel_dir}` resolves outside its configured path"
                )));
            }
        }
        Ok(abs)
    }

    /// Verify that an existing file resolves inside a configured special directory.
    pub(crate) fn verify_under_special_dir(
        &self,
        rel_dir: &str,
        target_rel: &str,
    ) -> Result<PathBuf, MicaError> {
        let base = self.special_dir_path(rel_dir)?;
        let target = self.root.join(target_rel);
        let canonical = fs::canonicalize(&target).map_err(|source| MicaError::Io {
            path: target.clone(),
            source,
        })?;
        if canonical == base || !canonical.starts_with(&base) {
            return Err(MicaError::PathOutsideVault(canonical));
        }
        Ok(canonical)
    }
}
