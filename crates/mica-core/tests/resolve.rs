//! Public-API tests for the in-memory link resolver.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use mica_core::{
    LinkKind, LinkOccurrence, LinkResolution, LinkResolver, NoteId, NoteRef, ParsedNote, Span,
    parse_note,
};

fn note_id(path: &str) -> NoteId {
    NoteId::new(path).unwrap()
}

fn note_ref(path: &str, title: &str, aliases: &[&str]) -> NoteRef {
    NoteRef {
        id: note_id(path),
        title: title.to_string(),
        aliases: aliases.iter().map(|alias| alias.to_string()).collect(),
    }
}

fn occurrence(target: &str, heading: Option<&str>) -> LinkOccurrence {
    LinkOccurrence {
        kind: LinkKind::Wiki,
        raw_target: target.to_string(),
        heading: heading.map(str::to_string),
        alias: None,
        span: Span { start: 0, end: 0 },
    }
}

fn resolved(path: &str) -> LinkResolution {
    LinkResolution::Resolved {
        target: note_id(path),
        heading: None,
    }
}

fn resolved_with_heading(path: &str, heading: &str) -> LinkResolution {
    LinkResolution::Resolved {
        target: note_id(path),
        heading: Some(heading.to_string()),
    }
}

fn ambiguous(paths: &[&str]) -> LinkResolution {
    LinkResolution::Ambiguous {
        candidates: paths.iter().map(|path| note_id(path)).collect(),
    }
}

