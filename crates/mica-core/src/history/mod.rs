//! Git-backed version history: status, manual init, note history, restore and auto-commit.

mod auto_commit;
mod gitignore;
mod scope;

use std::io::Read;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::VaultStore;

pub use auto_commit::{
    AUTO_COMMIT_DEBOUNCE_SECS, AUTO_COMMIT_PENDING_FILE, auto_commit_vault, auto_commit_vault_at,
    clear_auto_commit_pending, mark_auto_commit_pending, mark_auto_commit_pending_at,
    notify_vault_write, pending_auto_commit_since, push_vault_remote, run_due_auto_commit,
    run_due_auto_commit_local,
};
pub use gitignore::sync_mica_gitignore;
pub use scope::tracked_sensitive_warnings;

use scope::{commit_paths, stage_allowed_paths};

const GIT_AUTHOR_NAME: &str = "mica";
const GIT_AUTHOR_EMAIL: &str = "mica@localhost";

/// Snapshot of version history state for the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryStatus {
    pub enabled: bool,
    pub git_available: bool,
    pub dirty_files: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_progress_op: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_auto_commit_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_push_error: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// One commit touching a note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryCommit {
    pub rev: String,
    pub short_rev: String,
    pub author_name: String,
    pub author_email: String,
    pub timestamp: String,
    pub message: String,
}

/// Content of a note at a specific revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryRevisionContent {
    pub path: NoteId,
    pub rev: String,
    pub content: String,
}

/// Result of restoring a note to an older revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryRestoreReport {
    pub path: NoteId,
    pub rev: String,
    pub restored: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_restore_commit: Option<String>,
}

/// Result of one debounced auto-commit attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoCommitOutcome {
    pub committed: bool,
    pub changed_files: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub push_error: Option<String>,
}

/// Query version history status for `vault_root`.
pub fn history_status(
    vault_root: &Path,
    last_auto_commit_at: Option<String>,
    last_push_error: Option<String>,
) -> Result<HistoryStatus, MicaError> {
    let enabled = vault_root.join(".git").exists();
    let git_available = git_available();
    let in_progress_op = if enabled {
        detect_git_in_progress(vault_root)
    } else {
        None
    };
    let dirty_files = if enabled && git_available {
        porcelain_lines(vault_root)?.len()
    } else {
        0
    };
    let warnings = if enabled && git_available {
        tracked_sensitive_warnings(vault_root)?
    } else {
        Vec::new()
    };
    Ok(HistoryStatus {
        enabled,
        git_available,
        dirty_files,
        in_progress_op,
        last_auto_commit_at,
        last_push_error,
        warnings,
    })
}

/// Initialize a git repository in the vault and create the initial commit.
pub fn init_history(vault_root: &Path, config: &VaultConfig) -> Result<HistoryStatus, MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    if vault_root.join(".git").exists() {
        let has_head = git(vault_root, &["rev-parse", "--verify", "HEAD"])
            .is_ok_and(|output| output.status.success());
        if has_head {
            return Err(MicaError::InvalidOperation(
                "version history is already enabled".to_owned(),
            ));
        }
    } else {
        git_ok(vault_root, &["init", "-q"])?;
    }
    sync_mica_gitignore(vault_root, &config.attachments.directory)?;
    let staged = stage_allowed_paths(vault_root, true)?;
    if !staged.is_empty() {
        commit_paths(vault_root, "mica: initial commit", &staged)?;
    }
    history_status(vault_root, None, None)
}

/// List commits that touched `id`, newest first.
pub fn note_history(
    store: &VaultStore,
    id: &NoteId,
    limit: usize,
) -> Result<Vec<HistoryCommit>, MicaError> {
    ensure_enabled(store.root())?;
    store.resolve_write_path(id)?;
    let limit_arg = limit.to_string();
    let output = git(
        store.root(),
        &[
            "log",
            "--follow",
            "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s",
            "-n",
            &limit_arg,
            "--",
            id.as_str(),
        ],
    )?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("does not have any commits") || stderr.contains("unknown revision") {
            return Ok(Vec::new());
        }
        return Err(MicaError::InvalidOperation(format!(
            "git log failed: {}",
            stderr.trim()
        )));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut commits = Vec::new();
    for line in stdout.lines() {
        if line.is_empty() {
            continue;
        }
        let fields: Vec<&str> = line.splitn(6, '\x1f').collect();
        let [
            rev,
            short_rev,
            author_name,
            author_email,
            timestamp,
            message,
        ] = fields[..]
        else {
            continue;
        };
        commits.push(HistoryCommit {
            rev: rev.to_owned(),
            short_rev: short_rev.to_owned(),
            author_name: author_name.to_owned(),
            author_email: author_email.to_owned(),
            timestamp: timestamp.to_owned(),
            message: message.to_owned(),
        });
    }
    Ok(commits)
}

