//! Public-API tests for pure zero-IO editing helpers.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::collections::BTreeMap;

use mica_core::{
    CreateNoteOptions, FrontmatterFormat, FrontmatterPatch, LinkKind, MicaError, NoteId, Span,
    VaultConfig, append_body, apply_span_edits, extract_frontmatter, parse_note, render_new_note,
    rewrite_link_span, slugify, toggle_task, update_frontmatter,
};
use serde_json::json;

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn title_patch(title: &str) -> FrontmatterPatch {
    FrontmatterPatch {
        title: Some(title.to_string()),
        ..FrontmatterPatch::default()
    }
}

fn assert_invalid(result: Result<String, MicaError>) {
    assert!(
        matches!(result, Err(MicaError::InvalidOperation(_))),
        "expected InvalidOperation, got {result:?}"
    );
}

#[test]
fn update_yaml_existing_block_preserves_body_bom_and_extra_fields() {
    let id = note_id("notes/yaml.md");
    let content = concat!(
        "\u{feff}---\n",
        "title: Old\n",
        "tags:\n",
        "  - alpha\n",
        "  - beta\n",
        "aliases: old-alias\n",
        "created: 2026-01-01\n",
        "keep_me: untouched\n",
        "custom: drop\n",
        "---\n",
        "# Body\n",
        "\n",
        "Trailing spaces   \n",
    );
    let mut set_extra = BTreeMap::new();
    set_extra.insert("count".to_string(), json!(3));
    set_extra.insert("nested".to_string(), json!({"enabled": true}));
    let patch = FrontmatterPatch {
        title: Some("New Title".to_string()),
        add_tags: vec!["gamma".to_string(), "alpha".to_string()],
        remove_tags: vec!["beta".to_string()],
        set_extra,
        unset_extra: vec!["custom".to_string()],
        updated: Some("2026-02-02".to_string()),
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    assert!(out.starts_with("\u{feff}---\n"));
    assert!(out.ends_with("---\n# Body\n\nTrailing spaces   \n"));
    assert!(!out.contains("beta"));
    assert!(!out.contains("custom"));
    let extraction = extract_frontmatter(&out);
    assert!(extraction.diagnostics.is_empty());
    let fm = &extraction.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Yaml);
    assert_eq!(fm.title.as_deref(), Some("New Title"));
    assert_eq!(fm.tags, vec!["alpha", "gamma"]);
    assert_eq!(fm.aliases, vec!["old-alias"]);
    assert_eq!(fm.created.as_deref(), Some("2026-01-01"));
    assert_eq!(fm.updated.as_deref(), Some("2026-02-02"));
    assert_eq!(fm.extra.get("keep_me"), Some(&json!("untouched")));
    assert_eq!(fm.extra.get("count"), Some(&json!(3)));
    assert_eq!(fm.extra.get("nested"), Some(&json!({"enabled": true})));
    assert!(!fm.extra.contains_key("custom"));
    assert_eq!(extraction.body, "# Body\n\nTrailing spaces   \n");
}