#[test]
fn resolves_relative_paths_with_dot_and_parent_segments() {
    let resolver = LinkResolver::new([
        note_ref("notes/sibling.md", "Sibling", &[]),
        note_ref("notes/sub/child.md", "Child", &[]),
        note_ref("root.md", "Root", &[]),
    ]);
    let source = note_id("notes/sub/src.md");

    assert_eq!(
        resolver.resolve_target(&source, "./child", None),
        resolved("notes/sub/child.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "../sibling.md", None),
        resolved("notes/sibling.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "../sibling", None),
        resolved("notes/sibling.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "../../root", None),
        resolved("root.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "/root.md", None),
        resolved("root.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "child.md", None),
        resolved("notes/sub/child.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "sub/child.md", None),
        LinkResolution::Broken
    );
}

#[test]
fn parent_segment_escaping_vault_root_is_broken() {
    let resolver = LinkResolver::new([
        note_ref("root.md", "Root", &[]),
        note_ref("notes/a.md", "A", &[]),
    ]);
    let source = note_id("notes/a.md");
    assert_eq!(
        resolver.resolve_target(&source, "../../root", None),
        LinkResolution::Broken
    );
    assert_eq!(
        resolver.resolve_target(&source, "../../../anything", None),
        LinkResolution::Broken
    );
}

#[test]
fn explicit_path_miss_never_falls_back_to_stem_alias_or_title() {
    let resolver = LinkResolver::new([note_ref(
        "notes/target.md",
        "missing",
        &["missing", "other"],
    )]);
    let source = note_id("notes/src.md");

    assert_eq!(
        resolver.resolve_target(&source, "elsewhere/target", None),
        LinkResolution::Broken
    );
    assert_eq!(
        resolver.resolve_target(&source, "dir/missing", None),
        LinkResolution::Broken
    );
    assert_eq!(
        resolver.resolve_target(&source, "/other/target.md", None),
        LinkResolution::Broken
    );
}

#[test]
fn unique_stem_matches_case_insensitively_with_or_without_md_suffix() {
    let resolver = LinkResolver::new([note_ref("Notes/Rust.md", "Rust Language", &[])]);
    let source = note_id("other/src.md");

    assert_eq!(
        resolver.resolve_target(&source, "rust", None),
        resolved("Notes/Rust.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "RUST.MD", None),
        resolved("Notes/Rust.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "  rust  ", None),
        resolved("Notes/Rust.md")
    );
}

#[test]
fn duplicate_stems_are_ambiguous_sorted_and_path_disambiguates() {
    let resolver = LinkResolver::new([
        note_ref("z/dup.md", "Zed", &[]),
        note_ref("a/dup.md", "Alpha", &[]),
        note_ref("b/dup.md", "Beta", &[]),
    ]);
    let source = note_id("c/src.md");

    assert_eq!(
        resolver.resolve_target(&source, "dup", None),
        ambiguous(&["a/dup.md", "b/dup.md", "z/dup.md"])
    );
    assert_eq!(
        resolver.resolve_target(&source, "../z/dup.md", None),
        resolved("z/dup.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "/b/dup", None),
        resolved("b/dup.md")
    );
    // A sibling path wins over the globally ambiguous stem.
    let sibling_source = note_id("a/src.md");
    assert_eq!(
        resolver.resolve_target(&sibling_source, "dup", None),
        resolved("a/dup.md")
    );
}

#[test]
fn alias_and_title_resolution_report_unique_and_ambiguous_matches() {
    let resolver = LinkResolver::new([
        note_ref("n1.md", "First Title", &["Alpha", "Shared"]),
        note_ref("n3.md", "Second Title", &["shared", "Extra"]),
        note_ref("n2.md", "Node Name", &["Unique Alias"]),
        note_ref("n5.md", "Node Name", &[]),
    ]);
    let source = note_id("src.md");

    assert_eq!(
        resolver.resolve_target(&source, "unique alias", None),
        resolved("n2.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "SHARED", None),
        ambiguous(&["n1.md", "n3.md"])
    );
    assert_eq!(
        resolver.resolve_target(&source, "first title", None),
        resolved("n1.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "node name", None),
        ambiguous(&["n2.md", "n5.md"])
    );
}

#[test]
fn resolution_priority_is_path_then_stem_then_alias_then_title() {
    let resolver = LinkResolver::new([
        note_ref("dir/term.md", "Path Title", &["term"]),
        note_ref("zzz/other.md", "Other", &["term"]),
        note_ref("aaa/stem.md", "Stem Title", &["stem"]),
        note_ref("bbb/alias-holder.md", "Alias Title", &["shared-alias"]),
        note_ref("ccc/title-holder.md", "shared-alias", &[]),
        note_ref("ddd/only-title.md", "title-only", &[]),
    ]);
    let source = note_id("dir/src.md");

    // Path beats the ambiguous stem/alias matches for `term`.
    assert_eq!(
        resolver.resolve_target(&source, "term", None),
        resolved("dir/term.md")
    );
    // Root-level path beats stem when the target lives at the vault root.
    let root_resolver = LinkResolver::new([
        note_ref("stem.md", "Root Stem", &[]),
        note_ref("nested/stem.md", "Nested Stem", &[]),
    ]);
    assert_eq!(
        root_resolver.resolve_target(&note_id("nested/src.md"), "stem", None),
        resolved("nested/stem.md")
    );
    // Unique stem beats a matching alias on another note.
    assert_eq!(
        resolver.resolve_target(&source, "stem", None),
        resolved("aaa/stem.md")
    );
    // Alias beats a matching title on another note.
    assert_eq!(
        resolver.resolve_target(&source, "shared-alias", None),
        resolved("bbb/alias-holder.md")
    );
    // Title is the last resort.
    assert_eq!(
        resolver.resolve_target(&source, "TITLE-ONLY", None),
        resolved("ddd/only-title.md")
    );
    assert_eq!(
        resolver.resolve_target(&source, "missing", None),
        LinkResolution::Broken
    );
}

#[test]
fn heading_anchor_is_passed_through_and_empty_target_is_broken() {
    let resolver = LinkResolver::new([note_ref("notes/target.md", "Target", &[])]);
    let source = note_id("notes/src.md");

    assert_eq!(
        resolver.resolve_target(&source, "target#ignored", Some("Section")),
        LinkResolution::Broken
    );
    assert_eq!(
        resolver.resolve_target(&source, "target", Some("Section One")),
        resolved_with_heading("notes/target.md", "Section One")
    );
    assert_eq!(
        resolver.resolve_link(&source, &occurrence("target", Some("Section One"))),
        resolved_with_heading("notes/target.md", "Section One")
    );
    assert_eq!(
        resolver.resolve_target(&source, "   ", None),
        LinkResolution::Broken
    );
    assert_eq!(
        resolver.resolve_target(&source, "", Some("Section")),
        LinkResolution::Broken
    );
}

#[test]
fn from_parsed_note_builds_reference_and_end_to_end_parse_resolves_links() {
    let target_content = concat!(
        "---\n",
        "title: Target Note\n",
        "aliases: [tgt, Common]\n",
        "---\n",
        "# Target Note\n",
    );
    let target = parse_note(note_id("notes/target.md"), target_content, None);
    let reference = NoteRef::from(&target);
    assert_eq!(reference.id.as_str(), "notes/target.md");
    assert_eq!(reference.title, "Target Note");
    assert_eq!(
        reference.aliases,
        vec!["tgt".to_string(), "Common".to_string()]
    );

    let resolver = LinkResolver::new([reference]);
    let source = parse_note(
        note_id("notes/source.md"),
        "Links: [[target#Section|Alias]] and [[tgt]] and [md](target.md).\n",
        None,
    );
    assert_eq!(source.links.len(), 3);
    assert_eq!(
        resolver.resolve_link(&source.id, &source.links[0]),
        resolved_with_heading("notes/target.md", "Section")
    );
    assert_eq!(
        resolver.resolve_link(&source.id, &source.links[1]),
        resolved("notes/target.md")
    );
    assert_eq!(
        resolver.resolve_link(&source.id, &source.links[2]),
        resolved("notes/target.md")
    );
}

#[test]
fn parsed_note_helper_matches_projection() {
    let content = "---\naliases:\n  - one\n  - two\n---\n# Heading\n";
    let note: ParsedNote = parse_note(note_id("docs/n.md"), content, None);
    let reference = NoteRef::from(&note);
    let resolver = LinkResolver::new([reference]);
    assert_eq!(
        resolver.resolve_target(&note_id("other.md"), "TWO", None),
        resolved("docs/n.md")
    );
    assert_eq!(
        resolver.resolve_target(&note_id("other.md"), "heading", None),
        resolved("docs/n.md")
    );
}
