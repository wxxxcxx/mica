//! Debounced filesystem watcher translating raw events into vault events.

use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEvent, Debouncer, new_debouncer};

use crate::config::CONFIG_FILE_NAME;
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::VaultStore;

/// Semantic vault change emitted by [`VaultWatcher`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultWatchEvent {
    NoteChanged(NoteId),
    NoteRemoved(NoteId),
    ConfigChanged,
}

/// Running debounced watcher; dropping it stops watching.
pub struct VaultWatcher {
    _debouncer: Debouncer<RecommendedWatcher>,
}

impl VaultWatcher {
    /// Start recursively watching `store`'s vault root with `debounce` timeout.
    pub fn start(
        store: VaultStore,
        debounce: Duration,
    ) -> Result<(Self, Receiver<VaultWatchEvent>), MicaError> {
        let (sender, receiver) = mpsc::channel();
        let filter_store = store.clone();
        let mut debouncer = new_debouncer(debounce, move |result: DebounceEventResult| {
            if let Ok(raw_events) = result {
                for event in collect_events(&filter_store, raw_events) {
                    if sender.send(event).is_err() {
                        break;
                    }
                }
            }
        })
        .map_err(watch_error)?;
        debouncer
            .watcher()
            .watch(store.root(), RecursiveMode::Recursive)
            .map_err(watch_error)?;
        Ok((
            Self {
                _debouncer: debouncer,
            },
            receiver,
        ))
    }
}

fn collect_events(store: &VaultStore, raw_events: Vec<DebouncedEvent>) -> Vec<VaultWatchEvent> {
    let mut events = Vec::new();
    for raw in raw_events {
        let Some(event) = classify(store, &raw.path) else {
            continue;
        };
        if !events.contains(&event) {
            events.push(event);
        }
    }
    events
}

fn classify(store: &VaultStore, abs_path: &Path) -> Option<VaultWatchEvent> {
    let rel = abs_path.strip_prefix(store.root()).ok()?;
    if rel == Path::new(CONFIG_FILE_NAME) {
        return Some(VaultWatchEvent::ConfigChanged);
    }
    if has_ignored_segment(rel) || store.is_ignored_rel(rel) {
        return None;
    }
    if !is_markdown(rel) {
        return None;
    }
    let id = NoteId::new(rel.to_str()?).ok()?;
    let canonical = fs::canonicalize(store.root().join(rel)).ok();
    match canonical {
        Some(path) if path.starts_with(store.root()) && path.is_file() => {
            Some(VaultWatchEvent::NoteChanged(id))
        }
        Some(_) => None,
        None => Some(VaultWatchEvent::NoteRemoved(id)),
    }
}

fn has_ignored_segment(rel: &Path) -> bool {
    rel.components().any(|component| match component {
        Component::Normal(name) => super::is_hard_ignored(name),
        _ => false,
    })
}

fn is_markdown(rel: &Path) -> bool {
    rel.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn watch_error(err: notify::Error) -> MicaError {
    MicaError::Watch(err.to_string())
}
