//! Human-readable output and JSON emitting helpers for remote command responses.

use mica_core::{AttachmentInfo, AuditReport, TrashEntry, TrashItemKind, VaultGraph};
use serde::Serialize;
use serde_json::Value;

use crate::commands::{CommandError, display_timestamp, print_json, to_json};

pub(super) fn emit<T: Serialize>(value: &T) -> Result<(), CommandError> {
    print_json(&to_json(value)?);
    Ok(())
}

pub(super) fn str_field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(super) fn print_rename(value: &Value, dry_run: bool) {
    let from = str_field(value, "from");
    let to = str_field(value, "to");
    if dry_run {
        println!(
            "plan: {from} -> {to} ({} link edits)",
            array_len(value, "link_edits")
        );
        print_link_edits(value);
        print_blockers(value);
    } else {
        println!(
            "renamed {from} -> {to} ({} links rewritten across {} notes)",
            u64_field(value, "rewritten_links"),
            array_len(value, "updated_notes"),
        );
        print_index_warning(value);
    }
}

pub(super) fn print_move(value: &Value, dry_run: bool) {
    let from = str_field(value, "from");
    let to = str_field(value, "to");
    let kind = if bool_field(value, "is_folder") {
        "folder"
    } else {
        "note"
    };
    if dry_run {
        println!(
            "plan: {kind} {from} -> {to} ({} notes, {} link edits)",
            array_len(value, "moved_notes"),
            array_len(value, "link_edits"),
        );
        print_link_edits(value);
        print_blockers(value);
    } else {
        println!(
            "moved {kind} {from} -> {to} ({} notes, {} links rewritten across {} notes)",
            array_len(value, "moved_notes"),
            u64_field(value, "rewritten_links"),
            array_len(value, "updated_notes"),
        );
        print_index_warning(value);
    }
}

fn print_link_edits(value: &Value) {
    let Some(edits) = value.get("link_edits").and_then(Value::as_array) else {
        return;
    };
    for edit in edits {
        let span = edit.get("span");
        let start = span
            .and_then(|span| span.get("start"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let end = span
            .and_then(|span| span.get("end"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        println!(
            "  {}: {} -> {} (bytes {start}..{end})",
            str_field(edit, "source_id"),
            str_field(edit, "old_target"),
            str_field(edit, "new_target"),
        );
    }
}

fn print_blockers(value: &Value) {
    let Some(blockers) = value.get("ambiguous_blockers").and_then(Value::as_array) else {
        return;
    };
    if blockers.is_empty() {
        return;
    }
    println!("ambiguous blockers: {}", blockers.len());
    for blocker in blockers {
        let candidates: Vec<&str> = blocker
            .get("candidates")
            .and_then(Value::as_array)
            .map(|items| items.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        println!(
            "  {} -> {} (candidates: {})",
            str_field(blocker, "source_id"),
            str_field(blocker, "raw_target"),
            candidates.join(", "),
        );
    }
}

pub(super) fn print_audit(report: &AuditReport) {
    let summary = &report.summary;
    println!("Notes: {}", summary.total_notes);
    println!("Broken links: {}", summary.broken_link_count);
    println!("Ambiguous links: {}", summary.ambiguous_link_count);
    println!("Orphan notes: {}", summary.orphan_count);
    println!("Isolated notes: {}", summary.isolated_count);
    println!("Missing assets: {}", summary.missing_asset_count);
    println!("Parse diagnostics: {}", summary.diagnostic_count);
}

pub(super) fn output_tag_op(value: &Value, json: bool) -> Result<(), CommandError> {
    if json {
        return emit(value);
    }
    print_tag_op(value);
    Ok(())
}

fn print_tag_op(value: &Value) {
    let op = str_field(value, "op");
    let from = join_str_array(value.get("from"));
    let target = value
        .get("to")
        .and_then(Value::as_str)
        .unwrap_or("(deleted)");
    if let Some(notes) = value.get("affected_notes").and_then(Value::as_array) {
        println!("plan {op}: {from} -> {target} ({} notes)", notes.len());
        for note in notes {
            println!(
                "  {}: frontmatter={} inline={}",
                str_field(note, "note_id"),
                bool_field(note, "frontmatter_changed"),
                u64_field(note, "inline_edits"),
            );
        }
        return;
    }
    println!(
        "{op}: {from} -> {target} ({} notes, {} frontmatter, {} inline)",
        array_len(value, "updated_notes"),
        u64_field(value, "frontmatter_updates"),
        u64_field(value, "inline_updates"),
    );
    print_index_warning(value);
}

fn print_index_warning(value: &Value) {
    if let Some(warning) = value.get("index_warning").and_then(Value::as_str) {
        eprintln!("mica: warning: {warning}");
    }
}

fn join_str_array(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
}

pub(super) fn print_search_hits(value: &Value) {
    let Some(hits) = value.as_array() else {
        return;
    };
    for hit in hits {
        println!("{}\t{}", str_field(hit, "path"), str_field(hit, "title"));
        if let Some(snippet) = hit.get("snippet").and_then(Value::as_str) {
            println!("  {snippet}");
        }
    }
}

pub(super) fn print_graph(graph: &VaultGraph) {
    println!("Nodes: {}", graph.nodes.len());
    println!("Edges: {}", graph.edges.len());
    for edge in &graph.edges {
        println!("{} -> {} [{}]", edge.source, edge.target, edge.status);
    }
}

pub(super) fn print_trash_entry(entry: &TrashEntry) {
    let kind = match entry.kind {
        TrashItemKind::Note => "note",
        TrashItemKind::Folder => "folder",
    };
    let title = entry.title.as_deref().unwrap_or("-");
    println!(
        "{} {} {} deleted_at={} title={}",
        entry.id,
        kind,
        entry.original_path,
        display_timestamp(&entry.deleted_at),
        title,
    );
}

pub(super) fn print_attachment(item: &AttachmentInfo) {
    let refs: Vec<&str> = item.referenced_by.iter().map(|id| id.as_str()).collect();
    let refs = if refs.is_empty() {
        "-".to_owned()
    } else {
        refs.join(",")
    };
    println!(
        "{} size={} orphan={} referenced_by={refs}",
        item.path, item.size, item.is_orphan,
    );
}

fn bool_field(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn u64_field(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn array_len(value: &Value, key: &str) -> usize {
    value.get(key).and_then(Value::as_array).map_or(0, Vec::len)
}

pub(super) fn encode_component(raw: &str) -> String {
    percent_encode(raw, false)
}

pub(super) fn encode_path_value(raw: &str) -> String {
    raw.split('/')
        .map(|segment| {
            if segment == "." || segment == ".." {
                segment.replace('.', "%2E")
            } else {
                percent_encode(segment, false)
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn percent_encode(raw: &str, keep_slash: bool) -> String {
    let mut out = String::new();
    for byte in raw.bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'.' | b'_' | b'~')
            || (keep_slash && byte == b'/');
        if keep {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
