//! Pure in-memory vault index with Rayon parallel builds and Tantivy BM25.

use crate::config::TokenizerKind;
use crate::error::{Diagnostic, MicaError};
use crate::model::{
    AssetRef, Heading, LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, TaskItem,
};
use crate::parse::{extract_frontmatter, parse_note};
use crate::query::{Backlink, NoteSummary, OutgoingLink};
use crate::resolve::{LinkResolution, LinkResolver, NoteRef};
use std::collections::{BTreeMap, BTreeSet};

use super::FileDiagnostic;
use super::attachments::{IndexedAttachment, attachment_title, scan_text_attachments};
use crate::store::VaultStore;

#[path = "memory_sync.rs"]
mod memory_sync;
use super::plaintext::{excerpt_from_plain_text, extract_plain_text};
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
pub struct VaultIndex {
    tokenizer: TokenizerKind,
    notes: BTreeMap<NoteId, IndexedNote>,
    outgoing: BTreeMap<NoteId, Vec<OutgoingLink>>,
    backlinks: BTreeMap<NoteId, Vec<Backlink>>,
    tags: BTreeMap<String, BTreeSet<NoteId>>,
    search: SearchIndex,
    attachments: BTreeMap<String, IndexedAttachment>,
    attachment_search: SearchIndex,
    file_diagnostics: Vec<FileDiagnostic>,
    needs_rebuild: bool,
    #[cfg(test)]
    pub(crate) fail_next_upsert: Option<String>,
    #[cfg(test)]
    pub(crate) fail_next_sync: Option<String>,
}

struct ParsedFile {
    note: IndexedNote,
    plain_body: String,
    search_title: String,
}

impl VaultIndex {
    /// Create an empty index with the given tokenizer.
    pub fn new(tokenizer: TokenizerKind) -> Result<Self, MicaError> {
        Ok(Self {
            tokenizer,
            notes: BTreeMap::new(),
            outgoing: BTreeMap::new(),
            backlinks: BTreeMap::new(),
            tags: BTreeMap::new(),
            search: SearchIndex::new(tokenizer)?,
            attachments: BTreeMap::new(),
            attachment_search: SearchIndex::new(tokenizer)?,
            file_diagnostics: Vec::new(),
            needs_rebuild: false,
            #[cfg(test)]
            fail_next_upsert: None,
            #[cfg(test)]
            fail_next_sync: None,
        })
    }

    /// BM25 search over note titles and plain-text bodies.
    pub fn search_bm25(&self, query: &str, limit: usize) -> Result<Vec<(NoteId, f64)>, MicaError> {
        self.search.search(query, limit)
    }

