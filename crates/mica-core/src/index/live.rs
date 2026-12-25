//! Daemon-facing live vault: lock-free reads, serialized writes and atomic full rebuilds.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::SystemTime;

use arc_swap::ArcSwap;

use crate::config::{
    ConfigOverrides, ResolvedVaultConfig, VaultConfig, VaultConfigPatch, persist_config_rendered,
    plan_config_patch, resolve_vault_config_from_env,
};
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::{VaultStore, VaultWatchEvent, system_time_to_iso8601};

use super::{FileDiagnostic, IndexStatus, SyncReport, VaultIndex};

#[path = "live_events.rs"]
mod live_events;

/// Internal event buffered while a full rebuild is in flight.
///
/// Kept separate from [`VaultWatchEvent`] so config reloads never enter the buffer
/// and external rescan requests map onto an internal full sync instead of a rebuild.
enum PendingEvent {
    NoteChanged(NoteId),
    NoteRemoved(NoteId),
    FullSync,
}

/// Mutable bookkeeping behind [`LiveVault::index_status`].
struct RebuildMeta {
    last_rebuilt_at: String,
    last_rebuild_duration_ms: u64,
    rebuilding: bool,
    needs_rebuild: bool,
}

/// Concurrent vault coordinator for long-running modes such as `mica serve`.
///
/// Readers clone the current index pointer from an [`ArcSwap`] and take a
/// shared read lock, so they never block on a full rebuild. Writers serialize
/// on `write_lock`; events arriving while a rebuild is in flight are buffered
/// and replayed onto the fresh index before it becomes visible.
pub struct LiveVault {
    root: PathBuf,
    current: ArcSwap<RwLock<VaultIndex>>,
    store: RwLock<VaultStore>,
    config: RwLock<VaultConfig>,
    cli_overrides: ConfigOverrides,
    write_lock: Mutex<()>,
    rebuild_lock: Mutex<()>,
    pending_events: Mutex<Option<Vec<PendingEvent>>>,
    status: RwLock<RebuildMeta>,
    config_diagnostic: RwLock<Option<FileDiagnostic>>,
    #[cfg(test)]
    fail_next_reload: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    fail_next_rebuild: std::sync::atomic::AtomicBool,
}

impl LiveVault {
    /// Open the vault at `root`, building the initial in-memory index.
    pub fn open(root: impl AsRef<Path>) -> Result<(Self, SyncReport), MicaError> {
        Self::open_with_overrides(root, ConfigOverrides::default())
    }

    /// Open the vault with programmatic CLI overrides layered above env and file config.
    pub fn open_with_overrides(
        root: impl AsRef<Path>,
        cli_overrides: ConfigOverrides,
    ) -> Result<(Self, SyncReport), MicaError> {
        let root = root.as_ref();
        let (config, _) = resolve_vault_config_from_env(root, &cli_overrides)?;
        let store = VaultStore::new(root, &config)?;
        let (index, report) = VaultIndex::build(&store, config.search.tokenizer)?;
        let status = RebuildMeta {
            last_rebuilt_at: system_time_to_iso8601(SystemTime::now()),
            last_rebuild_duration_ms: report.duration_ms,
            rebuilding: false,
            needs_rebuild: false,
        };
        Ok((
            Self::from_parts(root, store, config, cli_overrides, index, status),
            report,
        ))
    }

    /// Open the vault with an empty index so a watcher can start buffering events
    /// before the caller runs the initial [`Self::rebuild_atomic`] build.
    pub fn open_deferred(root: impl AsRef<Path>) -> Result<Self, MicaError> {
        let root = root.as_ref();
        let cli_overrides = ConfigOverrides::default();
        let (config, _) = resolve_vault_config_from_env(root, &cli_overrides)?;
        let store = VaultStore::new(root, &config)?;
        let index = VaultIndex::new(config.search.tokenizer)?;
        let status = RebuildMeta {
            last_rebuilt_at: system_time_to_iso8601(SystemTime::now()),
            last_rebuild_duration_ms: 0,
            rebuilding: false,
            needs_rebuild: false,
        };
        Ok(Self::from_parts(
            root,
            store,
            config,
            cli_overrides,
            index,
            status,
        ))
    }

