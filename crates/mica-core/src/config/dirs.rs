//! Special directory layout validation for the inbox and attachments directories.

use std::fs;
use std::path::Path;

use crate::error::MicaError;

use super::validate_and_normalize_relative_dir;

/// Validate that special directories are disjoint and do not equal the vault root.
pub(crate) fn validate_special_dir_layout(
    vault_root: &Path,
    inbox_directory: &str,
    attachments_directory: &str,
) -> Result<(), MicaError> {
    let inbox = validate_and_normalize_relative_dir("inbox.directory", inbox_directory)?;
    let attachments =
        validate_and_normalize_relative_dir("attachments.directory", attachments_directory)?;
    if inbox == attachments
        || inbox.starts_with(&format!("{attachments}/"))
        || attachments.starts_with(&format!("{inbox}/"))
    {
        return Err(MicaError::InvalidOperation(format!(
            "inbox.directory `{inbox}` and attachments.directory `{attachments}` must not overlap"
        )));
    }
    let root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    for (name, rel) in [
        ("inbox.directory", &inbox),
        ("attachments.directory", &attachments),
    ] {
        let expected = root.join(rel);
        if expected == root {
            return Err(MicaError::InvalidOperation(format!(
                "{name} must not equal the vault root"
            )));
        }
        if let Ok(canonical) = fs::canonicalize(&expected)
            && canonical == root
        {
            return Err(MicaError::InvalidOperation(format!(
                "{name} `{rel}` must not resolve to the vault root"
            )));
        }
    }
    Ok(())
}

/// Reject configured special directories that traverse symlinks.
pub(crate) fn validate_special_dir_symlinks(
    vault_root: &Path,
    inbox_directory: &str,
    attachments_directory: &str,
) -> Result<(), MicaError> {
    let inbox = validate_and_normalize_relative_dir("inbox.directory", inbox_directory)?;
    let attachments =
        validate_and_normalize_relative_dir("attachments.directory", attachments_directory)?;
    let root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    for (name, rel) in [
        ("inbox.directory", &inbox),
        ("attachments.directory", &attachments),
    ] {
        let mut prefix = root.clone();
        for component in Path::new(rel).components() {
            prefix.push(component);
            match fs::symlink_metadata(&prefix) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(MicaError::InvalidOperation(format!(
                        "{name} `{rel}` must not traverse symlinks"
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
    }
    Ok(())
}