/// Read the content of `id` at revision `rev`.
pub fn read_note_revision(
    store: &VaultStore,
    id: &NoteId,
    rev: &str,
) -> Result<HistoryRevisionContent, MicaError> {
    validate_rev(rev)?;
    ensure_enabled(store.root())?;
    store.resolve_write_path(id)?;
    let spec = format!("{rev}:{}", id.as_str());
    let output = git(store.root(), &["show", &spec])?;
    if !output.status.success() {
        return Err(MicaError::NoteNotFound(id.clone()));
    }
    let content = String::from_utf8(output.stdout).map_err(|err| {
        MicaError::InvalidOperation(format!("revision content is not UTF-8: {err}"))
    })?;
    Ok(HistoryRevisionContent {
        path: id.clone(),
        rev: rev.to_owned(),
        content,
    })
}

/// Restore `id` to the content stored at `rev`, writing atomically and updating the index.
pub fn restore_note_revision(
    store: &VaultStore,
    index: &mut VaultIndex,
    id: &NoteId,
    rev: &str,
) -> Result<HistoryRestoreReport, MicaError> {
    let mut push_remote = None;
    let report = {
        let _lock = crate::store::lock_vault_root(store.root())?;
        let content = read_note_revision(store, id, rev)?.content;
        let mut pre_restore_commit = None;
        if note_has_uncommitted_changes(store.root(), id)? {
            let (config, _) = crate::config::resolve_vault_config_from_env(
                store.root(),
                &crate::config::ConfigOverrides::default(),
            )?;
            let outcome =
                auto_commit::auto_commit_vault_local_at(store.root(), &config, SystemTime::now())?;
            if outcome.committed {
                pre_restore_commit = outcome.rev;
                if config.history.auto_push {
                    push_remote = config.history.remote.clone();
                }
            } else if outcome.skipped_reason.as_deref() != Some("clean") {
                return Err(MicaError::InvalidOperation(format!(
                    "cannot restore {}: uncommitted changes were not committed ({})",
                    id.as_str(),
                    outcome.skipped_reason.unwrap_or_default()
                )));
            }
        }
        store.write_note_atomic(id, &content)?;
        index.upsert_note(store, id)?;
        HistoryRestoreReport {
            path: id.clone(),
            rev: rev.to_owned(),
            restored: true,
            pre_restore_commit,
        }
    };
    if let Some(remote) = push_remote {
        let _ = push_vault_remote(store.root(), &remote);
    }
    Ok(report)
}

fn note_has_uncommitted_changes(vault_root: &Path, id: &NoteId) -> Result<bool, MicaError> {
    let output = git(vault_root, &["status", "--porcelain", "--", id.as_str()])?;
    Ok(output.status.success() && !String::from_utf8_lossy(&output.stdout).trim().is_empty())
}

fn ensure_enabled(vault_root: &Path) -> Result<(), MicaError> {
    if vault_root.join(".git").exists() {
        Ok(())
    } else {
        Err(MicaError::InvalidOperation(
            "version history is not enabled".to_owned(),
        ))
    }
}

fn validate_rev(rev: &str) -> Result<(), MicaError> {
    let valid = (4..=40).contains(&rev.len()) && rev.bytes().all(|b| b.is_ascii_hexdigit());
    if valid {
        Ok(())
    } else {
        Err(MicaError::InvalidOperation(format!(
            "invalid revision: {rev}"
        )))
    }
}

