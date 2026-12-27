//! Public-API tests for body extraction and full note assembly.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use mica_core::{AssetKind, LinkKind, NoteId, NoteTimestamps, Span, parse_note};

fn note_id(path: &str) -> NoteId {
    NoteId::new(path).unwrap()
}

fn slice(content: &str, span: Span) -> &str {
    &content[span.start..span.end]
}

#[test]
fn title_falls_back_from_frontmatter_to_h1_to_stem() {
    let content = concat!(
        "---\n",
        "title: Frontmatter Title\n",
        "created: 2026-01-01\n",
        "updated: 2026-01-02\n",
        "---\n",
        "# Heading Title\n",
    );
    let file_ts = NoteTimestamps {
        created: Some("file-created".into()),
        updated: Some("file-updated".into()),
    };
    let note = parse_note(note_id("notes/doc.md"), content, Some(file_ts));
    assert_eq!(note.title, "Frontmatter Title");
    assert_eq!(note.timestamps.created.as_deref(), Some("2026-01-01"));
    assert_eq!(note.timestamps.updated.as_deref(), Some("2026-01-02"));

    let content = "# Heading Title\n\n## Second\n";
    let note = parse_note(note_id("notes/doc.md"), content, None);
    assert_eq!(note.title, "Heading Title");

    let content = "## Not H1\n\nBody only.\n";
    let note = parse_note(note_id("notes/doc.md"), content, None);
    assert_eq!(note.title, "doc");
}

#[test]
fn timestamps_fall_back_to_file_values_per_field() {
    let content = concat!(
        "---\n",
        "title:   \n",
        "created: 2026-03-01\n",
        "---\n",
        "# Body Title\n",
    );
    let file_ts = NoteTimestamps {
        created: Some("file-created".into()),
        updated: Some("file-updated".into()),
    };
    let note = parse_note(note_id("notes/t.md"), content, Some(file_ts));
    assert_eq!(note.title, "Body Title");
    assert_eq!(note.timestamps.created.as_deref(), Some("2026-03-01"));
    assert_eq!(note.timestamps.updated.as_deref(), Some("file-updated"));

    let note = parse_note(note_id("notes/t.md"), "Body\n", None);
    assert_eq!(note.timestamps.created, None);
    assert_eq!(note.timestamps.updated, None);
}

#[test]
fn extracts_outline_headings_with_exact_spans_after_frontmatter() {
    let content = concat!(
        "---\n",
        "title: Outline\n",
        "---\n",
        "# 标题一\n",
        "\n",
        "正文\n",
        "\n",
        "## 第二节\n",
        "\n",
        "### Third *em* `code`\n",
    );
    let note = parse_note(note_id("notes/outline.md"), content, None);
    assert_eq!(note.headings.len(), 3);
    assert_eq!(note.headings[0].level, 1);
    assert_eq!(note.headings[0].text, "标题一");
    assert_eq!(slice(content, note.headings[0].span), "# 标题一");
    assert_eq!(note.headings[1].level, 2);
    assert_eq!(note.headings[1].text, "第二节");
    assert_eq!(slice(content, note.headings[1].span), "## 第二节");
    assert_eq!(note.headings[2].level, 3);
    assert_eq!(note.headings[2].text, "Third em code");
    assert_eq!(
        slice(content, note.headings[2].span),
        "### Third *em* `code`"
    );
}

#[test]
fn extracts_nested_and_chinese_tags_with_boundaries() {
    let content = concat!(
        "# 标题 #忽略\n",
        "\n",
        "正文 #a/b/c #中文标签 #rust-lang #123 (#括号) foo#粘连 /#斜杠 :#冒号 x ##notag\n",
        "以及 [[note#sec|别名]] 和 ![[img#frag.png]]\n",
    );
    let note = parse_note(note_id("notes/tags.md"), content, None);
    let tags: Vec<&str> = note.tags.iter().map(|t| t.tag.as_str()).collect();
    assert_eq!(tags, vec!["a/b/c", "中文标签", "rust-lang", "括号"]);
    assert_eq!(slice(content, note.tags[0].span), "#a/b/c");
    assert_eq!(slice(content, note.tags[1].span), "#中文标签");
    assert_eq!(slice(content, note.tags[2].span), "#rust-lang");
    assert_eq!(slice(content, note.tags[3].span), "#括号");
    assert_eq!(note.links.len(), 1);
    assert_eq!(note.links[0].raw_target, "note");
    assert_eq!(note.assets.len(), 1);
}

