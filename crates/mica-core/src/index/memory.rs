//! Pure in-memory vault index with Rayon parallel builds and Tantivy BM25.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rayon::prelude::*;

use crate::config::TokenizerKind;
use crate::error::{Diagnostic, MicaError};
use crate::model::{
    AssetRef, Heading, LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, TaskItem,
};
use crate::parse::{extract_frontmatter, parse_note};
use crate::query::{Backlink, NoteSummary, OutgoingLink};
use crate::resolve::{LinkResolution, LinkResolver, NoteRef};
use crate::store::{ScannedFile, VaultStore};

use super::SyncReport;
use super::plaintext::extract_plain_text;
use super::search::SearchIndex;

/// Everything the index keeps for a single note.
#[derive(Debug, Clone)]
pub struct IndexedNote {
    pub summary: NoteSummary,
    pub headings: Vec<Heading>,
    pub tasks: Vec<TaskItem>,
    pub assets: Vec<AssetRef>,
    pub diagnostics: Vec<Diagnostic>,
    pub raw_links: Vec<LinkOccurrence>,
    pub content_hash: String,
    pub mtime_ns: i64,
    pub size: u64,
}

/// In-memory index over a whole vault: graph, tags, metadata and BM25 search.
pub struct MemoryIndex {
    tokenizer: TokenizerKind,
    notes: BTreeMap<NoteId, IndexedNote>,
    outgoing: BTreeMap<NoteId, Vec<OutgoingLink>>,
    backlinks: BTreeMap<NoteId, Vec<Backlink>>,
    tags: BTreeMap<String, BTreeSet<NoteId>>,
    search: SearchIndex,
}

struct ParsedFile {
    note: IndexedNote,
    plain_body: String,
}

impl MemoryIndex {
    /// Create an empty index with the given tokenizer.
    pub fn new(tokenizer: TokenizerKind) -> Result<Self, MicaError> {
        Ok(Self {
            tokenizer,
            notes: BTreeMap::new(),
            outgoing: BTreeMap::new(),
            backlinks: BTreeMap::new(),
            tags: BTreeMap::new(),
            search: SearchIndex::new(tokenizer)?,
        })
    }

