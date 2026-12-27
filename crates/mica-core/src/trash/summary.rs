//! Trash entry preview summaries, derived at list time.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::index::plaintext::extract_plain_text;
use crate::parse::extract_frontmatter;

use super::{CONTENT_NAME, TrashEntry, TrashItemKind};

/// Preview text for one trash entry: the note body's plain text
/// (frontmatter and Markdown stripped, leading title removed), or for
/// a folder the names of the notes it contains. Best-effort: any read
/// failure yields `None` rather than failing the whole listing.
pub(super) fn entry_summary(entry_dir: &Path, entry: &TrashEntry) -> Option<String> {
    let content = entry_dir.join(CONTENT_NAME);
    match entry.kind {
        TrashItemKind::Note => {
            // Cap the read: a summary never needs the whole note, and
            // lossy decoding keeps a multi-byte char cut at the cap
            // from voiding the preview.
            let mut bytes = Vec::new();
            fs::File::open(&content)
                .ok()?
                .take(64 * 1024)
                .read_to_end(&mut bytes)
                .ok()?;
            let raw = String::from_utf8_lossy(&bytes);
            let text = extract_plain_text(extract_frontmatter(&raw).body);
            let text = match &entry.title {
                Some(title) if !title.is_empty() => {
                    text.strip_prefix(title.as_str()).unwrap_or(&text).trim_start()
                }
                _ => text.as_str(),
            };
            truncate_summary(text)
        }
        TrashItemKind::Folder => {
            let mut names = Vec::new();
            collect_note_stems(&content, &mut names, 4);
            if names.is_empty() {
                return None;
            }
            let more = names.len() > 3;
            names.truncate(3);
            let mut summary = names.join(" · ");
            if more {
                summary.push_str(" …");
            }
            Some(summary)
        }
    }
}

fn collect_note_stems(dir: &Path, out: &mut Vec<String>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = read_dir.flatten().map(|item| item.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= limit {
            return;
        }
        // Never follow symlinks: a trashed folder may contain one
        // pointing back at itself.
        let is_dir = fs::symlink_metadata(&path)
            .map(|meta| meta.file_type().is_dir())
            .unwrap_or(false);
        if is_dir {
            collect_note_stems(&path, out, limit);
        } else if path.extension().is_some_and(|ext| ext == "md")
            && let Some(stem) = path.file_stem().and_then(|stem| stem.to_str())
        {
            out.push(stem.to_owned());
        }
    }
}

fn truncate_summary(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 140;
    if text.chars().count() <= MAX_CHARS {
        return Some(text.to_owned());
    }
    let cut: String = text.chars().take(MAX_CHARS).collect();
    Some(format!("{}…", cut.trim_end()))
}