#[test]
fn update_yaml_tags_and_aliases_dedupe_and_keep_order() {
    let id = note_id("notes/dedupe.md");
    let content = "---\ntags: [beta, alpha]\naliases: [zeta, alpha]\n---\nBody\n";
    let patch = FrontmatterPatch {
        add_tags: vec![
            "alpha".to_string(),
            "gamma".to_string(),
            "gamma".to_string(),
        ],
        remove_tags: vec!["beta".to_string()],
        add_aliases: vec!["alpha".to_string(), "beta".to_string()],
        remove_aliases: vec!["zeta".to_string()],
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    let extraction = extract_frontmatter(&out);
    assert!(extraction.diagnostics.is_empty());
    assert_eq!(extraction.frontmatter.tags, vec!["alpha", "gamma"]);
    assert_eq!(extraction.frontmatter.aliases, vec!["alpha", "beta"]);
    assert_eq!(extraction.body, "Body\n");
}

#[test]
fn update_toml_preserves_comments_blank_lines_and_key_order() {
    let id = note_id("notes/toml.md");
    let content = concat!(
        "+++\n",
        "# leading comment\n",
        "title = \"Old\"\n",
        "tags = [\"alpha\", \"beta\"]\n",
        "\n",
        "# keep this comment\n",
        "aliases = [\"one\"]\n",
        "created = 2026-01-02\n",
        "flag = true\n",
        "+++\n",
        "Body\n",
    );
    let mut set_extra = BTreeMap::new();
    set_extra.insert("draft".to_string(), json!(true));
    set_extra.insert("count".to_string(), json!(4));
    set_extra.insert("ratio".to_string(), json!(1.5));
    set_extra.insert("label".to_string(), json!("text"));
    set_extra.insert("list".to_string(), json!(["a", "b"]));
    set_extra.insert("meta".to_string(), json!({"k": 1}));
    let patch = FrontmatterPatch {
        title: Some("New Toml".to_string()),
        add_tags: vec!["gamma".to_string()],
        remove_tags: vec!["beta".to_string()],
        set_extra,
        unset_extra: vec!["flag".to_string()],
        updated: Some("2026-03-04".to_string()),
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    assert!(out.starts_with("+++\n# leading comment\ntitle = \"New Toml\"\n"));
    assert!(out.contains("# keep this comment\naliases = [\"one\"]\n"));
    assert!(out.contains("\n\n# keep this comment"));
    assert!(out.contains("tags = [\"alpha\", \"gamma\"]"));
    assert!(!out.contains("flag"));
    assert!(out.ends_with("+++\nBody\n"));

    let title_pos = out.find("title = ").unwrap();
    let tags_pos = out.find("tags = ").unwrap();
    let aliases_pos = out.find("aliases = ").unwrap();
    let created_pos = out.find("created = ").unwrap();
    assert!(title_pos < tags_pos);
    assert!(tags_pos < aliases_pos);
    assert!(aliases_pos < created_pos);

    let extraction = extract_frontmatter(&out);
    assert!(extraction.diagnostics.is_empty());
    let fm = &extraction.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Toml);
    assert_eq!(fm.title.as_deref(), Some("New Toml"));
    assert_eq!(fm.tags, vec!["alpha", "gamma"]);
    assert_eq!(fm.aliases, vec!["one"]);
    assert_eq!(fm.created.as_deref(), Some("2026-01-02"));
    assert_eq!(fm.updated.as_deref(), Some("2026-03-04"));
    assert_eq!(fm.extra.get("draft"), Some(&json!(true)));
    assert_eq!(fm.extra.get("count"), Some(&json!(4)));
    assert_eq!(fm.extra.get("ratio"), Some(&json!(1.5)));
    assert_eq!(fm.extra.get("label"), Some(&json!("text")));
    assert_eq!(fm.extra.get("list"), Some(&json!(["a", "b"])));
    assert_eq!(fm.extra.get("meta"), Some(&json!({"k": 1})));
    assert!(!fm.extra.contains_key("flag"));
    assert_eq!(extraction.body, "Body\n");
}

#[test]
fn update_toml_null_extra_deletes_and_handles_empty_block() {
    let id = note_id("notes/toml-err.md");
    let content = "+++\ntitle = \"X\"\n+++\nBody\n";
    let mut set_extra = BTreeMap::new();
    set_extra.insert("bad".to_string(), serde_json::Value::Null);
    let patch = FrontmatterPatch {
        set_extra,
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Toml).unwrap();
    assert_eq!(out, content);

    let empty = "+++\n+++\nBody\n";
    let out = update_frontmatter(
        &id,
        empty,
        &title_patch("From Empty"),
        FrontmatterFormat::Toml,
    )
    .unwrap();
    assert_eq!(out, "+++\ntitle = \"From Empty\"\n+++\nBody\n");
}

#[test]
fn update_json_preserves_leading_whitespace_and_body() {
    let id = note_id("notes/json.md");
    let content = concat!(
        "  {\"title\": \"Old\", \"tags\": [\"a\"], \"created\": \"2026-01-01\", ",
        "\"custom\": 1}\n",
        "Body\n",
    );
    let mut set_extra = BTreeMap::new();
    set_extra.insert("ratio".to_string(), json!(1.5));
    set_extra.insert("ok".to_string(), json!(true));
    let patch = FrontmatterPatch {
        title: Some("New Json".to_string()),
        add_tags: vec!["b".to_string()],
        remove_tags: vec!["a".to_string()],
        set_extra,
        unset_extra: vec!["custom".to_string()],
        updated: Some("2026-02-03".to_string()),
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    assert!(out.starts_with("  {\n"));
    assert!(out.ends_with("}\nBody\n"));
    assert!(!out.contains("custom"));
    let extraction = extract_frontmatter(&out);
    assert!(extraction.diagnostics.is_empty());
    let fm = &extraction.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Json);
    assert_eq!(fm.title.as_deref(), Some("New Json"));
    assert_eq!(fm.tags, vec!["b"]);
    assert_eq!(fm.created.as_deref(), Some("2026-01-01"));
    assert_eq!(fm.updated.as_deref(), Some("2026-02-03"));
    assert_eq!(fm.extra.get("ratio"), Some(&json!(1.5)));
    assert_eq!(fm.extra.get("ok"), Some(&json!(true)));
    assert_eq!(extraction.body, "Body\n");
}

#[test]
fn update_frontmatter_rejects_malformed_or_unclosed_blocks() {
    let id = note_id("notes/bad.md");
    let cases = [
        "---\ntitle: [unclosed\n---\nBody\n",
        "+++\ntitle = \"unclosed\n+++\nBody\n",
        "{\"title\": nope}\nBody\n",
        "---\ntitle: Open\nBody\n",
    ];
    for content in cases {
        let result =
            update_frontmatter(&id, content, &title_patch("Nope"), FrontmatterFormat::Yaml);
        match result {
            Err(MicaError::MalformedFrontmatter { id: got, message }) => {
                assert_eq!(got, id);
                assert!(!message.is_empty());
            }
            other => panic!("expected MalformedFrontmatter, got {other:?}"),
        }
    }
}

#[test]
fn update_frontmatter_inserts_block_when_missing() {
    let id = note_id("notes/plain.md");
    let content = "# Body\n\nText\n";
    let mut set_extra = BTreeMap::new();
    set_extra.insert("count".to_string(), json!(2));
    let patch = FrontmatterPatch {
        title: Some("Fresh".to_string()),
        add_tags: vec!["x".to_string(), "y".to_string(), "x".to_string()],
        set_extra,
        updated: Some("2026-01-01".to_string()),
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    assert!(out.starts_with("---\n"));
    assert!(out.ends_with("---\n\n# Body\n\nText\n"));
    let extraction = extract_frontmatter(&out);
    assert!(extraction.diagnostics.is_empty());
    let fm = &extraction.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Yaml);
    assert_eq!(fm.title.as_deref(), Some("Fresh"));
    assert_eq!(fm.tags, vec!["x", "y"]);
    assert_eq!(fm.updated.as_deref(), Some("2026-01-01"));
    assert_eq!(fm.extra.get("count"), Some(&json!(2)));
    assert_eq!(extraction.body, "\n# Body\n\nText\n");
}

#[test]
fn update_frontmatter_fresh_default_format_none_falls_back_to_yaml() {
    let id = note_id("notes/fallback.md");
    let out = update_frontmatter(
        &id,
        "# Body\n",
        &title_patch("Fallback"),
        FrontmatterFormat::None,
    )
    .unwrap();
    assert!(out.starts_with("---\n"));
    let extraction = extract_frontmatter(&out);
    assert_eq!(extraction.frontmatter.format, FrontmatterFormat::Yaml);
    assert_eq!(extraction.frontmatter.title.as_deref(), Some("Fallback"));
}

#[test]
fn update_frontmatter_fresh_uses_requested_default_format() {
    let id = note_id("notes/fresh-formats.md");
    let mut set_extra = BTreeMap::new();
    set_extra.insert("flag".to_string(), json!(true));
    let patch = FrontmatterPatch {
        title: Some("Format".to_string()),
        add_tags: vec!["a".to_string()],
        set_extra,
        updated: Some("2026-07-08".to_string()),
        ..FrontmatterPatch::default()
    };
    let toml_out = update_frontmatter(&id, "# Body\n", &patch, FrontmatterFormat::Toml).unwrap();
    assert!(toml_out.starts_with("+++\n"));
    assert!(toml_out.ends_with("+++\n\n# Body\n"));
    let toml_fm = extract_frontmatter(&toml_out).frontmatter;
    assert_eq!(toml_fm.format, FrontmatterFormat::Toml);
    assert_eq!(toml_fm.title.as_deref(), Some("Format"));
    assert_eq!(toml_fm.tags, vec!["a"]);
    assert_eq!(toml_fm.updated.as_deref(), Some("2026-07-08"));
    assert_eq!(toml_fm.extra.get("flag"), Some(&json!(true)));

    let json_out = update_frontmatter(&id, "# Body\n", &patch, FrontmatterFormat::Json).unwrap();
    assert!(json_out.starts_with("{\n"));
    assert!(json_out.ends_with("}\n\n# Body\n"));
    let json_fm = extract_frontmatter(&json_out).frontmatter;
    assert_eq!(json_fm.format, FrontmatterFormat::Json);
    assert_eq!(json_fm.title.as_deref(), Some("Format"));
    assert_eq!(json_fm.tags, vec!["a"]);
    assert_eq!(json_fm.updated.as_deref(), Some("2026-07-08"));
    assert_eq!(json_fm.extra.get("flag"), Some(&json!(true)));
}

#[test]
fn update_frontmatter_fresh_preserves_bom() {
    let id = note_id("notes/bom.md");
    let out = update_frontmatter(
        &id,
        "\u{feff}# Body\n",
        &title_patch("Fresh"),
        FrontmatterFormat::Yaml,
    )
    .unwrap();
    assert!(out.starts_with("\u{feff}---\n"));
    assert!(out.ends_with("---\n\n# Body\n"));
    let extraction = extract_frontmatter(&out);
    assert_eq!(extraction.frontmatter.title.as_deref(), Some("Fresh"));
    assert_eq!(extraction.body, "\n# Body\n");
}

#[test]
fn update_frontmatter_no_frontmatter_noop_patch_returns_unchanged() {
    let id = note_id("notes/noop.md");
    let content = "# Body\n";
    let noop = FrontmatterPatch::default();
    for format in [
        FrontmatterFormat::None,
        FrontmatterFormat::Yaml,
        FrontmatterFormat::Toml,
        FrontmatterFormat::Json,
    ] {
        let out = update_frontmatter(&id, content, &noop, format).unwrap();
        assert_eq!(out, content);
    }
    let remove_only = FrontmatterPatch {
        remove_tags: vec!["missing".to_string()],
        remove_aliases: vec!["missing".to_string()],
        ..FrontmatterPatch::default()
    };
    assert_eq!(
        update_frontmatter(&id, content, &remove_only, FrontmatterFormat::Yaml).unwrap(),
        content
    );
    let mut set_extra = BTreeMap::new();
    set_extra.insert("same".to_string(), json!(1));
    let cancel = FrontmatterPatch {
        set_extra,
        unset_extra: vec!["same".to_string()],
        ..FrontmatterPatch::default()
    };
    assert_eq!(
        update_frontmatter(&id, content, &cancel, FrontmatterFormat::Toml).unwrap(),
        content
    );
}

#[test]
fn update_frontmatter_fresh_null_extra_is_noop() {
    let id = note_id("notes/null.md");
    let mut set_extra = BTreeMap::new();
    set_extra.insert("bad".to_string(), serde_json::Value::Null);
    let patch = FrontmatterPatch {
        set_extra,
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, "# Body\n", &patch, FrontmatterFormat::Toml).unwrap();
    assert_eq!(out, "# Body\n");
}

#[test]
fn toggle_task_checks_unchecks_and_toggles_by_index() {
    let content = concat!(
        "---\n",
        "title: Tasks\n",
        "---\n",
        "- [ ] first\n",
        "- [x] second\n",
        "- [X] third\n",
        "* [ ] star\n",
        "tail\n",
    );
    let checked = toggle_task(content, 0, Some(true)).unwrap();
    assert_eq!(checked, content.replace("- [ ] first", "- [x] first"));
    let unchecked = toggle_task(content, 1, Some(false)).unwrap();
    assert_eq!(unchecked, content.replace("- [x] second", "- [ ] second"));
    let toggled_off = toggle_task(content, 2, None).unwrap();
    assert_eq!(toggled_off, content.replace("- [X] third", "- [ ] third"));
    let toggled_on = toggle_task(content, 3, None).unwrap();
    assert_eq!(toggled_on, content.replace("* [ ] star", "* [x] star"));

    assert_eq!(toggle_task(content, 1, Some(true)).unwrap(), content);
    assert_eq!(toggle_task(content, 0, Some(false)).unwrap(), content);
}

#[test]
fn toggle_task_rejects_out_of_range_and_missing_tasks() {
    let content = "- [ ] only\n";
    assert_invalid(toggle_task(content, 1, None));
    assert_invalid(toggle_task(content, 99, Some(true)));
    assert_invalid(toggle_task("# No tasks\n", 0, None));
}

#[test]
fn append_body_handles_empty_text_and_newlines() {
    assert_eq!(append_body("Body\n", ""), "Body\n");
    assert_eq!(append_body("", ""), "");
    assert_eq!(append_body("Body", "more"), "Body\nmore\n");
    assert_eq!(append_body("Body\n", "more"), "Body\nmore\n");
    assert_eq!(append_body("", "only"), "only\n");
    assert_eq!(append_body("Body\n", "line\n"), "Body\nline\n");
    assert_eq!(append_body("", "line\n"), "line\n");
}

#[test]
fn apply_span_edits_applies_unsorted_non_overlapping_edits() {
    let content = "hello world foo";
    let edits = vec![
        (Span { start: 12, end: 15 }, "baz".to_string()),
        (Span { start: 0, end: 5 }, "hi".to_string()),
        (Span { start: 5, end: 5 }, ",".to_string()),
    ];
    assert_eq!(apply_span_edits(content, &edits).unwrap(), "hi, world baz");
    assert_eq!(apply_span_edits("abc", &[]).unwrap(), "abc");
}

#[test]
fn apply_span_edits_rejects_invalid_spans() {
    let content = "hello world";
    assert_invalid(apply_span_edits(
        content,
        &[(Span { start: 0, end: 99 }, "x".to_string())],
    ));
    assert_invalid(apply_span_edits(
        content,
        &[(Span { start: 5, end: 3 }, "x".to_string())],
    ));
    assert_invalid(apply_span_edits(
        content,
        &[
            (Span { start: 0, end: 5 }, "a".to_string()),
            (Span { start: 4, end: 7 }, "b".to_string()),
        ],
    ));
    let unicode = "héllo";
    assert_invalid(apply_span_edits(
        unicode,
        &[(Span { start: 0, end: 2 }, "x".to_string())],
    ));
    assert_invalid(apply_span_edits(
        unicode,
        &[(Span { start: 2, end: 4 }, "x".to_string())],
    ));
}

fn rewrite_in(
    content: &str,
    needle: &str,
    kind: LinkKind,
    new_target: &str,
) -> Result<String, MicaError> {
    let start = content.find(needle).unwrap();
    let span = Span {
        start,
        end: start + needle.len(),
    };
    rewrite_link_span(content, span, kind, new_target)
}

#[test]
fn rewrite_wiki_link_preserves_heading_alias_and_whitespace() {
    assert_eq!(
        rewrite_in("See [[note]] here.", "[[note]]", LinkKind::Wiki, "other").unwrap(),
        "See [[other]] here."
    );
    assert_eq!(
        rewrite_in(
            "[[note#Heading|Alias]]",
            "[[note#Heading|Alias]]",
            LinkKind::Wiki,
            "target"
        )
        .unwrap(),
        "[[target#Heading|Alias]]"
    );
    assert_eq!(
        rewrite_in(
            "[[ note #Heading|Alias ]]",
            "[[ note #Heading|Alias ]]",
            LinkKind::Wiki,
            "target"
        )
        .unwrap(),
        "[[ target #Heading|Alias ]]"
    );
    assert_eq!(
        rewrite_in("[[note|label]]", "[[note|label]]", LinkKind::Wiki, "n").unwrap(),
        "[[n|label]]"
    );
    assert_eq!(
        rewrite_in("[[note#part]]", "[[note#part]]", LinkKind::Wiki, "n").unwrap(),
        "[[n#part]]"
    );
}

#[test]
fn rewrite_markdown_link_preserves_heading_title_and_angle_brackets() {
    assert_eq!(
        rewrite_in(
            "X [text](note.md) Y",
            "[text](note.md)",
            LinkKind::Markdown,
            "other.md"
        )
        .unwrap(),
        "X [text](other.md) Y"
    );
    assert_eq!(
        rewrite_in(
            "[text](note.md#sec)",
            "[text](note.md#sec)",
            LinkKind::Markdown,
            "other.md"
        )
        .unwrap(),
        "[text](other.md#sec)"
    );
    assert_eq!(
        rewrite_in(
            "[text](note.md \"Title\")",
            "[text](note.md \"Title\")",
            LinkKind::Markdown,
            "other.md"
        )
        .unwrap(),
        "[text](other.md \"Title\")"
    );
    assert_eq!(
        rewrite_in(
            "[text](<note.md#sec>)",
            "[text](<note.md#sec>)",
            LinkKind::Markdown,
            "other.md"
        )
        .unwrap(),
        "[text](<other.md#sec>)"
    );
    assert_eq!(
        rewrite_in(
            "[text]( note.md \"T\")",
            "[text]( note.md \"T\")",
            LinkKind::Markdown,
            "other.md"
        )
        .unwrap(),
        "[text]( other.md \"T\")"
    );
}

#[test]
fn rewrite_link_rejects_bad_spans_and_syntax() {
    assert_invalid(rewrite_in("plain text", "plain text", LinkKind::Wiki, "x"));
    assert_invalid(rewrite_in("[[]]", "[[]]", LinkKind::Wiki, "x"));
    assert_invalid(rewrite_in("[[   ]]", "[[   ]]", LinkKind::Wiki, "x"));
    assert_invalid(rewrite_in("[[note", "[[note", LinkKind::Wiki, "x"));
    assert_invalid(rewrite_in(
        "not a link",
        "not a link",
        LinkKind::Markdown,
        "x",
    ));
    assert_invalid(rewrite_in("[x]()", "[x]()", LinkKind::Markdown, "x"));
    assert_invalid(rewrite_in("[x](<>)", "[x](<>)", LinkKind::Markdown, "x"));
    assert_invalid(rewrite_link_span(
        "[[note]]",
        Span { start: 0, end: 99 },
        LinkKind::Wiki,
        "x",
    ));
    assert_invalid(rewrite_link_span(
        "é[[note]]",
        Span { start: 0, end: 1 },
        LinkKind::Wiki,
        "x",
    ));
}

#[test]
fn multiple_link_rewrites_via_apply_span_edits_keep_offsets() {
    let content = "A [[one]] B [two](two.md) C [[three#h|alias]]";
    let links = parse_note(note_id("links.md"), content, None).links;
    assert_eq!(links.len(), 3);
    let targets = ["wiki-one", "md-two.md", "wiki-three"];
    let edits: Vec<(Span, String)> = links
        .iter()
        .zip(targets)
        .map(|(link, target)| {
            let slice = &content[link.span.start..link.span.end];
            let local_span = Span {
                start: 0,
                end: slice.len(),
            };
            let rewritten = rewrite_link_span(slice, local_span, link.kind, target).unwrap();
            (link.span, rewritten)
        })
        .collect();
    let out = apply_span_edits(content, &edits).unwrap();
    assert_eq!(
        out,
        "A [[wiki-one]] B [two](md-two.md) C [[wiki-three#h|alias]]"
    );
}

#[test]
fn slugify_handles_unicode_punctuation_and_empty_titles() {
    assert_eq!(slugify("Hello, World!"), "hello-world");
    assert_eq!(slugify("Mica Notes 2026"), "mica-notes-2026");
    assert_eq!(slugify("中文 笔记：测试！"), "中文-笔记-测试");
    assert_eq!(slugify("foo___bar--baz"), "foo-bar-baz");
    assert_eq!(slugify("  --Hello--  "), "hello");
    assert_eq!(slugify("Café"), "café");
    assert_eq!(slugify("!!!"), "untitled");
    assert_eq!(slugify(""), "untitled");
    assert_eq!(slugify("笔记"), "笔记");
}

#[test]
fn render_new_note_default_template_round_trips() {
    let config = VaultConfig::default();
    let options = CreateNoteOptions {
        title: "My First Note!".to_string(),
        tags: vec!["rust".to_string(), "notes".to_string()],
        aliases: vec!["mfn".to_string()],
        date: Some("2026-01-02".to_string()),
        body: Some("Hello world".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&options, &config).unwrap();
    assert_eq!(id.as_str(), "my-first-note.md");
    assert!(content.starts_with("---\n"));
    assert!(content.ends_with("# My First Note!\n\nHello world\n"));
    let note = parse_note(id, &content, None);
    assert!(note.diagnostics.is_empty());
    assert_eq!(note.title, "My First Note!");
    assert_eq!(note.frontmatter.format, FrontmatterFormat::Yaml);
    assert_eq!(note.frontmatter.tags, vec!["rust", "notes"]);
    assert_eq!(note.frontmatter.aliases, vec!["mfn"]);
    assert_eq!(note.frontmatter.created.as_deref(), Some("2026-01-02"));
    assert_eq!(note.headings[0].level, 1);
    assert_eq!(note.headings[0].text, "My First Note!");
}

#[test]
fn render_new_note_honors_naming_template_variants() {
    let mut config = VaultConfig::default();
    config.naming.template = "notes/{{date}}-{{slug}}".to_string();
    let options = CreateNoteOptions {
        title: "Daily Log".to_string(),
        date: Some("2026-05-06".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&options, &config).unwrap();
    assert_eq!(id.as_str(), "notes/2026-05-06-daily-log.md");
    assert!(content.contains("# Daily Log\n"));

    config.naming.template = "{{title}} - {{slug}}".to_string();
    let options = CreateNoteOptions {
        title: "Mixed Case".to_string(),
        ..CreateNoteOptions::default()
    };
    let (id, _) = render_new_note(&options, &config).unwrap();
    assert_eq!(id.as_str(), "Mixed Case - mixed-case.md");

    config.naming.template = "{{date}}".to_string();
    let options = CreateNoteOptions {
        title: "Fallback Title".to_string(),
        ..CreateNoteOptions::default()
    };
    let (id, _) = render_new_note(&options, &config).unwrap();
    assert_eq!(id.as_str(), "fallback-title.md");

    config.naming.template = "{{slug}}.md".to_string();
    let options = CreateNoteOptions {
        title: "Already".to_string(),
        ..CreateNoteOptions::default()
    };
    let (id, _) = render_new_note(&options, &config).unwrap();
    assert_eq!(id.as_str(), "already.md");
}

#[test]
fn render_new_note_explicit_path_overrides_folder_and_template() {
    let mut config = VaultConfig::default();
    config.naming.template = "{{date}}-{{slug}}".to_string();
    let options = CreateNoteOptions {
        title: "Forced".to_string(),
        path: Some(note_id("custom/dir/forced.md")),
        folder: Some("ignored".to_string()),
        date: Some("2026-01-01".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&options, &config).unwrap();
    assert_eq!(id, note_id("custom/dir/forced.md"));
    assert!(content.contains("# Forced\n"));
}

#[test]
fn render_new_note_applies_folder_prefix() {
    let options = CreateNoteOptions {
        title: "Folder Note".to_string(),
        folder: Some(" notes/daily ".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, _) = render_new_note(&options, &VaultConfig::default()).unwrap();
    assert_eq!(id.as_str(), "notes/daily/folder-note.md");
}

#[test]
fn render_new_note_renders_yaml_toml_and_json_frontmatter() {
    let config = VaultConfig::default();
    let formats = [
        (FrontmatterFormat::Yaml, "---\n"),
        (FrontmatterFormat::Toml, "+++\n"),
        (FrontmatterFormat::Json, "{\n"),
    ];
    for (format, prefix) in formats {
        let options = CreateNoteOptions {
            title: "Format Note".to_string(),
            tags: vec!["t1".to_string(), "t2".to_string()],
            aliases: vec!["alias".to_string()],
            date: Some("2026-03-04".to_string()),
            format: Some(format),
            body: Some("Body text".to_string()),
            ..CreateNoteOptions::default()
        };
        let (id, content) = render_new_note(&options, &config).unwrap();
        assert_eq!(id.as_str(), "format-note.md");
        assert!(content.starts_with(prefix), "format {format:?}");
        assert!(content.ends_with("# Format Note\n\nBody text\n"));
        let note = parse_note(id, &content, None);
        assert!(note.diagnostics.is_empty(), "format {format:?}");
        assert_eq!(note.frontmatter.format, format);
        assert_eq!(note.frontmatter.title.as_deref(), Some("Format Note"));
        assert_eq!(note.frontmatter.tags, vec!["t1", "t2"]);
        assert_eq!(note.frontmatter.aliases, vec!["alias"]);
        assert_eq!(note.frontmatter.created.as_deref(), Some("2026-03-04"));
        assert_eq!(note.frontmatter.updated.as_deref(), Some("2026-03-04"));
        assert_eq!(note.title, "Format Note");
        assert_eq!(note.headings[0].text, "Format Note");
    }
}

#[test]
fn render_new_note_uses_config_format_and_supports_none_format() {
    let config = VaultConfig {
        frontmatter_format: FrontmatterFormat::Toml,
        ..VaultConfig::default()
    };
    let options = CreateNoteOptions {
        title: "From Config".to_string(),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&options, &config).unwrap();
    assert!(content.starts_with("+++\n"));
    let note = parse_note(id, &content, None);
    assert_eq!(note.frontmatter.format, FrontmatterFormat::Toml);

    let plain = CreateNoteOptions {
        title: "Plain".to_string(),
        format: Some(FrontmatterFormat::None),
        body: Some("Text\n".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&plain, &VaultConfig::default()).unwrap();
    assert_eq!(id.as_str(), "plain.md");
    assert_eq!(content, "# Plain\n\nText\n");
    let note = parse_note(id, &content, None);
    assert!(note.diagnostics.is_empty());
    assert_eq!(note.frontmatter.format, FrontmatterFormat::None);
    assert_eq!(note.title, "Plain");
    let unsupported = CreateNoteOptions {
        title: "Plain".to_string(),
        tags: vec!["ignored".to_string()],
        format: Some(FrontmatterFormat::None),
        ..CreateNoteOptions::default()
    };
    assert!(matches!(
        render_new_note(&unsupported, &VaultConfig::default()),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[test]
fn render_new_note_body_variants_and_empty_date() {
    let base = CreateNoteOptions {
        title: "No Body".to_string(),
        format: Some(FrontmatterFormat::None),
        ..CreateNoteOptions::default()
    };
    let (_, content) = render_new_note(&base, &VaultConfig::default()).unwrap();
    assert_eq!(content, "# No Body\n");
    let with_empty = CreateNoteOptions {
        body: Some(String::new()),
        ..base
    };
    let (_, content) = render_new_note(&with_empty, &VaultConfig::default()).unwrap();
    assert_eq!(content, "# No Body\n");

    let empty_date = CreateNoteOptions {
        title: "Empty Date".to_string(),
        date: Some(String::new()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&empty_date, &VaultConfig::default()).unwrap();
    let note = parse_note(id, &content, None);
    assert!(note.frontmatter.created.is_some());
    assert_eq!(note.frontmatter.created, note.frontmatter.updated);
}

#[test]
fn render_new_note_rejects_empty_title() {
    for title in ["", "   ", "\t\n"] {
        let options = CreateNoteOptions {
            title: title.to_string(),
            ..CreateNoteOptions::default()
        };
        let result = render_new_note(&options, &VaultConfig::default());
        assert!(
            matches!(result, Err(MicaError::InvalidOperation(_))),
            "expected InvalidOperation for {title:?}"
        );
    }
}

#[test]
fn update_frontmatter_noop_patch_preserves_existing_blocks_verbatim() {
    let id = note_id("notes/verbatim.md");
    let blocks = [
        "---\n# keep comment\nzeta: 1\nalpha: 2\n...\n",
        "+++\n# keep comment\nzeta = 1\nalpha = 2\n+++\n",
        "{\n  \"zeta\": 1,\n  \"alpha\": 2\n}\n",
    ];
    let noop = FrontmatterPatch::default();
    for block in blocks {
        let content = format!("{block}\nBody\n");
        let out = update_frontmatter(&id, &content, &noop, FrontmatterFormat::Yaml).unwrap();
        assert_eq!(out, content);
    }
}

#[test]
fn update_yaml_preserves_ellipsis_closer() {
    let id = note_id("notes/ellipsis.md");
    let content = "---\ntitle: Old\n...\nBody\n";
    let out =
        update_frontmatter(&id, content, &title_patch("New"), FrontmatterFormat::Yaml).unwrap();
    assert!(out.ends_with("...\nBody\n"));
    assert_eq!(
        extract_frontmatter(&out).frontmatter.title.as_deref(),
        Some("New")
    );
}

#[test]
fn update_frontmatter_sets_and_clears_cover_and_icon_in_all_formats() {
    let id = note_id("notes/cover.md");
    let blocks = [
        "---\ntitle: Cover\nkeep: yes\n---\nBody\n",
        "+++\ntitle = \"Cover\"\nkeep = true\n+++\nBody\n",
        "{\n  \"title\": \"Cover\",\n  \"keep\": true\n}\nBody\n",
    ];
    let set = FrontmatterPatch {
        cover: mica_core::PatchField::Set(" attachments/cover.png ".to_string()),
        icon: mica_core::PatchField::Set("🚀".to_string()),
        ..FrontmatterPatch::default()
    };
    let clear = FrontmatterPatch {
        cover: mica_core::PatchField::Delete,
        icon: mica_core::PatchField::Delete,
        ..FrontmatterPatch::default()
    };
    for content in blocks {
        let out = update_frontmatter(&id, content, &set, FrontmatterFormat::Yaml).unwrap();
        let fm = extract_frontmatter(&out).frontmatter;
        assert_eq!(fm.cover.as_deref(), Some("attachments/cover.png"), "{out}");
        assert_eq!(fm.icon.as_deref(), Some("🚀"), "{out}");
        assert!(!fm.extra.contains_key("cover"), "{out}");
        assert!(!fm.extra.contains_key("icon"), "{out}");
        let cleared = update_frontmatter(&id, &out, &clear, FrontmatterFormat::Yaml).unwrap();
        let fm = extract_frontmatter(&cleared).frontmatter;
        assert_eq!(fm.cover, None, "{cleared}");
        assert_eq!(fm.icon, None, "{cleared}");
        assert!(!cleared.contains("cover"), "{cleared}");
        assert!(!cleared.contains("icon"), "{cleared}");
    }
}

#[test]
fn render_new_note_writes_trimmed_cover_and_icon() {
    let options = CreateNoteOptions {
        title: "Covered".to_string(),
        format: Some(FrontmatterFormat::Yaml),
        cover: Some(" attachments/c.png ".to_string()),
        icon: Some("🚀".to_string()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&options, &VaultConfig::default()).unwrap();
    let note = parse_note(id, &content, None);
    assert_eq!(note.frontmatter.cover.as_deref(), Some("attachments/c.png"));
    assert_eq!(note.frontmatter.icon.as_deref(), Some("🚀"));
    assert!(note.frontmatter.extra.is_empty());

    let blank = CreateNoteOptions {
        title: "Blank".to_string(),
        format: Some(FrontmatterFormat::Yaml),
        cover: Some("  ".to_string()),
        icon: Some(String::new()),
        ..CreateNoteOptions::default()
    };
    let (id, content) = render_new_note(&blank, &VaultConfig::default()).unwrap();
    let note = parse_note(id, &content, None);
    assert_eq!(note.frontmatter.cover, None);
    assert_eq!(note.frontmatter.icon, None);
}
