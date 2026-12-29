// Paragraph node: official Paragraph without stray blank lines in Markdown.
import { Paragraph } from "@tiptap/extension-paragraph";

export function makeParagraph() {
  return Paragraph.extend({
    renderMarkdown(node, helpers) {
      const content = Array.isArray(node.content) ? node.content : [];
      if (content.length === 0) return "";
      return helpers.renderChildren(content);
    },
  });
}