    /// Build the whole index from disk using Rayon-parallel parsing.
    pub fn build(
        store: &VaultStore,
        tokenizer: TokenizerKind,
    ) -> Result<(Self, SyncReport), MicaError> {
        let started = Instant::now();
        let scanned = store.scan_markdown()?;
        let parsed: Vec<ParsedFile> = scanned
            .par_iter()
            .map(|file| parse_scanned(store, file))
            .collect::<Result<Vec<_>, _>>()?;

        let mut notes = BTreeMap::new();
        let mut tags: BTreeMap<String, BTreeSet<NoteId>> = BTreeMap::new();
        let mut docs = Vec::with_capacity(parsed.len());
        for entry in parsed {
            let id = entry.note.summary.id.clone();
            let title = entry.note.summary.title.clone();
            for tag in &entry.note.summary.tags {
                tags.entry(tag.clone()).or_default().insert(id.clone());
            }
            docs.push((id.clone(), title, entry.plain_body));
            notes.insert(id, entry.note);
        }
        let search = SearchIndex::build_batch(tokenizer, &docs)?;
        let mut index = Self {
            tokenizer,
            notes,
            outgoing: BTreeMap::new(),
            backlinks: BTreeMap::new(),
            tags,
            search,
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
    pub fn sync(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError> {
        let started = Instant::now();
        let scanned = store.scan_markdown()?;
        let mut report = SyncReport::default();
        let mut seen: BTreeSet<NoteId> = BTreeSet::new();
        let mut changed_sources: Vec<NoteId> = Vec::new();
        let mut search_updates: Vec<(NoteId, String, String)> = Vec::new();
        let mut full_graph_recompute = false;

        for file in &scanned {
            seen.insert(file.id.clone());
            if let Some(prev) = self.notes.get(&file.id)
                && prev.mtime_ns == file.mtime_ns
                && prev.size == file.size
            {
                report.unchanged += 1;
                continue;
            }
            let (content, hash) = store.read_note(&file.id)?;
            if let Some(prev) = self.notes.get_mut(&file.id)
                && prev.content_hash == hash
            {
                prev.mtime_ns = file.mtime_ns;
                prev.size = file.size;
                report.unchanged += 1;
                continue;
            }
            let parsed = parse_content(file, &content, hash);
            let previous = self.notes.get(&file.id);
            let is_new = previous.is_none();
            let identity_changed = previous.is_some_and(|prev| {
                prev.summary.title != parsed.note.summary.title
                    || prev.summary.aliases != parsed.note.summary.aliases
            });
            if let Some(prev) = self.notes.remove(&file.id) {
                self.remove_tags_for(&prev.summary);
            }
            self.add_tags_for(&parsed.note.summary);
            let id = parsed.note.summary.id.clone();
            let title = parsed.note.summary.title.clone();
            search_updates.push((id.clone(), title, parsed.plain_body));
            self.notes.insert(id.clone(), parsed.note);
            changed_sources.push(id);
            if is_new {
                report.added += 1;
            } else {
                report.updated += 1;
            }
            full_graph_recompute |= is_new || identity_changed;
        }

        let removed_ids: Vec<NoteId> = self
            .notes
            .keys()
            .filter(|id| !seen.contains(*id))
            .cloned()
            .collect();
        for id in removed_ids {
            if let Some(note) = self.notes.remove(&id) {
                self.remove_tags_for(&note.summary);
            }
            self.search.remove(&id)?;
            report.removed += 1;
            full_graph_recompute = true;
        }

        if full_graph_recompute {
            self.rebuild_graph();
            report.links_recomputed = true;
        } else if !changed_sources.is_empty() {
            let resolver = self.build_resolver();
            for id in &changed_sources {
                self.update_source_links(id, &resolver);
            }
            report.links_recomputed = true;
        }
        for (id, title, body) in &search_updates {
            self.search.upsert(id, title, body)?;
        }
        report.duration_ms = elapsed_ms(started);
        Ok(report)
    }

    /// Reparse one note from disk and update its graph edges and search document.
    ///
    /// Returns `false` when the file content is unchanged.
    pub fn upsert_note(&mut self, store: &VaultStore, id: &NoteId) -> Result<bool, MicaError> {
        let (content, hash) = store.read_note(id)?;
        let (timestamps, mtime_ns, size) = file_stat(store, id)?;
        if let Some(prev) = self.notes.get_mut(id)
            && prev.content_hash == hash
        {
            prev.mtime_ns = mtime_ns;
            prev.size = size;
            return Ok(false);
        }
        let parsed = parse_note(id.clone(), &content, Some(timestamps));
        let plain_body = extract_plain_text(extract_frontmatter(&content).body);
        let note = indexed_note_from_parsed(parsed, hash, mtime_ns, size);
        let identity_changed = match self.notes.get(id) {
            Some(prev) => {
                prev.summary.title != note.summary.title
                    || prev.summary.aliases != note.summary.aliases
            }
            None => true,
        };
        if let Some(prev) = self.notes.remove(id) {
            self.remove_tags_for(&prev.summary);
        }
        self.add_tags_for(&note.summary);
        let title = note.summary.title.clone();
        self.notes.insert(id.clone(), note);
        if identity_changed {
            self.rebuild_graph();
        } else {
            let resolver = self.build_resolver();
            self.update_source_links(id, &resolver);
        }
        self.search.upsert(id, &title, &plain_body)?;
        Ok(true)
    }

    /// Remove a note and recompute links that referenced it.
    pub fn remove_note(&mut self, id: &NoteId) -> Result<bool, MicaError> {
        let Some(note) = self.notes.remove(id) else {
            return Ok(false);
        };
        self.remove_tags_for(&note.summary);
        self.search.remove(id)?;
        self.rebuild_graph();
        Ok(true)
    }

    /// BM25 search over note titles and plain-text bodies.
    pub fn search_bm25(&self, query: &str, limit: usize) -> Result<Vec<(NoteId, f64)>, MicaError> {
        self.search.search(query, limit)
    }

    /// All indexed notes keyed by id.
    pub fn notes(&self) -> &BTreeMap<NoteId, IndexedNote> {
        &self.notes
    }

    /// Fetch one indexed note by id.
    pub fn get_note(&self, id: &NoteId) -> Option<&IndexedNote> {
        self.notes.get(id)
    }

    /// Outgoing links of a note in document order.
    pub fn outgoing_links(&self, id: &NoteId) -> &[OutgoingLink] {
        self.outgoing.get(id).map_or(&[], |links| links.as_slice())
    }

    /// Resolved links from other notes pointing at `id`.
    pub fn backlinks(&self, id: &NoteId) -> &[Backlink] {
        self.backlinks.get(id).map_or(&[], |links| links.as_slice())
    }

    /// Tag-to-notes map across the vault.
    pub fn tags(&self) -> &BTreeMap<String, BTreeSet<NoteId>> {
        &self.tags
    }

    fn add_tags_for(&mut self, summary: &NoteSummary) {
        for tag in &summary.tags {
            self.tags
                .entry(tag.clone())
                .or_default()
                .insert(summary.id.clone());
        }
    }

    fn remove_tags_for(&mut self, summary: &NoteSummary) {
        for tag in &summary.tags {
            let mut empty = false;
            if let Some(ids) = self.tags.get_mut(tag) {
                ids.remove(&summary.id);
                empty = ids.is_empty();
            }
            if empty {
                self.tags.remove(tag);
            }
        }
    }

    fn build_resolver(&self) -> LinkResolver {
        LinkResolver::new(self.notes.values().map(|note| NoteRef {
            id: note.summary.id.clone(),
            title: note.summary.title.clone(),
            aliases: note.summary.aliases.clone(),
        }))
    }

    fn rebuild_graph(&mut self) {
        let resolver = self.build_resolver();
        self.outgoing.clear();
        self.backlinks.clear();
        for (id, note) in &self.notes {
            let links = resolve_links(id, note, &resolver);
            for outgoing in &links {
                if let LinkResolution::Resolved { target, .. } = &outgoing.resolution {
                    self.backlinks
                        .entry(target.clone())
                        .or_default()
                        .push(backlink_for(id, &note.summary.title, outgoing));
                }
            }
            self.outgoing.insert(id.clone(), links);
        }
    }

    fn update_source_links(&mut self, id: &NoteId, resolver: &LinkResolver) {
        for links in self.backlinks.values_mut() {
            links.retain(|backlink| &backlink.source_id != id);
        }
        self.backlinks.retain(|_, links| !links.is_empty());
        let Some(note) = self.notes.get(id) else {
            self.outgoing.remove(id);
            return;
        };
        let links = resolve_links(id, note, resolver);
        let source_title = note.summary.title.clone();
        let mut touched: BTreeSet<NoteId> = BTreeSet::new();
        for outgoing in &links {
            if let LinkResolution::Resolved { target, .. } = &outgoing.resolution {
                self.backlinks
                    .entry(target.clone())
                    .or_default()
                    .push(backlink_for(id, &source_title, outgoing));
                touched.insert(target.clone());
            }
        }
        self.outgoing.insert(id.clone(), links);
        for target in touched {
            if let Some(backlinks) = self.backlinks.get_mut(&target) {
                backlinks.sort_by(|left, right| {
                    left.source_id
                        .cmp(&right.source_id)
                        .then(left.span.start.cmp(&right.span.start))
                        .then(left.span.end.cmp(&right.span.end))
                });
            }
        }
    }
}

fn parse_scanned(store: &VaultStore, file: &ScannedFile) -> Result<ParsedFile, MicaError> {
    let (content, hash) = store.read_note(&file.id)?;
    Ok(parse_content(file, &content, hash))
}

fn parse_content(file: &ScannedFile, content: &str, hash: String) -> ParsedFile {
    let parsed = parse_note(file.id.clone(), content, Some(file.timestamps.clone()));
    let plain_body = extract_plain_text(extract_frontmatter(content).body);
    ParsedFile {
        note: indexed_note_from_parsed(parsed, hash, file.mtime_ns, file.size),
        plain_body,
    }
}

fn indexed_note_from_parsed(
    parsed: ParsedNote,
    content_hash: String,
    mtime_ns: i64,
    size: u64,
) -> IndexedNote {
    let tags = parsed.all_tags().into_iter().collect();
    let summary = NoteSummary {
        id: parsed.id.clone(),
        title: parsed.title,
        frontmatter_format: parsed.frontmatter.format,
        tags,
        aliases: parsed.frontmatter.aliases.clone(),
        created: parsed.timestamps.created.clone(),
        updated: parsed.timestamps.updated.clone(),
        extra: parsed.frontmatter.extra.clone(),
    };
    IndexedNote {
        summary,
        headings: parsed.headings,
        tasks: parsed.tasks,
        assets: parsed.assets,
        diagnostics: parsed.diagnostics,
        raw_links: parsed.links,
        content_hash,
        mtime_ns,
        size,
    }
}

fn resolve_links(id: &NoteId, note: &IndexedNote, resolver: &LinkResolver) -> Vec<OutgoingLink> {
    note.raw_links
        .iter()
        .map(|link| OutgoingLink {
            kind: link.kind,
            raw_target: link.raw_target.clone(),
            heading: link.heading.clone(),
            alias: link.alias.clone(),
            resolution: resolver.resolve_link(id, link),
            span: link.span,
        })
        .collect()
}

fn backlink_for(source_id: &NoteId, source_title: &str, outgoing: &OutgoingLink) -> Backlink {
    Backlink {
        source_id: source_id.clone(),
        source_title: source_title.to_owned(),
        raw_target: outgoing.raw_target.clone(),
        heading: outgoing.heading.clone(),
        alias: outgoing.alias.clone(),
        span: outgoing.span,
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn file_stat(store: &VaultStore, id: &NoteId) -> Result<(NoteTimestamps, i64, u64), MicaError> {
    let path = store.root().join(id.as_str());
    let metadata = fs::metadata(&path).map_err(|source| MicaError::Io {
        path: path.clone(),
        source,
    })?;
    let modified = metadata.modified().map_err(|source| MicaError::Io {
        path: path.clone(),
        source,
    })?;
    let timestamps = NoteTimestamps {
        created: metadata.created().ok().map(format_iso8601),
        updated: Some(format_iso8601(modified)),
    };
    Ok((timestamps, system_time_to_nanos(modified), metadata.len()))
}

fn system_time_to_nanos(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_nanos()).unwrap_or(i64::MAX),
        Err(err) => -i64::try_from(err.duration().as_nanos()).unwrap_or(i64::MAX),
    }
}

fn format_iso8601(time: SystemTime) -> String {
    let (days, seconds_of_day) = match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => {
            let secs = i64::try_from(duration.as_secs()).unwrap_or(i64::MAX);
            (secs.div_euclid(86_400), secs.rem_euclid(86_400))
        }
        Err(err) => {
            let secs = i64::try_from(err.duration().as_secs()).unwrap_or(i64::MAX);
            let negative = -secs;
            (negative.div_euclid(86_400), negative.rem_euclid(86_400))
        }
    };
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3600;
    let minute = (seconds_of_day % 3600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}