    fn from_parts(
        root: &Path,
        store: VaultStore,
        config: VaultConfig,
        cli_overrides: ConfigOverrides,
        index: VaultIndex,
        status: RebuildMeta,
    ) -> Self {
        Self {
            root: root.to_path_buf(),
            current: ArcSwap::from_pointee(RwLock::new(index)),
            store: RwLock::new(store),
            config: RwLock::new(config),
            cli_overrides,
            write_lock: Mutex::new(()),
            rebuild_lock: Mutex::new(()),
            pending_events: Mutex::new(None),
            status: RwLock::new(status),
            config_diagnostic: RwLock::new(None),
            #[cfg(test)]
            fail_next_reload: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            fail_next_rebuild: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// Canonical vault root path.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Snapshot the current vault configuration.
    pub fn config(&self) -> Result<VaultConfig, MicaError> {
        let config = self.config.read().map_err(|_| lock_poisoned())?;
        Ok(config.clone())
    }

    /// Resolve the current config with per-field source metadata.
    pub fn resolved_config(&self) -> Result<ResolvedVaultConfig, MicaError> {
        let (_, resolved) = resolve_vault_config_from_env(&self.root, &self.cli_overrides)?;
        Ok(resolved)
    }

    /// Apply a config patch to `.mica/config.toml` and atomically reload the live vault.
    ///
    /// The replacement store/index is built and validated in memory before the
    /// config file is persisted, so a reload failure leaves both file and memory unchanged.
    pub fn update_config(&self, patch: VaultConfigPatch) -> Result<ResolvedVaultConfig, MicaError> {
        let _rebuild = self.lock_rebuild()?;
        let lock_store = self.store.read().map_err(|_| lock_poisoned())?.clone();
        let _file_lock = lock_store.lock_writes()?;
        let (config, rendered) = plan_config_patch(
            &self.root,
            &self.cli_overrides,
            |k| std::env::var(k).ok(),
            &patch,
        )?;
        let _rebuilding = self.mark_rebuilding()?;
        let mut guard = self.begin_rebuild()?;
        let store = VaultStore::new(&self.root, &config)?;
        let (mut index, mut report) = VaultIndex::build(&store, config.search.tokenizer)?;
        #[cfg(test)]
        if self
            .fail_next_reload
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err(MicaError::Index("injected reload failure".to_owned()));
        }
        let _write = self.lock_write()?;
        let pending = self.take_pending(&mut guard)?;
        if replay_events(&mut index, &store, pending)? {
            report.links_recomputed = true;
        }
        persist_config_rendered(&self.root, &rendered)?;
        let (effective_config, resolved) =
            resolve_vault_config_from_env(&self.root, &self.cli_overrides)?;
        *self.store.write().map_err(|_| lock_poisoned())? = store;
        *self.config.write().map_err(|_| lock_poisoned())? = effective_config;
        self.current.store(Arc::new(RwLock::new(index)));
        self.record_rebuild(&report)?;
        if self.root.join(".git").exists() {
            crate::history::sync_mica_gitignore(&self.root, &config.attachments.directory)?;
        }
        Ok(resolved)
    }

    /// Run a read-only operation against the current index without blocking rebuilds.
    pub fn with_read<R>(
        &self,
        f: impl FnOnce(&VaultStore, &VaultIndex, &VaultConfig) -> Result<R, MicaError>,
    ) -> Result<R, MicaError> {
        let current = self.current.load_full();
        let index = current.read().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        let config = self.config.read().map_err(|_| lock_poisoned())?;
        f(&store, &index, &config)
    }

    /// Snapshot the live index status: note count, last rebuild metadata and flags.
    pub fn index_status(&self) -> Result<IndexStatus, MicaError> {
        let note_count = {
            let current = self.current.load_full();
            let index = current.read().map_err(|_| lock_poisoned())?;
            index.notes().len()
        };
        let meta = self.status.read().map_err(|_| lock_poisoned())?;
        let (index_needs_rebuild, mut diagnostics) = {
            let current = self.current.load_full();
            let index = current.read().map_err(|_| lock_poisoned())?;
            (index.needs_rebuild(), index.diagnostics().to_vec())
        };
        if let Some(diagnostic) = self
            .config_diagnostic
            .read()
            .map_err(|_| lock_poisoned())?
            .clone()
        {
            diagnostics.push(diagnostic);
        }
        Ok(IndexStatus {
            note_count,
            last_rebuilt_at: meta.last_rebuilt_at.clone(),
            last_rebuild_duration_ms: meta.last_rebuild_duration_ms,
            rebuilding: meta.rebuilding,
            needs_rebuild: meta.needs_rebuild || index_needs_rebuild,
            diagnostics,
        })
    }

    /// Run a write operation serialized against watcher events and rebuild swaps.
    pub fn with_write<R>(
        &self,
        f: impl FnOnce(&VaultStore, &mut VaultIndex, &VaultConfig) -> Result<R, MicaError>,
    ) -> Result<R, MicaError> {
        let lock_store = self.store.read().map_err(|_| lock_poisoned())?.clone();
        let _file_lock = lock_store.lock_writes()?;
        let _write = self.begin_write(PendingEvent::FullSync)?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        let config = self.config.read().map_err(|_| lock_poisoned())?;
        f(&store, &mut index, &config)
    }

    /// Run an incremental sync against disk and clear `needs_rebuild` on success.
    fn sync_incremental(&self) -> Result<bool, MicaError> {
        // Serialize with swap completion so an in-flight rebuild replays the
        // full sync onto the fresh index before it becomes visible.
        let _write = self.begin_write(PendingEvent::FullSync)?;
        {
            let mut meta = self.status.write().map_err(|_| lock_poisoned())?;
            meta.needs_rebuild = true;
        }
        let report = {
            let current = self.current.load_full();
            let mut index = current.write().map_err(|_| lock_poisoned())?;
            let store = self.store.read().map_err(|_| lock_poisoned())?.clone();
            index.sync(&store)?
        };
        let mut meta = self.status.write().map_err(|_| lock_poisoned())?;
        meta.needs_rebuild = false;
        drop(meta);
        Ok(report.added + report.updated + report.removed > 0 || report.links_recomputed)
    }

    fn mark_rebuilding(&self) -> Result<RebuildGuard<'_>, MicaError> {
        let mut meta = self.status.write().map_err(|_| lock_poisoned())?;
        meta.rebuilding = true;
        drop(meta);
        Ok(RebuildGuard {
            status: &self.status,
        })
    }

