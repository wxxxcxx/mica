// Table node: official Table with trimmed Markdown output.
import { Table } from "@tiptap/extension-table";

export function makeTable() {
  return Table.extend({
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
    },
  });
}
