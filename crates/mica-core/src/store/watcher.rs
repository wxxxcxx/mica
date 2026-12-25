//! Debounced filesystem watcher translating raw events into vault events.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEvent, Debouncer, new_debouncer};

use crate::config::CONFIG_FILE_NAME;
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::VaultStore;

/// A single debounced batch touching this many markdown files emits [`VaultWatchEvent::RescanRequired`].
const RESCAN_BATCH_THRESHOLD: usize = 50;

/// Semantic vault change emitted by [`VaultWatcher`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultWatchEvent {
    NoteChanged(NoteId),
    NoteRemoved(NoteId),
    /// A non-markdown path disappeared (for example a deleted folder); recheck known notes.
    PathRemoved(String),
    /// A file under `attachments.dir` was created, modified, renamed or removed.
    AttachmentChanged(String),
    ConfigChanged,
    RescanRequired,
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
        let mut tracker = BatchTracker::new(debounce);
        let mut debouncer = new_debouncer(debounce, move |result: DebounceEventResult| {
            for event in tracker.collapse(&filter_store, result) {
                if sender.send(event).is_err() {
                    break;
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

/// Collapses bursts of markdown changes into a single rescan request.
///
/// The debouncer may deliver one burst across consecutive callbacks, so the
/// tracker counts distinct markdown note ids seen within one debounce window.
struct BatchTracker {
    window: Duration,
    recent: BTreeMap<NoteId, Instant>,
}

impl BatchTracker {
    fn new(window: Duration) -> Self {
        Self {
            window,
            recent: BTreeMap::new(),
        }
    }

    fn collapse(
        &mut self,
        store: &VaultStore,
        result: DebounceEventResult,
    ) -> Vec<VaultWatchEvent> {
        let Ok(raw_events) = result else {
            self.recent.clear();
            return vec![VaultWatchEvent::RescanRequired];
        };
        let events = collect_events(store, raw_events);
        let now = Instant::now();
        self.recent
            .retain(|_, seen| now.saturating_duration_since(*seen) <= self.window);
        for event in &events {
            match event {
                VaultWatchEvent::NoteChanged(id) | VaultWatchEvent::NoteRemoved(id) => {
                    self.recent.insert(id.clone(), now);
                }
                VaultWatchEvent::PathRemoved(_)
                | VaultWatchEvent::AttachmentChanged(_)
                | VaultWatchEvent::ConfigChanged
                | VaultWatchEvent::RescanRequired => {}
            }
        }
        if self.recent.len() < RESCAN_BATCH_THRESHOLD {
            return events;
        }
        self.recent.clear();
        let mut collapsed: Vec<VaultWatchEvent> = events
            .into_iter()
            .filter(|event| matches!(event, VaultWatchEvent::ConfigChanged))
            .collect();
        collapsed.push(VaultWatchEvent::RescanRequired);
        collapsed
    }
}

fn collect_events(store: &VaultStore, raw_events: Vec<DebouncedEvent>) -> Vec<VaultWatchEvent> {
    let mut events = Vec::new();
    for raw in raw_events {
        for event in classify_all(store, &raw.path) {
            if !events.contains(&event) {
                events.push(event);
            }
        }
    }
    events
}

fn classify_all(store: &VaultStore, abs_path: &Path) -> Vec<VaultWatchEvent> {
    let Ok(rel) = abs_path.strip_prefix(store.root()) else {
        return Vec::new();
    };
    if rel == Path::new(CONFIG_FILE_NAME) {
        return vec![VaultWatchEvent::ConfigChanged];
    }
    if super::has_ignored_segment(rel) || store.is_ignored_rel(rel) || store.is_template_rel(rel) {
        return Vec::new();
    }
    let rel_text = rel.to_string_lossy().replace('\\', "/");
    let attachments_dir = store.attachments_dir();
    let in_attachments =
        rel_text == attachments_dir || rel_text.starts_with(&format!("{attachments_dir}/"));
    let mut events = Vec::new();
    if in_attachments {
        if abs_path.is_dir() {
            return Vec::new();
        }
        events.push(VaultWatchEvent::AttachmentChanged(rel_text.clone()));
    }
    if !super::is_markdown_path(rel) {
        if !in_attachments && !abs_path.exists() {
            events.push(VaultWatchEvent::PathRemoved(rel_text));
        }
        return events;
    }
    let Some(rel_str) = rel.to_str() else {
        return events;
    };
    let Some(id) = NoteId::new(rel_str.to_owned()).ok() else {
        return events;
    };
    let canonical = fs::canonicalize(store.root().join(rel)).ok();
    match canonical {
        Some(path) if path.starts_with(store.root()) && path.is_file() => {
            events.push(VaultWatchEvent::NoteChanged(id));
        }
        _ => events.push(VaultWatchEvent::NoteRemoved(id)),
    }
    events
}

fn watch_error(err: notify::Error) -> MicaError {
    MicaError::Watch(err.to_string())
}
