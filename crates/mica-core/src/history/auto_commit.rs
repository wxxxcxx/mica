//! Core post-write auto-commit hook: pending marker, debounce runner and commit.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::config::{VaultConfig, mask_sensitive_text, validate_history_remote_credentials};
use crate::error::MicaError;

use super::scope::{commit_paths, stage_allowed_paths};
use super::{AutoCommitOutcome, detect_git_in_progress, git, git_ok, sync_mica_gitignore};

/// Vault-internal marker recording the last write that needs a future auto-commit.
pub const AUTO_COMMIT_PENDING_FILE: &str = ".mica/auto-commit.pending";

/// Default quiet period before pending changes are committed.
pub const AUTO_COMMIT_DEBOUNCE_SECS: u64 = 300;

fn pending_path(vault_root: &Path) -> Result<std::path::PathBuf, MicaError> {
    crate::internal::internal_file_path(vault_root, AUTO_COMMIT_PENDING_FILE)
}

fn system_time_secs(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Record the current time as the pending auto-commit deadline baseline.
pub fn mark_auto_commit_pending(vault_root: &Path) -> Result<(), MicaError> {
    mark_auto_commit_pending_at(vault_root, SystemTime::now())
}

/// Record an explicit time as the pending auto-commit baseline.
pub fn mark_auto_commit_pending_at(vault_root: &Path, now: SystemTime) -> Result<(), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let path = pending_path(vault_root)?;
    let parent = path
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation("invalid pending marker path".to_owned()))?;
    fs::create_dir_all(parent).map_err(|source| MicaError::Io {
        path: parent.to_path_buf(),
        source,
    })?;
    let io_err = |source: std::io::Error| MicaError::Io {
        path: path.clone(),
        source,
    };
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(io_err)?;
    temp.write_all(system_time_secs(now).to_string().as_bytes())
        .map_err(io_err)?;
    temp.flush().map_err(io_err)?;
    temp.persist(&path).map_err(|err| MicaError::Io {
        path,
        source: err.error,
    })?;
    Ok(())
}

/// Notify the core hook after a successful vault write.
///
/// One-shot CLI commands only register the pending marker instead of blocking
/// on the debounce window; the next CLI invocation or the serve daemon picks it
/// up once the quiet period has elapsed. Only registers when git history exists
/// and auto-commit is enabled; errors never turn a successful write into a failure.
pub fn notify_vault_write(vault_root: &Path) -> Result<(), MicaError> {
    if !vault_root.join(".git").exists() {
        return Ok(());
    }
    let Ok((config, _)) = crate::config::resolve_vault_config_from_env(
        vault_root,
        &crate::config::ConfigOverrides::default(),
    ) else {
        return Ok(());
    };
    if !config.history.auto_commit {
        return Ok(());
    }
    mark_auto_commit_pending(vault_root)
}

/// Read the pending marker timestamp, if any.
pub fn pending_auto_commit_since(vault_root: &Path) -> Result<Option<SystemTime>, MicaError> {
    let path = pending_path(vault_root)?;
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(MicaError::Io { path, source }),
    };
    let secs = raw.trim().parse::<u64>().map_err(|_| MicaError::Config {
        path,
        message: format!("invalid pending auto-commit marker: {}", raw.trim()),
    })?;
    Ok(Some(UNIX_EPOCH + Duration::from_secs(secs)))
}

/// Remove the pending marker if present.
pub fn clear_auto_commit_pending(vault_root: &Path) -> Result<(), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let path = pending_path(vault_root)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(MicaError::Io { path, source }),
    }
}

/// Run one debounced auto-commit check against the pending marker.
pub fn run_due_auto_commit(
    vault_root: &Path,
    config: &VaultConfig,
    debounce: Duration,
    now: SystemTime,
) -> Result<AutoCommitOutcome, MicaError> {
    let Some(outcome) = due_auto_commit_local(vault_root, config, debounce, now)? else {
        return Ok(skipped("not_enabled"));
    };
    let mut outcome = outcome;
    set_blocked_push_notice(&mut outcome, config);
    if outcome.committed
        && config.history.auto_push
        && let Some(remote) = &config.history.remote
    {
        outcome.push_error = push_vault_remote(vault_root, remote);
    }
    Ok(outcome)
}

/// Like [`run_due_auto_commit`], but performs only the local commit so callers
/// holding a vault write lock can push remotely after releasing it.
pub fn run_due_auto_commit_local(
    vault_root: &Path,
    config: &VaultConfig,
    debounce: Duration,
    now: SystemTime,
) -> Result<AutoCommitOutcome, MicaError> {
    let mut outcome = due_auto_commit_local(vault_root, config, debounce, now)?
        .unwrap_or_else(|| skipped("not_enabled"));
    set_blocked_push_notice(&mut outcome, config);
    Ok(outcome)
}

