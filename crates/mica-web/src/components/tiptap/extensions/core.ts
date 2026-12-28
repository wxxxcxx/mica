// Small fixes to stock nodes (hard break, table, paragraph).
import { HardBreak } from "@tiptap/extension-hard-break";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Table } from "@tiptap/extension-table";

// ------------------------------------------------------------- hard break
export const MicaHardBreak = HardBreak.extend({
  markdownTokenizer: {
    name: "br",
    level: "inline",
    start: (src: string) => src.search(/<br\s*\/?>/i),
    tokenize(src: string) {
      const match = /^<br\s*\/?>/i.exec(src);
      if (!match) return undefined;
      return { type: "br", raw: match[0] };
    },
  },
});

export function makeTable() {
  return Table.extend({
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
    },
  });
}

export function makeParagraph() {
  return Paragraph.extend({
    renderMarkdown(node, helpers) {
      const content = Array.isArray(node.content) ? node.content : [];
      if (content.length === 0) return "";
      return helpers.renderChildren(content);
    },
  });
}