    /// BM25 search over indexed text attachments, returning attachment paths and scores.
    pub fn search_attachments_bm25(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<(String, f64)>, MicaError> {
        Ok(self
            .attachment_search
            .search(query, limit)?
            .into_iter()
            .map(|(id, score)| (id.as_str().to_owned(), score))
            .collect())
    }

    /// Indexed plain text of one attachment, used for snippets.
    pub fn attachment_text(&self, path: &str) -> Option<&str> {
        self.attachments.get(path).map(|item| item.text.as_str())
    }

    /// Paths of all indexed text attachments.
    pub fn attachment_paths(&self) -> Vec<String> {
        self.attachments.keys().cloned().collect()
    }

    /// Incrementally rescan text attachments under the configured attachments directory.
    pub fn sync_attachments(&mut self, store: &VaultStore) -> Result<bool, MicaError> {
        let scanned = scan_text_attachments(store)?;
        let seen: BTreeSet<String> = scanned.iter().map(|item| item.path.clone()).collect();
        let mut changed = false;
        for item in scanned {
            if let Some(prev) = self.attachments.get(&item.path)
                && prev.mtime_ns == item.mtime_ns
                && prev.size == item.size
            {
                continue;
            }
            if let Some(prev) = self.attachments.get(&item.path)
                && prev.content_hash == item.content_hash
            {
                if let Some(existing) = self.attachments.get_mut(&item.path) {
                    existing.mtime_ns = item.mtime_ns;
                    existing.size = item.size;
                }
                continue;
            }
            let id = NoteId::new(item.path.clone())?;
            self.attachment_search
                .upsert(&id, &attachment_title(&item.path), &item.text)?;
            self.attachments.insert(
                item.path.clone(),
                IndexedAttachment {
                    mtime_ns: item.mtime_ns,
                    size: item.size,
                    content_hash: item.content_hash,
                    text: item.text,
                },
            );
            changed = true;
        }
        let removed: Vec<String> = self
            .attachments
            .keys()
            .filter(|path| !seen.contains(*path))
            .cloned()
            .collect();
        for path in removed {
            let id = NoteId::new(path.clone())?;
            self.attachment_search.remove(&id)?;
            self.attachments.remove(&path);
            changed = true;
        }
        Ok(changed)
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

    /// Non-fatal file diagnostics collected during the last build/sync.
    pub fn diagnostics(&self) -> &[FileDiagnostic] {
        &self.file_diagnostics
    }

    /// Whether the last sync failed during collection and needs a rebuild/retry.
    pub fn needs_rebuild(&self) -> bool {
        self.needs_rebuild
    }

    /// Sync a stale index before destructive work; refuse if sync or diagnostics fail.
    pub(crate) fn ensure_destructive_ready(&mut self, store: &VaultStore) -> Result<(), MicaError> {
        if self.needs_rebuild {
            self.sync(store)?;
        }
        if !self.file_diagnostics.is_empty() {
            return Err(MicaError::InvalidOperation(format!(
                "index has {} diagnostic(s); rebuild the index before destructive operations",
                self.file_diagnostics.len()
            )));
        }
        Ok(())
    }

    fn apply_parsed(&mut self, parsed: ParsedFile) -> Result<(NoteId, bool, bool), MicaError> {
        let id = parsed.note.summary.id.clone();
        let title = parsed.note.summary.title.clone();
        let aliases = parsed.note.summary.aliases.clone();
        self.search
            .upsert(&id, &parsed.search_title, &parsed.plain_body)?;
        let previous = self.replace_note(parsed.note);
        let is_new = previous.is_none();
        let identity_changed = match &previous {
            Some(prev) => prev.summary.title != title || prev.summary.aliases != aliases,
            None => true,
        };
        Ok((id, is_new, identity_changed))
    }

    fn replace_note(&mut self, note: IndexedNote) -> Option<IndexedNote> {
        let id = note.summary.id.clone();
        let previous = self.notes.remove(&id);
        if let Some(prev) = &previous {
            self.remove_tags_for(&prev.summary);
        }
        self.add_tags_for(&note.summary);
        self.notes.insert(id, note);
        previous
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
            push_backlinks(&mut self.backlinks, id, &note.summary.title, &links);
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
        let touched = push_backlinks(&mut self.backlinks, id, &source_title, &links);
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

fn parse_parts(
    id: NoteId,
    content: &str,
    hash: String,
    timestamps: NoteTimestamps,
    mtime_ns: i64,
    size: u64,
) -> ParsedFile {
    let parsed = parse_note(id, content, Some(timestamps));
    let plain_body = extract_plain_text(extract_frontmatter(content).body);
    let search_title = search_title_for(&parsed);
    let excerpt = excerpt_from_plain_text(&plain_body, &parsed.title);
    ParsedFile {
        note: indexed_note_from_parsed(parsed, excerpt, hash, mtime_ns, size),
        plain_body,
        search_title,
    }
}

/// Only index an explicit title (frontmatter or H1); never the filename stem fallback.
fn search_title_for(parsed: &ParsedNote) -> String {
    let has_title = parsed
        .frontmatter
        .title
        .as_deref()
        .is_some_and(|title| !title.is_empty())
        || parsed
            .headings
            .iter()
            .any(|heading| heading.level == 1 && !heading.text.is_empty());
    if has_title {
        parsed.title.clone()
    } else {
        String::new()
    }
}

fn indexed_note_from_parsed(
    parsed: ParsedNote,
    excerpt: String,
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
        cover: parsed.frontmatter.cover.clone(),
        icon: parsed.frontmatter.icon.clone(),
        favorite: parsed.frontmatter.favorite,
        excerpt,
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

fn push_backlinks(
    backlinks: &mut BTreeMap<NoteId, Vec<Backlink>>,
    source_id: &NoteId,
    source_title: &str,
    links: &[OutgoingLink],
) -> BTreeSet<NoteId> {
    let mut touched = BTreeSet::new();
    for outgoing in links {
        if let LinkResolution::Resolved { target, .. } = &outgoing.resolution {
            backlinks
                .entry(target.clone())
                .or_default()
                .push(backlink_for(source_id, source_title, outgoing));
            touched.insert(target.clone());
        }
    }
    touched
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