#[test]
fn ignores_tags_and_wikilinks_in_code_html_urls_and_headings() {
    let content = concat!(
        "# 标题 #no [[NoHeading]]\n",
        "\n",
        "正文 `#no` `[[NoCode]]`\n",
        "\n",
        "```rust\n",
        "echo #no [[NoBlock]]\n",
        "```\n",
        "\n",
        "    #indented [[NoIndent]]\n",
        "\n",
        "<div>\n",
        "#no [[NoHtml]]\n",
        "</div>\n",
        "\n",
        "[外链](https://example.com#frag)\n",
        "\n",
        "正常 #yes [[Yes]]\n",
    );
    let note = parse_note(note_id("notes/ignore.md"), content, None);
    assert_eq!(
        note.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(),
        vec!["yes"]
    );
    assert_eq!(note.links.len(), 1);
    assert_eq!(note.links[0].kind, LinkKind::Wiki);
    assert_eq!(note.links[0].raw_target, "Yes");
    assert_eq!(slice(content, note.links[0].span), "[[Yes]]");
    assert!(note.assets.is_empty());
}

#[test]
fn extracts_wikilink_forms_and_wiki_embeds_with_exact_spans() {
    let content = concat!(
        "[[target]] [[target|alias]] [[target#sec]] [[target#sec|alias]] ",
        "![[embed.png]] ![[embed.png|alt]]",
    );
    let note = parse_note(note_id("notes/wiki.md"), content, None);
    assert!(note.tags.is_empty());
    assert_eq!(note.links.len(), 4);
    let expected = [
        ("target", None, None, "[[target]]"),
        ("target", None, Some("alias"), "[[target|alias]]"),
        ("target", Some("sec"), None, "[[target#sec]]"),
        ("target", Some("sec"), Some("alias"), "[[target#sec|alias]]"),
    ];
    for (link, (target, heading, alias, raw)) in note.links.iter().zip(expected) {
        assert_eq!(link.kind, LinkKind::Wiki);
        assert_eq!(link.raw_target, target);
        assert_eq!(link.heading.as_deref(), heading);
        assert_eq!(link.alias.as_deref(), alias);
        assert_eq!(slice(content, link.span), raw);
    }
    assert_eq!(note.assets.len(), 2);
    assert_eq!(note.assets[0].kind, AssetKind::WikiEmbed);
    assert_eq!(note.assets[0].target, "embed.png");
    assert_eq!(note.assets[0].alt, None);
    assert_eq!(slice(content, note.assets[0].span), "![[embed.png]]");
    assert_eq!(note.assets[1].kind, AssetKind::WikiEmbed);
    assert_eq!(note.assets[1].target, "embed.png");
    assert_eq!(note.assets[1].alt.as_deref(), Some("alt"));
    assert_eq!(slice(content, note.assets[1].span), "![[embed.png|alt]]");
}

#[test]
fn extracts_local_markdown_links_and_skips_external_targets() {
    let content = concat!(
        "[a](note.md) [b](dir/other.md#sec) [c](foo/bar) [d](note.md#sec) ",
        "[e](https://x.com) [f](http://x.com) [g](mailto:a@b.c) [h](tel:123) ",
        "[i](#local) [j](img.png)",
    );
    let note = parse_note(note_id("notes/links.md"), content, None);
    assert_eq!(note.links.len(), 4);
    let expected = [
        ("note.md", None, Some("a"), "[a](note.md)"),
        (
            "dir/other.md",
            Some("sec"),
            Some("b"),
            "[b](dir/other.md#sec)",
        ),
        ("foo/bar", None, Some("c"), "[c](foo/bar)"),
        ("note.md", Some("sec"), Some("d"), "[d](note.md#sec)"),
    ];
    for (link, (target, heading, alias, raw)) in note.links.iter().zip(expected) {
        assert_eq!(link.kind, LinkKind::Markdown);
        assert_eq!(link.raw_target, target);
        assert_eq!(link.heading.as_deref(), heading);
        assert_eq!(link.alias.as_deref(), alias);
        assert_eq!(slice(content, link.span), raw);
    }
}

