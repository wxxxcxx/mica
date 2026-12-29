// Table schema and selection plugin: official Table with trimmed
// Markdown output plus the TSV copy/cut/cell-selection plugin.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Table } from "@tiptap/extension-table";
import { cellSelectionTsv, clearCellSelection } from "./model";

// Table node: official Table with trimmed Markdown output.

export function makeTable() {
  return Table.extend({
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
    },
  });
}

export function makeTableSelectionExtension() {
  return Extension.create({
    name: "micaTableSelection",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      const copyCells = (event: ClipboardEvent, cut: boolean): boolean => {
        const tsv = cellSelectionTsv(editor);
        if (tsv === null || !event.clipboardData) return false;
        event.clipboardData.setData("text/plain", tsv);
        event.preventDefault();
        if (cut) clearCellSelection(editor);
        return true;
      };
      return [
        new Plugin({
          key: new PluginKey("micaTableSelection"),
          props: {
            handleDOMEvents: {
              copy: (_view, event) => copyCells(event, false),
              cut: (_view, event) => copyCells(event, true),
            },
          },
        }),
      ];
    },
  });
}