fn detect_git_in_progress(vault_root: &Path) -> Option<String> {
    let git_dir = vault_root.join(".git");
    let markers = [
        ("MERGE_HEAD", "merge"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ];
    markers
        .iter()
        .find_map(|(marker, name)| git_dir.join(marker).exists().then(|| (*name).to_owned()))
}

const GIT_TIMEOUT: Duration = Duration::from_secs(15);
const GIT_POLL: Duration = Duration::from_millis(20);

/// Build the single hardened `git` command constructor used by all git subprocesses.
pub(crate) fn git_command() -> Command {
    let mut command = Command::new("git");
    command.args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "protocol.ext.allow=never",
        "-c",
        "core.fsmonitor=",
    ]);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("MICA_") {
            command.env_remove(key);
        }
    }
    command
}

fn git_available() -> bool {
    let mut command = git_command();
    command.arg("--version");
    run_git_command(&mut command).is_ok_and(|output| output.status.success())
}

fn git(vault_root: &Path, args: &[&str]) -> Result<Output, MicaError> {
    let mut command = git_command();
    command.current_dir(vault_root).args(args);
    run_git_command(&mut command)
}

fn run_git_command(command: &mut Command) -> Result<Output, MicaError> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|err| MicaError::InvalidOperation(format!("failed to run git: {err}")))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(mut pipe) = stdout {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(mut pipe) = stderr {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(MicaError::InvalidOperation(format!(
                    "git command timed out after {}s",
                    GIT_TIMEOUT.as_secs()
                )));
            }
            Ok(None) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                std::thread::sleep(GIT_POLL.min(remaining));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(MicaError::InvalidOperation(format!(
                    "failed to wait for git: {err}"
                )));
            }
        }
    };
    let stdout = stdout_reader
        .join()
        .map_err(|_| MicaError::InvalidOperation("git stdout reader failed".to_owned()))?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| MicaError::InvalidOperation("git stderr reader failed".to_owned()))?;
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn git_ok(vault_root: &Path, args: &[&str]) -> Result<Output, MicaError> {
    let output = git(vault_root, args)?;
    if output.status.success() {
        Ok(output)
    } else {
        Err(MicaError::InvalidOperation(format!(
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }
}

fn porcelain_lines(vault_root: &Path) -> Result<Vec<String>, MicaError> {
    let output = git_ok(vault_root, &["status", "--porcelain"])?;
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(text
        .lines()
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect())
}

#[cfg(test)]
mod git_command_tests {
    use super::*;

    #[test]
    fn history_status_always_serializes_empty_warnings() {
        // The web client maps over warnings unconditionally; omitting the
        // empty array crashed the history modal into a blank page.
        let status = HistoryStatus {
            enabled: false,
            git_available: true,
            dirty_files: 0,
            in_progress_op: None,
            last_auto_commit_at: None,
            last_push_error: None,
            warnings: Vec::new(),
        };
        let json = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(json["warnings"], serde_json::json!([]));
    }

    #[test]
    fn git_command_disables_hooks_and_strips_mica_env() {
        let probe_a = "MICA_H8_GIT_COMMAND_PROBE_A";
        let probe_b = "MICA_H8_GIT_COMMAND_PROBE_B";
        // SAFETY: this test only writes unique process env keys and restores them before exit.
        unsafe {
            std::env::set_var(probe_a, "secret-a");
            std::env::set_var(probe_b, "secret-b");
        }
        let command = git_command();
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        for expected in [
            "core.hooksPath=/dev/null",
            "protocol.ext.allow=never",
            "core.fsmonitor=",
        ] {
            assert!(args.iter().any(|arg| arg == expected), "{args:?}");
        }
        let envs: Vec<(String, Option<String>)> = command
            .get_envs()
            .map(|(key, value)| {
                (
                    key.to_string_lossy().into_owned(),
                    value.map(|value| value.to_string_lossy().into_owned()),
                )
            })
            .collect();
        for probe in [probe_a, probe_b] {
            assert!(
                envs.iter()
                    .any(|(key, value)| key == probe && value.is_none()),
                "{probe} was not removed: {envs:?}"
            );
        }
        for (key, value) in &envs {
            if key.starts_with("MICA_") {
                assert!(value.is_none(), "{key} was retained");
            }
        }
        // SAFETY: restore the process env keys touched above.
        unsafe {
            std::env::remove_var(probe_a);
            std::env::remove_var(probe_b);
        }
    }
}
