//! Daemon-facing live vault: lock-free reads, serialized writes and atomic full rebuilds.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use arc_swap::ArcSwap;

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::{VaultStore, VaultWatchEvent};

use super::{SyncReport, VaultIndex};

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
    write_lock: Mutex<()>,
    rebuild_lock: Mutex<()>,
    pending_events: Mutex<Option<Vec<VaultWatchEvent>>>,
}

impl LiveVault {
    /// Open the vault at `root`, building the initial in-memory index.
    pub fn open(root: impl AsRef<Path>) -> Result<(Self, SyncReport), MicaError> {
        let root = root.as_ref();
        let config = VaultConfig::load(root)?;
        let store = VaultStore::new(root, &config)?;
        let (index, report) = VaultIndex::build(&store, config.search.tokenizer)?;
        let vault = Self {
            root: store.root().to_path_buf(),
            current: ArcSwap::from_pointee(RwLock::new(index)),
            store: RwLock::new(store),
            config: RwLock::new(config),
            write_lock: Mutex::new(()),
            rebuild_lock: Mutex::new(()),
            pending_events: Mutex::new(None),
        };
        Ok((vault, report))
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

    /// Run a write operation serialized against watcher events and rebuild swaps.
    pub fn with_write<R>(
        &self,
        f: impl FnOnce(&VaultStore, &mut VaultIndex, &VaultConfig) -> Result<R, MicaError>,
    ) -> Result<R, MicaError> {
        let _write = self.lock_write()?;
        self.buffer_while_rebuilding(VaultWatchEvent::RescanRequired)?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        let config = self.config.read().map_err(|_| lock_poisoned())?;
        f(&store, &mut index, &config)
    }

    /// Apply one watcher event; returns whether the visible index changed.
    pub fn apply_watch_event(&self, event: VaultWatchEvent) -> Result<bool, MicaError> {
        match event {
            VaultWatchEvent::NoteChanged(id) => self.apply_note_changed(id),
            VaultWatchEvent::NoteRemoved(id) => self.apply_note_removed(&id),
            VaultWatchEvent::RescanRequired => {
                self.rebuild_atomic()?;
                Ok(true)
            }
            VaultWatchEvent::ConfigChanged => {
                self.reload_config_atomic()?;
                Ok(true)
            }
        }
    }

    /// Rebuild the whole index off-lock, replay buffered events, then swap atomically.
    pub fn rebuild_atomic(&self) -> Result<SyncReport, MicaError> {
        let _rebuild = self.lock_rebuild()?;
        let guard = self.begin_rebuild()?;
        let store = self.store.read().map_err(|_| lock_poisoned())?.clone();
        let tokenizer = self
            .config
            .read()
            .map_err(|_| lock_poisoned())?
            .search
            .tokenizer;
        let (index, report) = VaultIndex::build(&store, tokenizer)?;
        self.finish_rebuild(index, &store, report, guard)
    }

    fn apply_note_changed(&self, id: NoteId) -> Result<bool, MicaError> {
        let _write = self.lock_write()?;
        self.buffer_while_rebuilding(VaultWatchEvent::NoteChanged(id.clone()))?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        match index.upsert_note(&store, &id) {
            Ok(changed) => Ok(changed),
            Err(err) if is_missing_note(&err) => index.remove_note(&id),
            Err(err) => Err(err),
        }
    }

    fn apply_note_removed(&self, id: &NoteId) -> Result<bool, MicaError> {
        let _write = self.lock_write()?;
        self.buffer_while_rebuilding(VaultWatchEvent::NoteRemoved(id.clone()))?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        index.remove_note(id)
    }

    fn reload_config_atomic(&self) -> Result<SyncReport, MicaError> {
        let _rebuild = self.lock_rebuild()?;
        let mut guard = self.begin_rebuild()?;
        let config = VaultConfig::load(&self.root)?;
        let store = VaultStore::new(&self.root, &config)?;
        let (mut index, mut report) = VaultIndex::build(&store, config.search.tokenizer)?;
        let _write = self.lock_write()?;
        let pending = {
            let mut slot = self.pending_events.lock().map_err(|_| lock_poisoned())?;
            let events = slot.take().unwrap_or_default();
            guard.disarm();
            events
        };
        if replay_events(&mut index, &store, pending)? {
            report.links_recomputed = true;
        }
        *self.store.write().map_err(|_| lock_poisoned())? = store;
        *self.config.write().map_err(|_| lock_poisoned())? = config;
        self.current.store(Arc::new(RwLock::new(index)));
        Ok(report)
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
        let pending = {
            let mut slot = self.pending_events.lock().map_err(|_| lock_poisoned())?;
            let events = slot.take().unwrap_or_default();
            guard.disarm();
            events
        };
        if replay_events(&mut index, store, pending)? {
            report.links_recomputed = true;
        }
        self.current.store(Arc::new(RwLock::new(index)));
        Ok(report)
    }

    fn buffer_while_rebuilding(&self, event: VaultWatchEvent) -> Result<(), MicaError> {
        let mut slot = self.pending_events.lock().map_err(|_| lock_poisoned())?;
        if let Some(buffer) = slot.as_mut() {
            buffer.push(event);
        }
        Ok(())
    }

    fn lock_write(&self) -> Result<std::sync::MutexGuard<'_, ()>, MicaError> {
        self.write_lock.lock().map_err(|_| lock_poisoned())
    }

    fn lock_rebuild(&self) -> Result<std::sync::MutexGuard<'_, ()>, MicaError> {
        self.rebuild_lock.lock().map_err(|_| lock_poisoned())
    }
}

/// Clears the pending-event slot if a rebuild fails before taking ownership.
struct PendingGuard<'a> {
    pending: &'a Mutex<Option<Vec<VaultWatchEvent>>>,
    armed: bool,
}

impl<'a> PendingGuard<'a> {
    fn new(pending: &'a Mutex<Option<Vec<VaultWatchEvent>>>) -> Self {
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
    events: Vec<VaultWatchEvent>,
) -> Result<bool, MicaError> {
    let mut changed = false;
    for event in events {
        match event {
            VaultWatchEvent::NoteChanged(id) => {
                if is_ignored(store, &id) {
                    continue;
                }
                match index.upsert_note(store, &id) {
                    Ok(updated) => changed |= updated,
                    Err(err) if is_missing_note(&err) => changed |= index.remove_note(&id)?,
                    Err(err) => return Err(err),
                }
            }
            VaultWatchEvent::NoteRemoved(id) => changed |= index.remove_note(&id)?,
            VaultWatchEvent::RescanRequired => {
                let report = index.sync(store)?;
                changed |= report.added + report.updated + report.removed > 0;
            }
            VaultWatchEvent::ConfigChanged => {}
        }
    }
    Ok(changed)
}

fn is_ignored(store: &VaultStore, id: &NoteId) -> bool {
    store.is_ignored_rel(Path::new(id.as_str()))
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