#[test]
fn extracts_markdown_images_with_alt_and_spans() {
    let content = "![alt text](img.png) ![](empty.png) ![图](dir/图.png \"title\")";
    let note = parse_note(note_id("notes/images.md"), content, None);
    assert_eq!(note.assets.len(), 3);
    assert_eq!(note.assets[0].kind, AssetKind::MarkdownImage);
    assert_eq!(note.assets[0].target, "img.png");
    assert_eq!(note.assets[0].alt.as_deref(), Some("alt text"));
    assert_eq!(slice(content, note.assets[0].span), "![alt text](img.png)");
    assert_eq!(note.assets[1].target, "empty.png");
    assert_eq!(note.assets[1].alt, None);
    assert_eq!(slice(content, note.assets[1].span), "![](empty.png)");
    assert_eq!(note.assets[2].target, "dir/图.png");
    assert_eq!(note.assets[2].alt.as_deref(), Some("图"));
    assert_eq!(
        slice(content, note.assets[2].span),
        "![图](dir/图.png \"title\")"
    );
}

#[test]
fn extracts_task_items_with_text_spans_and_inline_tags() {
    let content = "- [x] 完成 #done\n- [ ] 未完成\n- 普通项\n";
    let note = parse_note(note_id("notes/tasks.md"), content, None);
    assert_eq!(note.tasks.len(), 2);
    assert!(note.tasks[0].checked);
    assert_eq!(note.tasks[0].text, "完成 #done");
    assert_eq!(slice(content, note.tasks[0].span), "- [x] 完成 #done");
    assert!(!note.tasks[1].checked);
    assert_eq!(note.tasks[1].text, "未完成");
    assert_eq!(slice(content, note.tasks[1].span), "- [ ] 未完成");
    assert_eq!(
        note.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(),
        vec!["done"]
    );
}

#[test]
fn extracts_code_blocks_with_language_and_spans() {
    let content = concat!(
        "```rust\n",
        "fn main() {}\n",
        "```\n",
        "\n",
        "```\n",
        "plain\n",
        "```\n",
        "\n",
        "```python title=demo\n",
        "print(1)\n",
        "```\n",
        "\n",
        "    indented code\n",
    );
    let note = parse_note(note_id("notes/code.md"), content, None);
    assert_eq!(note.code_blocks.len(), 4);
    assert_eq!(note.code_blocks[0].language.as_deref(), Some("rust"));
    assert_eq!(
        slice(content, note.code_blocks[0].span),
        "```rust\nfn main() {}\n```"
    );
    assert_eq!(note.code_blocks[1].language, None);
    assert_eq!(slice(content, note.code_blocks[1].span), "```\nplain\n```");
    assert_eq!(note.code_blocks[2].language.as_deref(), Some("python"));
    assert_eq!(
        slice(content, note.code_blocks[2].span),
        "```python title=demo\nprint(1)\n```"
    );
    assert_eq!(note.code_blocks[3].language, None);
    assert_eq!(slice(content, note.code_blocks[3].span), "indented code");
}

#[test]
fn spans_stay_exact_with_entities_and_backslash_escapes() {
    let content = "A &amp; B #tag\n\n\\#notag and \\[[notlink]] and #ok\n";
    let note = parse_note(note_id("notes/escapes.md"), content, None);
    assert_eq!(
        note.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(),
        vec!["tag", "ok"]
    );
    assert_eq!(slice(content, note.tags[0].span), "#tag");
    assert_eq!(slice(content, note.tags[1].span), "#ok");
    assert!(note.links.is_empty());
}

#[test]
fn tag_glued_to_cjk_text_is_a_tag_but_ascii_words_are_not() {
    let content = "中文#标签 后文。#标点 C# example.com#frag\n";
    let note = parse_note(note_id("notes/cjk_tag.md"), content, None);
    assert_eq!(
        note.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(),
        vec!["标签", "标点"]
    );
}

#[test]
fn inline_scan_can_disable_tags_while_keeping_links() {
    let out = mica_core::parse::inline::scan_inline("#tag [[Link]]", 10, false);
    assert!(out.tags.is_empty());
    assert_eq!(out.links.len(), 1);
    assert_eq!(out.links[0].raw_target, "Link");
    assert_eq!(out.links[0].span, Span { start: 15, end: 23 });
}

#[test]
fn all_tags_merges_frontmatter_and_body_tags_without_duplicates() {
    let content = concat!(
        "---\n",
        "tags: [rust, shared]\n",
        "---\n",
        "Body #rust #body/tag #中文\n",
    );
    let note = parse_note(note_id("notes/all_tags.md"), content, None);
    let tags: Vec<String> = note.all_tags().into_iter().collect();
    assert_eq!(tags, vec!["body/tag", "rust", "shared", "中文"]);
    assert_eq!(note.tags.len(), 3);
}