    fn record_rebuild(&self, report: &SyncReport) -> Result<(), MicaError> {
        let mut meta = self.status.write().map_err(|_| lock_poisoned())?;
        meta.last_rebuilt_at = system_time_to_iso8601(SystemTime::now());
        meta.last_rebuild_duration_ms = report.duration_ms;
        meta.needs_rebuild = false;
        Ok(())
    }

    fn begin_rebuild(&self) -> Result<PendingGuard<'_>, MicaError> {
        let _write = self.lock_write()?;
        let mut pending = self.pending_events.lock().map_err(|_| lock_poisoned())?;
        *pending = Some(Vec::new());
        Ok(PendingGuard::new(&self.pending_events))
    }

    fn finish_rebuild(
        &self,
        mut index: VaultIndex,
        store: &VaultStore,
        mut report: SyncReport,
        mut guard: PendingGuard<'_>,
    ) -> Result<SyncReport, MicaError> {
        let _write = self.lock_write()?;
        let pending = self.take_pending(&mut guard)?;
        if replay_events(&mut index, store, pending)? {
            report.links_recomputed = true;
        }
        self.current.store(Arc::new(RwLock::new(index)));
        self.record_rebuild(&report)?;
        Ok(report)
    }

    /// Acquire the write lock and record `event` if a rebuild is in flight.
    fn begin_write(&self, event: PendingEvent) -> Result<std::sync::MutexGuard<'_, ()>, MicaError> {
        let guard = self.lock_write()?;
        let mut slot = self.pending_events.lock().map_err(|_| lock_poisoned())?;
        if let Some(buffer) = slot.as_mut() {
            buffer.push(event);
        }
        Ok(guard)
    }

    fn take_pending(&self, guard: &mut PendingGuard<'_>) -> Result<Vec<PendingEvent>, MicaError> {
        let mut slot = self.pending_events.lock().map_err(|_| lock_poisoned())?;
        let events = slot.take().unwrap_or_default();
        guard.disarm();
        Ok(events)
    }

    fn lock_write(&self) -> Result<std::sync::MutexGuard<'_, ()>, MicaError> {
        self.write_lock.lock().map_err(|_| lock_poisoned())
    }

    fn lock_rebuild(&self) -> Result<std::sync::MutexGuard<'_, ()>, MicaError> {
        self.rebuild_lock.lock().map_err(|_| lock_poisoned())
    }
}

/// Resets the `rebuilding` flag when a rebuild exits, on success or error.
struct RebuildGuard<'a> {
    status: &'a RwLock<RebuildMeta>,
}

impl Drop for RebuildGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut meta) = self.status.write() {
            meta.rebuilding = false;
        }
    }
}

/// Clears the pending-event slot if a rebuild fails before taking ownership.
struct PendingGuard<'a> {
    pending: &'a Mutex<Option<Vec<PendingEvent>>>,
    armed: bool,
}

impl<'a> PendingGuard<'a> {
    fn new(pending: &'a Mutex<Option<Vec<PendingEvent>>>) -> Self {
        Self {
            pending,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Ok(mut slot) = self.pending.lock() {
            *slot = None;
        }
    }
}

fn replay_events(
    index: &mut VaultIndex,
    store: &VaultStore,
    events: Vec<PendingEvent>,
) -> Result<bool, MicaError> {
    let mut changed = false;
    for event in events {
        match event {
            PendingEvent::NoteChanged(id) => {
                if is_ignored(store, &id) {
                    continue;
                }
                match index.upsert_note(store, &id) {
                    Ok(updated) => changed |= updated,
                    Err(err) if is_missing_note(&err) => changed |= index.remove_note(&id)?,
                    Err(err) => return Err(err),
                }
            }
            PendingEvent::NoteRemoved(id) => changed |= index.remove_note(&id)?,
            PendingEvent::FullSync => {
                let report = index.sync(store)?;
                changed |= report.added + report.updated + report.removed > 0;
            }
        }
    }
    Ok(changed)
}

fn is_ignored(store: &VaultStore, id: &NoteId) -> bool {
    let rel = Path::new(id.as_str());
    store.is_ignored_rel(rel) || store.is_template_rel(rel)
}

fn is_missing_note(err: &MicaError) -> bool {
    match err {
        MicaError::NoteNotFound(_) => true,
        MicaError::Io { source, .. } => source.kind() == std::io::ErrorKind::NotFound,
        _ => false,
    }
}

fn lock_poisoned() -> MicaError {
    MicaError::Index("vault lock poisoned".to_owned())
}

#[cfg(test)]
#[path = "live_tests.rs"]
mod tests;
