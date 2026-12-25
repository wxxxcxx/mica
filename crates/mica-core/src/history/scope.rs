//! Scoped git staging/commit helpers and tracked sensitive-file warnings.

use std::path::{Component, Path};

use crate::error::MicaError;

use super::{git, git_available, git_ok};

fn is_sensitive_path(path: &str) -> bool {
    if path == ".mica/auth.toml" {
        return true;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    if name == ".env" {
        return true;
    }
    if let Some(suffix) = name.strip_prefix(".env.") {
        return !matches!(suffix, "example" | "sample" | "template");
    }
    name.ends_with(".pem") || name.ends_with(".key") || matches!(name, "id_rsa" | "id_ed25519")
}

fn is_allowed_commit_path(path: &str, include_gitignore: bool) -> bool {
    // Config and templates are tracked; the legacy root config path stays
    // allowed so its migration deletion can be committed. All other
    // `.mica/` state (trash, locks, pending markers, backups) is excluded.
    if path == ".mica/config.toml"
        || path == ".mica.toml"
        || (include_gitignore && path == ".gitignore")
    {
        return true;
    }
    if let Some(rest) = path.strip_prefix(".mica/templates/") {
        return !rest.split('/').any(|seg| seg.starts_with('.'))
            && Path::new(path)
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
    }
    if path.starts_with(".mica/") || path.starts_with(".git/") {
        return false;
    }
    if Path::new(path).components().any(|component| {
        matches!(component, Component::Normal(name) if name.to_str().is_some_and(|text| text.starts_with('.')))
    }) {
        return false;
    }
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn nul_paths(output: &std::process::Output) -> Vec<String> {
    String::from_utf8_lossy(&output.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect()
}

/// List warnings for sensitive files that are already tracked by git.
pub fn tracked_sensitive_warnings(vault_root: &Path) -> Result<Vec<String>, MicaError> {
    if !vault_root.join(".git").exists() || !git_available() {
        return Ok(Vec::new());
    }
    let output = git(vault_root, &["ls-files", "-z"])?;
    if !output.status.success() {
        return Ok(Vec::new());
    }
    let mut warnings: Vec<String> = nul_paths(&output)
        .into_iter()
        .filter(|path| is_sensitive_path(path))
        .map(|path| {
            format!(
                "tracked sensitive file `{path}` is stored in git; mica will not modify it automatically"
            )
        })
        .collect();
    warnings.sort();
    warnings.dedup();
    Ok(warnings)
}

/// Stage only vault Markdown notes, `.mica/templates`, `.mica/config.toml` (and legacy `.mica.toml` deletions), returning staged paths.
pub(super) fn stage_allowed_paths(
    vault_root: &Path,
    include_gitignore: bool,
) -> Result<Vec<String>, MicaError> {
    let tracked = git_ok(vault_root, &["ls-files", "-z"])?;
    let others = git_ok(
        vault_root,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    let mut candidates = Vec::new();
    for path in nul_paths(&tracked).into_iter().chain(nul_paths(&others)) {
        if is_allowed_commit_path(&path, include_gitignore) && !candidates.contains(&path) {
            candidates.push(path);
        }
    }
    if !candidates.is_empty() {
        let mut args: Vec<&str> = vec!["add", "-A", "--"];
        for path in &candidates {
            args.push(path);
        }
        git_ok(vault_root, &args)?;
    }
    let staged = git_ok(vault_root, &["diff", "--cached", "--name-only", "-z"])?;
    let mut allowed: Vec<String> = nul_paths(&staged)
        .into_iter()
        .filter(|path| is_allowed_commit_path(path, include_gitignore))
        .collect();
    allowed.sort();
    allowed.dedup();
    Ok(allowed)
}

/// Commit exactly `paths` with the mica author identity.
pub(super) fn commit_paths(
    vault_root: &Path,
    message: &str,
    paths: &[String],
) -> Result<(), MicaError> {
    if paths.is_empty() {
        return Ok(());
    }
    let name_arg = format!("user.name={}", super::GIT_AUTHOR_NAME);
    let email_arg = format!("user.email={}", super::GIT_AUTHOR_EMAIL);
    let mut args: Vec<String> = vec![
        "-c".to_owned(),
        name_arg,
        "-c".to_owned(),
        email_arg,
        "commit".to_owned(),
        "-q".to_owned(),
        "-m".to_owned(),
        message.to_owned(),
        "--".to_owned(),
    ];
    args.extend(paths.iter().cloned());
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    git_ok(vault_root, &refs)?;
    Ok(())
}