fn set_blocked_push_notice(outcome: &mut AutoCommitOutcome, config: &VaultConfig) {
    if outcome.committed
        && let Some(reason) = &config.history_auto_push_blocked_reason
    {
        outcome.push_error = Some(reason.clone());
    }
}

fn due_auto_commit_local(
    vault_root: &Path,
    config: &VaultConfig,
    debounce: Duration,
    now: SystemTime,
) -> Result<Option<AutoCommitOutcome>, MicaError> {
    if !vault_root.join(".git").exists() {
        return Ok(None);
    }
    let _lock = crate::store::lock_vault_root(vault_root)?;
    if !config.history.auto_commit {
        clear_auto_commit_pending(vault_root)?;
        return Ok(Some(skipped("disabled")));
    }
    let Some(since) = pending_auto_commit_since(vault_root)? else {
        return Ok(Some(skipped("no_pending")));
    };
    let elapsed = now.duration_since(since).unwrap_or(Duration::ZERO);
    if elapsed < debounce {
        return Ok(Some(skipped("debouncing")));
    }
    let outcome = auto_commit_vault_local_at(vault_root, config, now)?;
    if outcome.committed || outcome.skipped_reason.as_deref() == Some("clean") {
        clear_auto_commit_pending(vault_root)?;
    }
    Ok(Some(outcome))
}

fn skipped(reason: &str) -> AutoCommitOutcome {
    AutoCommitOutcome {
        committed: false,
        changed_files: 0,
        rev: None,
        skipped_reason: Some(reason.to_owned()),
        push_error: None,
    }
}

/// Commit pending vault changes as `mica <mica@localhost>` and optionally push.
///
/// In-progress merge/rebase/cherry-pick/revert states and clean vaults are
/// skipped. Push failures are reported in [`AutoCommitOutcome::push_error`] and
/// never turn a successful local commit into an error.
pub fn auto_commit_vault(
    vault_root: &Path,
    config: &VaultConfig,
) -> Result<AutoCommitOutcome, MicaError> {
    auto_commit_vault_at(vault_root, config, SystemTime::now())
}

/// Commit pending changes with an explicit timestamp used for the commit message.
pub fn auto_commit_vault_at(
    vault_root: &Path,
    config: &VaultConfig,
    now: SystemTime,
) -> Result<AutoCommitOutcome, MicaError> {
    let mut outcome = auto_commit_vault_local_at(vault_root, config, now)?;
    set_blocked_push_notice(&mut outcome, config);
    if outcome.committed
        && config.history.auto_push
        && let Some(remote) = &config.history.remote
    {
        outcome.push_error = push_vault_remote(vault_root, remote);
    }
    Ok(outcome)
}

pub(super) fn auto_commit_vault_local_at(
    vault_root: &Path,
    config: &VaultConfig,
    now: SystemTime,
) -> Result<AutoCommitOutcome, MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    if !vault_root.join(".git").exists() {
        return Ok(skipped("not_enabled"));
    }
    if let Some(op) = detect_git_in_progress(vault_root) {
        return Ok(skipped(&op));
    }
    sync_mica_gitignore(vault_root, &config.attachments.directory)?;
    let staged = stage_allowed_paths(vault_root, false)?;
    let changed_files = staged.len();
    if changed_files == 0 {
        clear_auto_commit_pending(vault_root)?;
        return Ok(skipped("clean"));
    }
    let stamp =
        crate::timezone::format_system_time_in_timezone(now, &config.timezone, "YYYY-MM-DD HH:MM")
            .unwrap_or_else(|_| crate::store::system_time_to_iso8601(now));
    let message = format!("mica: {stamp}, {changed_files} files changed");
    commit_paths(vault_root, &message, &staged)?;
    let rev_output = git_ok(vault_root, &["rev-parse", "HEAD"])?;
    let rev = String::from_utf8_lossy(&rev_output.stdout)
        .trim()
        .to_owned();
    clear_auto_commit_pending(vault_root)?;
    Ok(AutoCommitOutcome {
        committed: true,
        changed_files,
        rev: Some(rev),
        skipped_reason: None,
        push_error: None,
    })
}

/// Push `HEAD` to `remote` outside the vault write lock; failures are returned
/// as a string so callers can record them without failing the local commit.
pub fn push_vault_remote(vault_root: &Path, remote: &str) -> Option<String> {
    if let Err(err) = validate_history_remote_credentials(remote) {
        return Some(mask_sensitive_text(&err.to_string()));
    }
    match git(vault_root, &["push", "--", remote, "HEAD"]) {
        Ok(output) if output.status.success() => None,
        Ok(output) => {
            let message = mask_sensitive_text(String::from_utf8_lossy(&output.stderr).trim());
            Some(if message.is_empty() {
                "git push failed".to_owned()
            } else {
                message
            })
        }
        Err(err) => Some(mask_sensitive_text(&err.to_string())),
    }
}
