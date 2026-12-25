//! Watcher event application and config reload helpers for LiveVault.

use super::*;

impl LiveVault {
    /// Apply one watcher event; returns whether the visible index changed.
    pub fn apply_watch_event(&self, event: VaultWatchEvent) -> Result<bool, MicaError> {
        let retry_pending = self
            .config_diagnostic
            .read()
            .map_err(|_| lock_poisoned())?
            .is_some();
        if retry_pending {
            match self.try_reload_config_atomic() {
                Ok(_) if matches!(event, VaultWatchEvent::ConfigChanged) => return Ok(true),
                Ok(_) => {}
                Err(err) => return Err(err),
            }
        }
        match event {
            VaultWatchEvent::NoteChanged(id) => self.apply_note_changed(id),
            VaultWatchEvent::NoteRemoved(id) => self.apply_note_removed(&id),
            VaultWatchEvent::PathRemoved(_) => self.revalidate_known_notes(),
            VaultWatchEvent::AttachmentChanged(_) => self.apply_attachment_changed(),
            VaultWatchEvent::RescanRequired => {
                self.flag_needs_rebuild()?;
                Ok(false)
            }
            VaultWatchEvent::ConfigChanged => {
                self.try_reload_config_atomic()?;
                Ok(true)
            }
        }
    }

    /// Rebuild the whole index off-lock, replay buffered events, then swap atomically.
    pub fn rebuild_atomic(&self) -> Result<SyncReport, MicaError> {
        let _rebuild = self.lock_rebuild()?;
        let _rebuilding = self.mark_rebuilding()?;
        let guard = self.begin_rebuild()?;
        #[cfg(test)]
        if self
            .fail_next_rebuild
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err(MicaError::Index("injected rebuild failure".to_owned()));
        }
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
        let _write = self.begin_write(PendingEvent::NoteChanged(id.clone()))?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        if is_ignored(&store, &id) {
            return Ok(false);
        }
        if !is_vault_note_file(&store, &id) {
            return index.remove_note(&id);
        }
        match index.upsert_note(&store, &id) {
            Ok(changed) => Ok(changed),
            Err(err) if is_missing_note(&err) => index.remove_note(&id),
            Err(err) => Err(err),
        }
    }

    fn apply_attachment_changed(&self) -> Result<bool, MicaError> {
        let _write = self.begin_write(PendingEvent::FullSync)?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        index.sync_attachments(&store)
    }

    fn revalidate_known_notes(&self) -> Result<bool, MicaError> {
        let _write = self.begin_write(PendingEvent::FullSync)?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        let store = self.store.read().map_err(|_| lock_poisoned())?;
        let missing: Vec<NoteId> = index
            .notes()
            .keys()
            .filter(|id| !is_vault_note_file(&store, id))
            .cloned()
            .collect();
        let mut changed = false;
        for id in missing {
            changed |= index.remove_note(&id)?;
        }
        changed |= index.sync_attachments(&store)?;
        Ok(changed)
    }

    fn try_reload_config_atomic(&self) -> Result<SyncReport, MicaError> {
        match self.reload_config_atomic() {
            Ok(report) => {
                *self
                    .config_diagnostic
                    .write()
                    .map_err(|_| lock_poisoned())? = None;
                Ok(report)
            }
            Err(err) => {
                *self
                    .config_diagnostic
                    .write()
                    .map_err(|_| lock_poisoned())? = Some(FileDiagnostic {
                    path: ".mica.toml".to_owned(),
                    message: err.to_string(),
                });
                Err(err)
            }
        }
    }

    fn apply_note_removed(&self, id: &NoteId) -> Result<bool, MicaError> {
        let _write = self.begin_write(PendingEvent::NoteRemoved(id.clone()))?;
        let current = self.current.load_full();
        let mut index = current.write().map_err(|_| lock_poisoned())?;
        index.remove_note(id)
    }

    fn reload_config_atomic(&self) -> Result<SyncReport, MicaError> {
        let _rebuild = self.lock_rebuild()?;
        self.reload_config_locked(&_rebuild)
    }

    fn reload_config_locked(
        &self,
        _rebuild: &std::sync::MutexGuard<'_, ()>,
    ) -> Result<SyncReport, MicaError> {
        let _rebuilding = self.mark_rebuilding()?;
        let mut guard = self.begin_rebuild()?;
        let (config, _) = resolve_vault_config_from_env(&self.root, &self.cli_overrides)?;
        let store = VaultStore::new(&self.root, &config)?;
        let (mut index, mut report) = VaultIndex::build(&store, config.search.tokenizer)?;
        let _write = self.lock_write()?;
        let pending = self.take_pending(&mut guard)?;
        if replay_events(&mut index, &store, pending)? {
            report.links_recomputed = true;
        }
        *self.store.write().map_err(|_| lock_poisoned())? = store;
        *self.config.write().map_err(|_| lock_poisoned())? = config;
        self.current.store(Arc::new(RwLock::new(index)));
        self.record_rebuild(&report)?;
        Ok(report)
    }
}

fn is_vault_note_file(store: &VaultStore, id: &NoteId) -> bool {
    let path = store.root().join(id.as_str());
    match fs::canonicalize(&path) {
        Ok(canonical) => canonical.starts_with(store.root()) && canonical.is_file(),
        Err(_) => false,
    }
}
