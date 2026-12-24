//! Public-API tests for multi-format frontmatter extraction and normalization.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use mica_core::{DiagnosticKind, FrontmatterFormat, Span, extract_frontmatter};

#[test]
fn parses_yaml_frontmatter_with_normalized_fields_and_extra() {
    let content = concat!(
        "---\n",
        "title: \"  Mica Notes  \"\n",
        "tags: [rust, \"#notes\", \"\", rust]\n",
        "aliases: \"#mica, second_alias\"\n",
        "date: 2026-12-24\n",
        "updated: 2026-12-25\n",
        "custom:\n",
        "  nested: true\n",
        "---\n",
        "# Body\n",
    );
    let out = extract_frontmatter(content);
    let fm = &out.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Yaml);
    assert_eq!(fm.title.as_deref(), Some("Mica Notes"));
    assert_eq!(fm.tags, vec!["rust", "notes"]);
    assert_eq!(fm.aliases, vec!["mica", "second_alias"]);
    assert_eq!(fm.created.as_deref(), Some("2026-12-24"));
    assert_eq!(fm.updated.as_deref(), Some("2026-12-25"));
    assert_eq!(
        fm.extra.get("custom"),
        Some(&serde_json::json!({"nested": true}))
    );
    assert!(out.diagnostics.is_empty());
    assert_eq!(out.body, "# Body\n");
    assert_eq!(out.body_offset, content.find("# Body").unwrap());
    assert_eq!(out.body, &content[out.body_offset..]);
}

#[test]
fn parses_toml_frontmatter_including_native_dates() {
    let content = concat!(
        "+++\n",
        "title = \"Toml Note\"\n",
        "tags = [\"alpha\", \"#beta\"]\n",
        "aliases = \"one two\"\n",
        "created = 2026-01-02\n",
        "updated_at = 2026-01-03T10:00:00Z\n",
        "draft = false\n",
        "+++\n",
        "Body text\n",
    );
    let out = extract_frontmatter(content);
    let fm = &out.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Toml);
    assert_eq!(fm.title.as_deref(), Some("Toml Note"));
    assert_eq!(fm.tags, vec!["alpha", "beta"]);
    assert_eq!(fm.aliases, vec!["one", "two"]);
    assert_eq!(fm.created.as_deref(), Some("2026-01-02"));
    assert_eq!(fm.updated.as_deref(), Some("2026-01-03T10:00:00Z"));
    assert_eq!(fm.extra.get("draft"), Some(&serde_json::json!(false)));
    assert_eq!(out.body, "Body text\n");
    assert_eq!(out.body_offset, content.find("Body text").unwrap());
}

#[test]
fn parses_json_frontmatter_with_braces_inside_strings() {
    let content = concat!(
        "{\"title\": \"Braces } and \\\" } inside\", \"tags\": [\"a\"], ",
        "\"aliases\": \"x, y\", \"created_at\": \"2026-02-03\", \"count\": 2}\n",
        "Body\n",
    );
    let out = extract_frontmatter(content);
    let fm = &out.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Json);
    assert_eq!(fm.title.as_deref(), Some("Braces } and \" } inside"));
    assert_eq!(fm.tags, vec!["a"]);
    assert_eq!(fm.aliases, vec!["x", "y"]);
    assert_eq!(fm.created.as_deref(), Some("2026-02-03"));
    assert_eq!(fm.extra.get("count"), Some(&serde_json::json!(2)));
    assert_eq!(out.body, "Body\n");
    assert_eq!(out.body, &content[out.body_offset..]);
    let span = fm.span.unwrap();
    assert_eq!(span.start, 0);
    assert_eq!(span.end, content.find("\nBody").unwrap());
}

#[test]
fn handles_bom_and_crlf_with_exact_offsets() {
    let content = "\u{feff}---\r\ntitle: Bom\r\ntags: \"#a #b\"\r\n---\r\nLine\r\n";
    let out = extract_frontmatter(content);
    let fm = &out.frontmatter;
    assert_eq!(fm.format, FrontmatterFormat::Yaml);
    assert_eq!(fm.title.as_deref(), Some("Bom"));
    assert_eq!(fm.tags, vec!["a", "b"]);
    assert_eq!(out.body, "Line\r\n");
    assert_eq!(out.body, &content[out.body_offset..]);
    let span = fm.span.unwrap();
    assert_eq!(
        &content[span.start..span.end],
        "---\r\ntitle: Bom\r\ntags: \"#a #b\"\r\n---"
    );
}

#[test]
fn accepts_yaml_dot_closing_delimiter() {
    let content = "---\ntitle: Dot\n...\nBody\n";
    let out = extract_frontmatter(content);
    assert_eq!(out.frontmatter.format, FrontmatterFormat::Yaml);
    assert_eq!(out.frontmatter.title.as_deref(), Some("Dot"));
    assert_eq!(out.body, "Body\n");
}

