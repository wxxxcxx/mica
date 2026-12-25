//! Index build, incremental sync and single-note upsert/remove operations.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use rayon::prelude::*;

use super::super::attachments::{IndexedAttachment, attachment_search_docs, scan_text_attachments};
use super::super::search::SearchIndex;
use super::super::{FileDiagnostic, SyncReport};
use super::{ParsedFile, VaultIndex, parse_parts};
use crate::config::TokenizerKind;
use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::{ScannedFile, VaultStore};

struct MetadataUpdate {
    id: NoteId,
    mtime_ns: i64,
    size: u64,
}

impl VaultIndex {
    /// Build the whole index from disk using Rayon-parallel parsing.
    pub fn build(
        store: &VaultStore,
        tokenizer: TokenizerKind,
    ) -> Result<(Self, SyncReport), MicaError> {
        let started = Instant::now();
        let scanned = store.scan_markdown()?;
        let results: Vec<Result<ParsedFile, FileDiagnostic>> = scanned
            .par_iter()
            .map(|file| {
                parse_scanned(store, file)
                    .map_err(|err| file_diagnostic(file.id.as_str(), err.to_string()))
            })
            .collect();
        let mut parsed = Vec::new();
        let mut diagnostics = Vec::new();
        for result in results {
            match result {
                Ok(entry) => parsed.push(entry),
                Err(diagnostic) => diagnostics.push(diagnostic),
            }
        }
        diagnostics.sort_by(|left, right| left.path.cmp(&right.path));

        let mut notes = BTreeMap::new();
        let mut tags: BTreeMap<String, BTreeSet<NoteId>> = BTreeMap::new();
        let mut docs = Vec::with_capacity(parsed.len());
        for entry in parsed {
            let id = entry.note.summary.id.clone();
            for tag in &entry.note.summary.tags {
                tags.entry(tag.clone()).or_default().insert(id.clone());
            }
            docs.push((id.clone(), entry.search_title, entry.plain_body));
            notes.insert(id, entry.note);
        }
        let search = SearchIndex::build_batch(tokenizer, &docs)?;
        let scanned_attachments = scan_text_attachments(store)?;
        let attachment_search =
            SearchIndex::build_batch(tokenizer, &attachment_search_docs(&scanned_attachments))?;
        let attachments = scanned_attachments
            .into_iter()
            .map(|item| {
                (
                    item.path.clone(),
                    IndexedAttachment {
                        mtime_ns: item.mtime_ns,
                        size: item.size,
                        content_hash: item.content_hash,
                        text: item.text,
                    },
                )
            })
            .collect();
        let mut index = Self {
            tokenizer,
            notes,
            outgoing: BTreeMap::new(),
            backlinks: BTreeMap::new(),
            tags,
            search,
            attachments,
            attachment_search,
            file_diagnostics: diagnostics,
            needs_rebuild: false,
            #[cfg(test)]
            fail_next_upsert: None,
            #[cfg(test)]
            fail_next_sync: None,
        };
        index.rebuild_graph();
        let report = SyncReport {
            added: index.notes.len(),
            rebuilt: true,
            links_recomputed: true,
            duration_ms: elapsed_ms(started),
            ..SyncReport::default()
        };
        Ok((index, report))
    }

    /// Tokenizer configured for this index.
    pub fn tokenizer(&self) -> TokenizerKind {
        self.tokenizer
    }

    /// Drop everything and rebuild from disk.
    pub fn rebuild(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        let (index, report) = Self::build(store, self.tokenizer)?;
        *self = index;
        Ok(report)
    }

    /// Incrementally synchronize with disk by mtime/size and content hash.
    ///
    /// All changes are staged before the index is mutated; a collection failure
    /// leaves the current index intact and sets `needs_rebuild`.
    pub fn sync(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        match self.sync_staged(store) {
            Ok(report) => {
                self.needs_rebuild = false;
                Ok(report)
            }
            Err(err) => {
                self.needs_rebuild = true;
                Err(err)
            }
        }
    }

