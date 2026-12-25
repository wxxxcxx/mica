//! Managed `.gitignore` block for vault-internal paths.

use std::fs;
use std::io::Write;
use std::path::Path;

use tempfile::NamedTempFile;

use crate::error::MicaError;

const MANAGED_START: &str = "# mica managed start";
const MANAGED_END: &str = "# mica managed end";

fn normalize_attachments_directory(attachments_directory: &str) -> String {
    let trimmed = attachments_directory.trim().trim_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    format!("{trimmed}/")
}

fn managed_block(attachments_directory: &str) -> String {
    // `.mica/` state stays out of git, except the config file and templates,
    // which are user content and tracked like notes.
    let mut block = format!(
        "{MANAGED_START}\n.mica/*\n!.mica/config.toml\n!.mica/templates/\n!.mica/templates/**\n"
    );
    let dir = normalize_attachments_directory(attachments_directory);
    if !dir.is_empty() {
        block.push_str(&dir);
        block.push('\n');
    }
    block.push_str(MANAGED_END);
    block.push('\n');
    block
}

/// Keep a managed block in `<vault_root>/.gitignore`: `.mica/` state is ignored
/// except `.mica/config.toml` and `.mica/templates/**`; the attachments
/// directory is ignored too.
///
/// User-authored lines outside the `# mica managed start` / `# mica managed end`
/// markers are always preserved.
pub fn sync_mica_gitignore(
    vault_root: &Path,
    attachments_directory: &str,
) -> Result<(), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let path = vault_root.join(".gitignore");
    let existing = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(source) => return Err(MicaError::Io { path, source }),
    };
    let block = managed_block(attachments_directory);
    let updated = match (existing.find(MANAGED_START), existing.find(MANAGED_END)) {
        (Some(start), Some(end)) if end >= start => {
            let marker_end = end + MANAGED_END.len();
            let rest_start = if existing[marker_end..].starts_with('\n') {
                marker_end + 1
            } else {
                marker_end
            };
            let mut out = String::new();
            out.push_str(&existing[..start]);
            out.push_str(&block);
            out.push_str(&existing[rest_start..]);
            out
        }
        _ => {
            let mut out = existing.clone();
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            out.push_str(&block);
            out
        }
    };
    if updated == existing {
        return Ok(());
    }
    write_atomic(vault_root, &path, &updated)
}

fn write_atomic(vault_root: &Path, path: &Path, content: &str) -> Result<(), MicaError> {
    let io_err = |source: std::io::Error| MicaError::Io {
        path: path.to_path_buf(),
        source,
    };
    let mut temp = NamedTempFile::new_in(vault_root).map_err(io_err)?;
    temp.write_all(content.as_bytes()).map_err(io_err)?;
    temp.flush().map_err(io_err)?;
    temp.persist(path).map_err(|err| MicaError::Io {
        path: path.to_path_buf(),
        source: err.error,
    })?;
    Ok(())
}