#[test]
fn normalizes_tags_aliases_and_timestamp_priorities() {
    let content = concat!(
        "---\n",
        "title: \"   \"\n",
        "tags: \"rust, notes  #rust\t#deep/nested\"\n",
        "aliases: [\"#alias\", \" alias \", \"\"]\n",
        "created: 2026-01-01\n",
        "date: 2025-12-31\n",
        "created_at: 2025-01-01\n",
        "updated: 2026-02-02\n",
        "updated_at: 2026-02-01\n",
        "modified: 2026-01-15\n",
        "---\n",
    );
    let out = extract_frontmatter(content);
    let fm = &out.frontmatter;
    assert_eq!(fm.title, None);
    assert_eq!(fm.tags, vec!["rust", "notes", "deep/nested"]);
    assert_eq!(fm.aliases, vec!["alias"]);
    assert_eq!(fm.created.as_deref(), Some("2026-01-01"));
    assert_eq!(fm.updated.as_deref(), Some("2026-02-02"));
    assert!(fm.extra.is_empty());
    assert_eq!(out.body, "");
    assert_eq!(out.body_offset, content.len());
}

#[test]
fn falls_back_to_date_and_modified_aliases() {
    let content = "---\ndate: 2025-12-31\ncreated_at: 2025-01-01\nmodified: 2026-01-15\n---\n";
    let fm = extract_frontmatter(content).frontmatter;
    assert_eq!(fm.created.as_deref(), Some("2025-12-31"));
    assert_eq!(fm.updated.as_deref(), Some("2026-01-15"));
    assert!(fm.extra.is_empty());
}

#[test]
fn normalizes_space_separated_datetime_to_iso() {
    let content = "---\ndate: 2026-12-24 10:00:00+08:00\n---\n";
    let fm = extract_frontmatter(content).frontmatter;
    assert_eq!(fm.created.as_deref(), Some("2026-12-24T10:00:00+08:00"));
}

#[test]
fn no_frontmatter_leaves_body_untouched() {
    let content = "# Just a heading\n";
    let out = extract_frontmatter(content);
    assert_eq!(out.frontmatter.format, FrontmatterFormat::None);
    assert_eq!(out.frontmatter.span, None);
    assert_eq!(out.body, content);
    assert_eq!(out.body_offset, 0);
    assert!(out.diagnostics.is_empty());
}

#[test]
fn unclosed_yaml_reports_diagnostic_and_keeps_body() {
    let content = "---\ntitle: Broken\nBody\n";
    let out = extract_frontmatter(content);
    assert_eq!(out.frontmatter.format, FrontmatterFormat::None);
    assert_eq!(out.body, content);
    assert_eq!(out.body_offset, 0);
    assert_eq!(out.diagnostics.len(), 1);
    assert_eq!(out.diagnostics[0].kind, DiagnosticKind::UnclosedFrontmatter);
    assert_eq!(
        out.diagnostics[0].span,
        Some(Span {
            start: 0,
            end: content.len()
        })
    );
}

#[test]
fn unclosed_toml_and_json_report_diagnostics() {
    for content in ["+++\ntitle = \"x\"\nBody\n", "{\"title\": \"x\"\nBody\n"] {
        let out = extract_frontmatter(content);
        assert_eq!(out.frontmatter.format, FrontmatterFormat::None);
        assert_eq!(out.body, content);
        assert_eq!(out.body_offset, 0);
        assert_eq!(out.diagnostics.len(), 1);
        assert_eq!(out.diagnostics[0].kind, DiagnosticKind::UnclosedFrontmatter);
    }
}

#[test]
fn invalid_yaml_toml_json_report_invalid_diagnostic_without_panic() {
    let cases = [
        "---\ntitle: [unclosed\n---\nBody\n",
        "+++\ntitle = \n+++\nBody\n",
        "{\"title\": }\nBody\n",
        "---\n- just\n- a list\n---\nBody\n",
    ];
    for content in cases {
        let out = extract_frontmatter(content);
        assert_eq!(out.frontmatter.format, FrontmatterFormat::None, "{content}");
        assert_eq!(out.frontmatter.span, None);
        assert_eq!(out.body, content);
        assert_eq!(out.body_offset, 0);
        assert_eq!(out.diagnostics.len(), 1, "{content}");
        assert_eq!(out.diagnostics[0].kind, DiagnosticKind::InvalidFrontmatter);
        assert!(!out.diagnostics[0].message.is_empty());
    }
}

#[test]
fn parses_cover_and_icon_as_first_class_fields_across_formats() {
    let cases = [
        (
            "---\ncover: attachments/cover.png\nicon: \"🚀\"\n---\nBody\n",
            FrontmatterFormat::Yaml,
        ),
        (
            "+++\ncover = \"https://example.com/c.png\"\nicon = \"📌\"\n+++\nBody\n",
            FrontmatterFormat::Toml,
        ),
        (
            "{\"cover\": \"attachments/c.png\", \"icon\": \"✅\"}\nBody\n",
            FrontmatterFormat::Json,
        ),
    ];
    for (content, format) in cases {
        let out = extract_frontmatter(content);
        let fm = &out.frontmatter;
        assert_eq!(fm.format, format);
        assert!(fm.cover.is_some(), "{content}");
        assert!(fm.icon.is_some(), "{content}");
        assert!(!fm.extra.contains_key("cover"), "{content}");
        assert!(!fm.extra.contains_key("icon"), "{content}");
    }
    let yaml = extract_frontmatter("---\ncover: \" attachments/cover.png \"\nicon: 🚀\n---\n");
    assert_eq!(
        yaml.frontmatter.cover.as_deref(),
        Some("attachments/cover.png")
    );
    assert_eq!(yaml.frontmatter.icon.as_deref(), Some("🚀"));
}
