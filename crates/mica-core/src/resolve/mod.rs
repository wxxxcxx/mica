//! Pure in-memory link disambiguation for vault notes.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::model::{LinkOccurrence, NoteId, ParsedNote};

/// Minimal projection of a parsed note required for link resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteRef {
    pub id: NoteId,
    pub title: String,
    pub aliases: Vec<String>,
}

impl From<&ParsedNote> for NoteRef {
    fn from(note: &ParsedNote) -> Self {
        Self {
            id: note.id.clone(),
            title: note.title.clone(),
            aliases: note.frontmatter.aliases.clone(),
        }
    }
}

/// Outcome of resolving a single link target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LinkResolution {
    Resolved {
        target: NoteId,
        heading: Option<String>,
    },
    Broken,
    Ambiguous {
        candidates: Vec<NoteId>,
    },
}

type Index = BTreeMap<String, BTreeSet<NoteId>>;

/// Pre-built, case-insensitive index over all notes in a vault.
#[derive(Debug, Clone, Default)]
pub struct LinkResolver {
    by_path: BTreeMap<String, NoteId>,
    by_stem: Index,
    by_alias: Index,
    by_title: Index,
}

impl LinkResolver {
    /// Build a resolver from note references.
    pub fn new(notes: impl IntoIterator<Item = NoteRef>) -> Self {
        let mut resolver = Self::default();
        for note in notes {
            let NoteRef { id, title, aliases } = note;
            resolver
                .by_path
                .entry(id.normalized_key())
                .or_insert_with(|| id.clone());
            insert_key(&mut resolver.by_stem, &id.stem().to_lowercase(), &id);
            for alias in aliases {
                insert_key(&mut resolver.by_alias, &alias.trim().to_lowercase(), &id);
            }
            insert_key(&mut resolver.by_title, &title.trim().to_lowercase(), &id);
        }
        resolver
    }

    /// Resolve a parsed link occurrence from `source`.
    pub fn resolve_link(&self, source: &NoteId, link: &LinkOccurrence) -> LinkResolution {
        self.resolve_target(source, &link.raw_target, link.heading.as_deref())
    }

    /// Resolve a raw target (and optional heading anchor) from `source`.
    pub fn resolve_target(
        &self,
        source: &NoteId,
        raw_target: &str,
        heading: Option<&str>,
    ) -> LinkResolution {
        let target = raw_target.trim().replace('\\', "/");
        if target.is_empty() {
            return LinkResolution::Broken;
        }
        let anchor = heading.map(str::to_owned);
        if let Some(found) = self.resolve_path(source, &target, &anchor) {
            return found;
        }
        if target.contains('/') {
            return LinkResolution::Broken;
        }
        let stem_key = strip_md_suffix(&target).to_lowercase();
        if let Some(found) = self.resolve_index(&self.by_stem, &stem_key, &anchor) {
            return found;
        }
        let key = target.to_lowercase();
        if let Some(found) = self.resolve_index(&self.by_alias, &key, &anchor) {
            return found;
        }
        if let Some(found) = self.resolve_index(&self.by_title, &key, &anchor) {
            return found;
        }
        LinkResolution::Broken
    }

    fn resolve_path(
        &self,
        source: &NoteId,
        target: &str,
        anchor: &Option<String>,
    ) -> Option<LinkResolution> {
        for candidate in path_candidates(source, target) {
            if let Some(id) = self.by_path.get(&candidate) {
                return Some(LinkResolution::Resolved {
                    target: id.clone(),
                    heading: anchor.clone(),
                });
            }
            if !candidate.ends_with(".md") {
                let with_ext = format!("{candidate}.md");
                if let Some(id) = self.by_path.get(&with_ext) {
                    return Some(LinkResolution::Resolved {
                        target: id.clone(),
                        heading: anchor.clone(),
                    });
                }
            }
        }
        None
    }

    fn resolve_index(
        &self,
        index: &Index,
        key: &str,
        anchor: &Option<String>,
    ) -> Option<LinkResolution> {
        if key.is_empty() {
            return None;
        }
        let ids = index.get(key)?;
        if ids.len() == 1 {
            let target = ids.iter().next()?.clone();
            return Some(LinkResolution::Resolved {
                target,
                heading: anchor.clone(),
            });
        }
        Some(LinkResolution::Ambiguous {
            candidates: ids.iter().cloned().collect(),
        })
    }
}

fn insert_key(index: &mut Index, key: &str, id: &NoteId) {
    if key.is_empty() {
        return;
    }
    index.entry(key.to_owned()).or_default().insert(id.clone());
}

/// Strip a trailing `.md` suffix (case-insensitive).
fn strip_md_suffix(value: &str) -> &str {
    match value.len().checked_sub(3) {
        Some(cut) if value.is_char_boundary(cut) && value[cut..].eq_ignore_ascii_case(".md") => {
            &value[..cut]
        }
        _ => value,
    }
}

/// Produce normalized lowercase lookup keys for path-based resolution.
fn path_candidates(source: &NoteId, target: &str) -> Vec<String> {
    let mut raw_candidates = Vec::new();
    if let Some(root_target) = target.strip_prefix('/') {
        raw_candidates.push(root_target.to_owned());
    } else {
        let parent = source.parent_dir();
        if parent.is_empty() {
            raw_candidates.push(target.to_owned());
        } else {
            raw_candidates.push(format!("{parent}/{target}"));
        }
        raw_candidates.push(target.to_owned());
    }
    let mut candidates: Vec<String> = Vec::new();
    for raw in raw_candidates {
        if let Some(normalized) = normalize_path(&raw)
            && !candidates.contains(&normalized)
        {
            candidates.push(normalized);
        }
    }
    candidates
}

/// Normalize a `/`-separated path, rejecting any escape above the vault root.
fn normalize_path(path: &str) -> Option<String> {
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            other => segments.push(other),
        }
    }
    if segments.is_empty() {
        return None;
    }
    Some(segments.join("/").to_lowercase())
}
