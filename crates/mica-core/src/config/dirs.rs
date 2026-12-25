//! Special directory layout validation for templates and attachments.

use std::fs;
use std::path::Path;

use crate::error::MicaError;

use super::validate_and_normalize_relative_dir;

/// Validate that special directories are disjoint and do not equal the vault root.
pub(crate) fn validate_special_dir_layout(
    vault_root: &Path,
    attachments_dir: &str,
    templates_dir: &str,
) -> Result<(), MicaError> {
    let attachments = validate_and_normalize_relative_dir("attachments.dir", attachments_dir)?;
    let templates = validate_and_normalize_relative_dir("templates.dir", templates_dir)?;
    if attachments == templates
        || attachments.starts_with(&format!("{templates}/"))
        || templates.starts_with(&format!("{attachments}/"))
    {
        return Err(MicaError::InvalidOperation(format!(
            "attachments.dir `{attachments}` and templates.dir `{templates}` must not overlap"
        )));
    }
    let root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    for (name, rel) in [
        ("attachments.dir", &attachments),
        ("templates.dir", &templates),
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
    attachments_dir: &str,
    templates_dir: &str,
) -> Result<(), MicaError> {
    let attachments = validate_and_normalize_relative_dir("attachments.dir", attachments_dir)?;
    let templates = validate_and_normalize_relative_dir("templates.dir", templates_dir)?;
    let root = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    for (name, rel) in [
        ("attachments.dir", &attachments),
        ("templates.dir", &templates),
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