    fn sync_staged(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        let started = Instant::now();
        let scanned = store.scan_markdown()?;
        let mut report = SyncReport::default();
        let mut seen: BTreeSet<NoteId> = BTreeSet::new();
        let mut staged: Vec<ParsedFile> = Vec::new();
        let mut metadata_updates: Vec<MetadataUpdate> = Vec::new();
        let mut diagnostics: Vec<FileDiagnostic> = Vec::new();

        for (file_index, file) in scanned.iter().enumerate() {
            #[cfg(not(test))]
            let _ = file_index;
            if let Some(prev) = self.notes.get(&file.id)
                && prev.mtime_ns == file.mtime_ns
                && prev.size == file.size
            {
                seen.insert(file.id.clone());
                report.unchanged += 1;
            } else {
                match store.read_note(&file.id) {
                    Ok((content, hash)) => {
                        seen.insert(file.id.clone());
                        if let Some(prev) = self.notes.get(&file.id)
                            && prev.content_hash == hash
                        {
                            metadata_updates.push(MetadataUpdate {
                                id: file.id.clone(),
                                mtime_ns: file.mtime_ns,
                                size: file.size,
                            });
                            report.unchanged += 1;
                        } else {
                            let parsed = parse_parts(
                                file.id.clone(),
                                &content,
                                hash,
                                file.timestamps.clone(),
                                file.mtime_ns,
                                file.size,
                            );
                            if self.notes.contains_key(&file.id) {
                                report.updated += 1;
                            } else {
                                report.added += 1;
                            }
                            staged.push(parsed);
                        }
                    }
                    Err(err) => {
                        diagnostics.push(file_diagnostic(file.id.as_str(), err.to_string()));
                    }
                }
            }
            #[cfg(test)]
            if file_index == 0
                && let Some(message) = self.fail_next_sync.take()
            {
                return Err(MicaError::Index(message));
            }
        }
        diagnostics.sort_by(|left, right| left.path.cmp(&right.path));
        let removed_ids: Vec<NoteId> = self
            .notes
            .keys()
            .filter(|id| !seen.contains(*id))
            .cloned()
            .collect();
        report.removed = removed_ids.len();
        let changed_any = !staged.is_empty() || !removed_ids.is_empty();

        for update in metadata_updates {
            if let Some(note) = self.notes.get_mut(&update.id) {
                note.mtime_ns = update.mtime_ns;
                note.size = update.size;
            }
        }
        for parsed in staged {
            self.apply_parsed(parsed)?;
        }
        for id in removed_ids {
            self.search.remove(&id)?;
            if let Some(note) = self.notes.remove(&id) {
                self.remove_tags_for(&note.summary);
            }
        }
        if changed_any {
            self.rebuild_graph();
            report.links_recomputed = true;
        }
        self.sync_attachments(store)?;
        self.file_diagnostics = diagnostics;
        report.duration_ms = elapsed_ms(started);
        Ok(report)
    }

    /// Reparse one note from disk and update its graph edges and search document.
    ///
    /// Returns `false` when the file content is unchanged.
    pub fn upsert_note(&mut self, store: &VaultStore, id: &NoteId) -> Result<bool, MicaError> {
        if store.is_template_id(id) {
            return self.remove_note(id);
        }
        #[cfg(test)]
        if let Some(message) = self.fail_next_upsert.take() {
            return Err(MicaError::Index(message));
        }
        let (content, hash) = store.read_note(id)?;
        let stat = store.stat_note(id)?;
        if let Some(prev) = self.notes.get_mut(id)
            && prev.content_hash == hash
        {
            prev.mtime_ns = stat.mtime_ns;
            prev.size = stat.size;
            return Ok(false);
        }
        let parsed = parse_parts(
            id.clone(),
            &content,
            hash,
            stat.timestamps.clone(),
            stat.mtime_ns,
            stat.size,
        );
        let (parsed_id, _is_new, identity_changed) = self.apply_parsed(parsed)?;
        if identity_changed {
            self.rebuild_graph();
        } else {
            let resolver = self.build_resolver();
            self.update_source_links(&parsed_id, &resolver);
        }
        Ok(true)
    }

    /// Remove a note and recompute links that referenced it.
    pub fn remove_note(&mut self, id: &NoteId) -> Result<bool, MicaError> {
        if !self.notes.contains_key(id) {
            return Ok(false);
        }
        self.search.remove(id)?;
        let Some(note) = self.notes.remove(id) else {
            return Ok(false);
        };
        self.remove_tags_for(&note.summary);
        self.rebuild_graph();
        Ok(true)
    }
}

fn parse_scanned(store: &VaultStore, file: &ScannedFile) -> Result<ParsedFile, MicaError> {
    let (content, hash) = store.read_note(&file.id)?;
    Ok(parse_parts(
        file.id.clone(),
        &content,
        hash,
        file.timestamps.clone(),
        file.mtime_ns,
        file.size,
    ))
}

fn file_diagnostic(path: &str, message: String) -> FileDiagnostic {
    FileDiagnostic {
        path: path.to_owned(),
        message,
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}
