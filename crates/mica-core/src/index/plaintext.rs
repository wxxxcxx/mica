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

#[cfg(test)]
mod tests {
    use super::extract_plain_text;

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
