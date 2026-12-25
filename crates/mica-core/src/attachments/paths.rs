//! Confined path helpers for managed attachment directories.

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::config::{VaultConfig, validate_attachments_directory};
use crate::error::MicaError;
use crate::store::{VaultStore, has_ignored_segment};

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

/// Validate an attachments directory and return it normalized (no trailing slash).
pub(super) fn normalized_attachments_directory(config: &VaultConfig) -> Result<String, MicaError> {
    validate_attachments_directory(&config.attachments.directory)?;
    let normalized = config
        .attachments
        .directory
        .trim()
        .trim_end_matches('/')
        .to_owned();
    if normalized.is_empty() {
        return Err(MicaError::InvalidOperation(
            "attachments.directory must not be empty".to_owned(),
        ));
    }
    Ok(normalized)
}

/// Validate a vault-relative path, rejecting traversal, absolute and hidden segments.
pub(super) fn validate_rel_path(rel_path: &str) -> Result<&Path, MicaError> {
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

pub(super) fn attachment_dir_and_base(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<(String, PathBuf), MicaError> {
    let dir = normalized_attachments_directory(config)?;
    let base = store.special_dir_path(&dir)?;
    Ok((dir, base))
}

pub(super) fn canonical_attachment_base(
    store: &VaultStore,
    dir: &str,
) -> Result<Option<PathBuf>, MicaError> {
    let base = store.special_dir_path(dir)?;
    if !base.exists() {
        return Ok(None);
    }
    if !base.is_dir() {
        return Err(MicaError::InvalidOperation(format!(
            "attachments.directory is not a directory: {dir}"
        )));
    }
    let canonical = fs::canonicalize(&base).map_err(|source| io_error(&base, source))?;
    if canonical != base {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    Ok(Some(canonical))
}

pub(super) fn resolve_attachment_target(
    store: &VaultStore,
    dir: &str,
    rel_path: &str,
) -> Result<PathBuf, MicaError> {
    let rel = validate_rel_path(rel_path)?;
    let within_dir = rel_path == dir
        || rel_path
            .strip_prefix(dir)
            .is_some_and(|rest| rest.starts_with('/'));
    if !within_dir {
        return Err(MicaError::InvalidOperation(format!(
            "attachment path is outside attachments.directory `{dir}`: {rel_path}"
        )));
    }
    let Some(canonical_base) = canonical_attachment_base(store, dir)? else {
        return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
    };
    let abs = store.root().join(rel);
    let canonical = match fs::canonicalize(&abs) {
        Ok(canonical) => canonical,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
        }
        Err(source) => return Err(io_error(&abs, source)),
    };
    if !canonical.starts_with(&canonical_base) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    if !canonical.is_file() {
        return Err(MicaError::AttachmentNotFound(rel_path.to_owned()));
    }
    Ok(canonical)
}
