//! Confined path resolution for vault-internal `.mica/` paths.
//!
//! Internal state (trash, locks, pending markers, usage counters, dismissals
//! and legacy metadata) must never follow a symlink out of the vault. Every
//! existing component from `.mica` down to the target is checked with
//! `symlink_metadata` and canonicalized inside the canonical vault root.

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::MicaError;

/// Resolve a vault-relative path under `.mica/`, rejecting any symlink.
///
/// Missing components are allowed so callers can create them later. Existing
/// components (including the target file when present) must not be symlinks,
/// and their canonical path must remain inside the canonical vault root.
pub fn internal_path(vault_root: &Path, rel: impl AsRef<Path>) -> Result<PathBuf, MicaError> {
    let canonical_root = fs::canonicalize(vault_root).map_err(|source| MicaError::Io {
        path: vault_root.to_path_buf(),
        source,
    })?;
    let rel = rel.as_ref();
    validate_internal_rel(rel)?;
    let mut current = canonical_root.clone();
    let mut components = rel.components();
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else {
            return Err(invalid_internal_path(rel));
        };
        current.push(name);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(MicaError::InternalPathSymlink(current));
                }
                let canonical = fs::canonicalize(&current).map_err(|source| MicaError::Io {
                    path: current.clone(),
                    source,
                })?;
                if !canonical.starts_with(&canonical_root) {
                    return Err(MicaError::PathOutsideVault(canonical));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                for rest in components {
                    let Component::Normal(name) = rest else {
                        return Err(invalid_internal_path(rel));
                    };
                    current.push(name);
                }
                break;
            }
            Err(source) => {
                return Err(MicaError::Io {
                    path: current,
                    source,
                });
            }
        }
    }
    Ok(current)
}

/// Resolve an internal directory under `.mica/` with symlink confinement.
pub fn internal_dir_path(vault_root: &Path, rel: impl AsRef<Path>) -> Result<PathBuf, MicaError> {
    internal_path(vault_root, rel)
}

/// Resolve an internal file under `.mica/` with symlink confinement.
pub fn internal_file_path(vault_root: &Path, rel: impl AsRef<Path>) -> Result<PathBuf, MicaError> {
    internal_path(vault_root, rel)
}

fn validate_internal_rel(rel: &Path) -> Result<(), MicaError> {
    let mut components = rel.components();
    match components.next() {
        Some(Component::Normal(first)) if first == ".mica" => {}
        _ => return Err(invalid_internal_path(rel)),
    }
    for component in components {
        match component {
            Component::Normal(_) => {}
            _ => return Err(invalid_internal_path(rel)),
        }
    }
    Ok(())
}

fn invalid_internal_path(rel: &Path) -> MicaError {
    MicaError::InvalidOperation(format!(
        "invalid internal path (must stay under .mica): {}",
        rel.display()
    ))
}
