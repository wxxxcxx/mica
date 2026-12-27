//! Markdown-to-plain-text extraction for BM25 indexing.

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};

/// Strip Markdown syntax from a note body and return whitespace-normalized text.
///
/// Headings, paragraphs, list items, table cells and code block contents are
/// kept; link destinations, images, markers and HTML are dropped. Segments are
/// joined with a single space so adjacent blocks never fuse into one token.
pub fn extract_plain_text(markdown_body: &str) -> String {
    let options =
        Options::ENABLE_TASKLISTS | Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let mut pieces: Vec<String> = Vec::new();
    let mut image_depth = 0usize;
    for event in Parser::new_ext(markdown_body, options) {
        match event {
            Event::Start(Tag::Image { .. }) => image_depth += 1,
            Event::End(TagEnd::Image) => image_depth = image_depth.saturating_sub(1),
            Event::Text(text) | Event::Code(text) if image_depth == 0 => {
                pieces.push(text.to_string());
            }
            Event::SoftBreak | Event::HardBreak => pieces.push(" ".to_owned()),
            _ => {}
        }
    }
    pieces
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Short plain-text excerpt for note cards: the start of the body with a
/// leading copy of the title (the H1) removed so cards do not repeat it.
pub fn excerpt_from_plain_text(plain_body: &str, title: &str) -> String {
    let body = plain_body.trim();
    let body = body
        .strip_prefix(title.trim())
        .map(str::trim_start)
        .filter(|rest| !rest.is_empty())
        .unwrap_or(body);
    const MAX_CHARS: usize = 160;
    if body.chars().count() <= MAX_CHARS {
        return body.to_owned();
    }
    let cut: String = body.chars().take(MAX_CHARS).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::{excerpt_from_plain_text, extract_plain_text};

    #[test]
    fn excerpt_drops_leading_title_and_truncates() {
        assert_eq!(
            excerpt_from_plain_text("Title First paragraph here", "Title"),
            "First paragraph here"
        );
        assert_eq!(excerpt_from_plain_text("Only title", "Only title"), "Only title");
        let long = "word ".repeat(60);
        let excerpt = excerpt_from_plain_text(&long, "Other");
        assert!(excerpt.chars().count() <= 161 && excerpt.ends_with('…'));
    }

    #[test]
    fn strips_markdown_and_separates_blocks() {
        let body = "\
# Title

Paragraph with **bold** and `inline` and [link](target.md).

- item one
- item two

```rust
fn main() {}
```

| A | B |
| - | - |
| 1 | 2 |
";
        let text = extract_plain_text(body);
        assert_eq!(
            text,
            "Title Paragraph with bold and inline and link . item one item two fn main() {} A B 1 2"
        );
        assert!(!text.contains("target.md"));
    }

    #[test]
    fn handles_empty_and_image_only_bodies() {
        assert_eq!(extract_plain_text(""), "");
        assert_eq!(extract_plain_text("![alt](img.png)"), "");
    }
}
