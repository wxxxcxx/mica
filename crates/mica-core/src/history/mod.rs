//! Git-backed version history: status, manual init, note history, restore and auto-commit.

mod gitignore;

use std::path::Path;
use std::process::{Command, Output};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::{VaultStore, system_time_to_iso8601};

pub use gitignore::sync_mica_gitignore;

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
    Ok(HistoryStatus {
        enabled,
        git_available,
        dirty_files,
        in_progress_op,
        last_auto_commit_at,
        last_push_error,
    })
}

/// Initialize a git repository in the vault and create the initial commit.
pub fn init_history(vault_root: &Path, config: &VaultConfig) -> Result<HistoryStatus, MicaError> {
    if vault_root.join(".git").exists() {
        return Err(MicaError::InvalidOperation(
            "version history is already enabled".to_owned(),
        ));
    }
    git_ok(vault_root, &["init", "-q"])?;
    sync_mica_gitignore(vault_root, &config.attachments.dir)?;
    git_ok(vault_root, &["add", "-A"])?;
    if !porcelain_lines(vault_root)?.is_empty() {
        commit_all(vault_root, "mica: initial commit")?;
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
    let content = read_note_revision(store, id, rev)?.content;
    store.write_note_atomic(id, &content)?;
    index.upsert_note(store, id)?;
    Ok(HistoryRestoreReport {
        path: id.clone(),
        rev: rev.to_owned(),
        restored: true,
    })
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
    if !vault_root.join(".git").exists() {
        return Ok(AutoCommitOutcome {
            committed: false,
            changed_files: 0,
            rev: None,
            skipped_reason: Some("not_enabled".to_owned()),
            push_error: None,
        });
    }
    if let Some(op) = detect_git_in_progress(vault_root) {
        return Ok(AutoCommitOutcome {
            committed: false,
            changed_files: 0,
            rev: None,
            skipped_reason: Some(op),
            push_error: None,
        });
    }
    sync_mica_gitignore(vault_root, &config.attachments.dir)?;
    git_ok(vault_root, &["add", "-A"])?;
    let changed_files = porcelain_lines(vault_root)?.len();
    if changed_files == 0 {
        return Ok(AutoCommitOutcome {
            committed: false,
            changed_files: 0,
            rev: None,
            skipped_reason: Some("clean".to_owned()),
            push_error: None,
        });
    }
    let timestamp = system_time_to_iso8601(SystemTime::now());
    let message = format!("mica: {timestamp}, {changed_files} files changed");
    commit_all(vault_root, &message)?;
    let rev_output = git_ok(vault_root, &["rev-parse", "HEAD"])?;
    let rev = String::from_utf8_lossy(&rev_output.stdout)
        .trim()
        .to_owned();
    let mut push_error = None;
    if config.history.auto_push
        && let Some(remote) = &config.history.remote
    {
        let push = git(vault_root, &["push", remote, "HEAD"])?;
        if !push.status.success() {
            push_error = Some(String::from_utf8_lossy(&push.stderr).trim().to_owned());
        }
    }
    Ok(AutoCommitOutcome {
        committed: true,
        changed_files,
        rev: Some(rev),
        skipped_reason: None,
        push_error,
    })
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

fn git_available() -> bool {
    Command::new("git")
        .arg("--version")
        .output()
        .is_ok_and(|output| output.status.success())
}

fn git(vault_root: &Path, args: &[&str]) -> Result<Output, MicaError> {
    Command::new("git")
        .current_dir(vault_root)
        .args(args)
        .output()
        .map_err(|err| MicaError::InvalidOperation(format!("failed to run git: {err}")))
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

fn commit_all(vault_root: &Path, message: &str) -> Result<(), MicaError> {
    let name_arg = format!("user.name={GIT_AUTHOR_NAME}");
    let email_arg = format!("user.email={GIT_AUTHOR_EMAIL}");
    git_ok(
        vault_root,
        &[
            "-c", &name_arg, "-c", &email_arg, "commit", "-q", "-m", message,
        ],
    )?;
    Ok(())
}
