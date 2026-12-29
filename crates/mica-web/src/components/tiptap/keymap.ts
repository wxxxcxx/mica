// Block-selection keyboard layer (replication doc §3): Escape / Arrow
// block-range selection, block-scoped Mod-a cycle, Mod-d duplicate,
// Mod-Shift+Arrow moves, Mod-k link editor, Delete/Backspace on selected
// blocks. Block ranges are the official @tiptap/extension-node-range
// NodeRangeSelection (see ./selection), the same selection Tiptap's
// DragHandle extension drags.
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { currentBlock, duplicateBlock, moveBlock } from "./blockops";
import { selectAllTableCells } from "./elements/table/tablesel";
import type { EditorHostRef } from "./host";
import { enterMermaidPreviewSource } from "./elements/mermaid/preview";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  enterBlockSelection,
  escapeBlockSelection,
  moveSelectedBlocks,
  selectBlockRange,
  shiftBlockRangeSelection,
  setBlockRangeSelection,
  stepBlockSelection,
} from "./selection";

/**
 * Enter on a node selection. Text blocks take the caret inside;
 * inline atoms (image, wiki link, inline math) move the caret past
 * them; block atoms (TOC, link card, rule, block math) open a new
 * paragraph below, Notion-style. The old code always placed the
 * caret at from+1, which is not a valid text position inside an
 * atom and could throw.
 *
 * A Mermaid preview is the one rendered textblock: Enter enters its
 * source through the NodeView's enterSource (the second-tap path),
 * which flips preview off and unregisters the guard before placing
 * the caret. Placing the caret directly left the preview mounted
 * and the guard bounced the selection back to RenderedSelected.
 */
export function handleNodeSelectionEnter(editor: Editor): boolean {
  const { selection, doc } = editor.state;
  if (!(selection instanceof NodeSelection)) return false;
  try {
    const node = selection.node;
    if (node.type.name === "codeBlock" && enterMermaidPreviewSource(node)) {
      return true;
    }
    if (node.isTextblock && !node.isAtom) {
      const inside = Math.min(selection.from + 1, selection.to - 1);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(doc, inside)),
      );
      return true;
    }
    if (node.isInline) {
      const after = TextSelection.near(doc.resolve(selection.to), 1);
      editor.view.dispatch(editor.state.tr.setSelection(after));
      return true;
    }
    const paragraph = editor.schema.nodes.paragraph.create();
    const tr = editor.state.tr.insert(selection.to, paragraph);
    tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
    editor.view.dispatch(tr);
    return true;
  } catch {
    // Never let Enter on an atom bubble a RangeError into the editor.
    return true;
  }
}

/**
 * Delete an empty top-level paragraph as its own undo event.
 *
 * The transaction does enter history, but prosemirror-history groups
 * changes within 500ms: Enter (creates the empty block) followed
 * quickly by Backspace (deletes it) formed one group, so Ctrl+Z
 * reverted both and looked like the deletion could not be undone.
 * closeHistory forces a fresh group for the deletion, and a second
 * empty closeHistory transaction stops following typing from joining
 * the deletion's group. Returns false for anything else so the
 * default join/lift behaviour keeps handling it.
 */
function deleteEmptyParagraph(editor: Editor, direction: -1 | 1): boolean {
  const { state } = editor;
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const { $from } = selection;
  if ($from.depth !== 1) return false;
  const block = $from.parent;
  if (block.type.name !== "paragraph" || block.content.size !== 0) return false;
  if (doc.childCount <= 1) return false;
  const pos = $from.before(1);
  const index = $from.index(0);
  // Backspace needs a previous block to land in, Delete a next one;
  // at the document edge the default keymap already does the right
  // thing (nothing / join).
  if (direction === -1 && index === 0) return false;
  if (direction === 1 && index >= doc.childCount - 1) return false;
  const tr = state.tr.delete(pos, pos + block.nodeSize);
  const caret =
    direction === -1
      ? Math.max(0, pos - 1)
      : Math.min(pos + 1, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(caret), direction));
  closeHistory(tr);
  editor.view.dispatch(tr);
  editor.view.dispatch(closeHistory(editor.state.tr));
  return true;
}

/**
 * Mark shortcuts over a selection containing an inline atom (wiki
 * link/embed, image, inline math) serialise to wrappers the atom drops
 * (`**[[Note]]**`). The bubble menu disables those actions; the
 * keyboard equivalents are swallowed here for the same reason.
 */
function atomMarkGuard(editor: Editor) {
  return new Plugin({
    key: new PluginKey("micaAtomMarkGuard"),
    props: {
      handleKeyDown(_view, event) {
        if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
        const key = event.key.toLowerCase();
        const isMarkShortcut =
          (!event.shiftKey && (key === "b" || key === "i" || key === "e" || key === "k")) ||
          (event.shiftKey && (key === "s" || key === "h"));
        if (!isMarkShortcut) return false;
        const { from, to } = editor.state.selection;
        const { doc } = editor.state;
        if (from === to) return false;
        let hasAtom = false;
        doc.nodesBetween(from, to, (node) => {
          if (hasAtom) return false;
          if (["wikiLink", "wikiEmbed", "image", "inlineMath"].includes(node.type.name)) {
            hasAtom = true;
            return false;
          }
          return true;
        });
        return hasAtom;
      },
    },
  });
}

/** Block-selection keyboard layer (replication doc §3). Mod-k opens
 *  the link dialog through the host session command. */
export function makeBlockKeys(hostRef: EditorHostRef) {
  return Extension.create({
    name: "micaBlockKeys",
    // Ahead of the mark extensions so the atom guard sees Mod-b/i/…
    // before they apply; every shortcut below returns false when it does
    // not apply, so nothing else is shadowed.
    priority: 1000,
    addProseMirrorPlugins() {
      return [atomMarkGuard(this.editor as Editor)];
    },
    addKeyboardShortcuts() {
      const editor = this.editor as Editor;
      return {
        // Two-stage: text -> block selection -> cleared (AFFiNE).
        Escape: () => escapeBlockSelection(editor),
        "Shift-ArrowDown": () => shiftBlockRangeSelection(editor, 1),
        "Shift-ArrowUp": () => shiftBlockRangeSelection(editor, -1),
        "Mod-k": () => {
          hostRef.current.commands.openLinkEditor();
          return true;
        },
        ArrowDown: () => stepBlockSelection(editor, 1),
        ArrowUp: () => stepBlockSelection(editor, -1),
        Enter: () => {
          const { selection } = editor.state;
          if (isNodeRangeSelection(selection)) return enterBlockSelection(editor);
          return handleNodeSelectionEnter(editor);
        },
        "Mod-d": () => {
          if (isNodeRangeSelection(editor.state.selection) && duplicateSelectedBlocks(editor)) {
            return true;
          }
          const block = currentBlock(editor);
          if (!block) return false;
          duplicateBlock(editor, block);
          return true;
        },
        "Mod-Shift-ArrowUp": () => {
          if (isNodeRangeSelection(editor.state.selection)) return moveSelectedBlocks(editor, -1);
          const block = currentBlock(editor);
          return block ? moveBlock(editor, block, -1) : false;
        },
        "Mod-Shift-ArrowDown": () => {
          if (isNodeRangeSelection(editor.state.selection)) return moveSelectedBlocks(editor, 1);
          const block = currentBlock(editor);
          return block ? moveBlock(editor, block, 1) : false;
        },
        "Mod-Enter": () => {
          if (editor.isActive("taskItem")) {
            const checked = Boolean(editor.getAttributes("taskItem").checked);
            return editor.chain().focus().updateAttributes("taskItem", { checked: !checked }).run();
          }
          return false;
        },
        "Mod-a": () => {
          const { selection, doc } = editor.state;
          if (isNodeRangeSelection(selection)) {
            const coversAll = selection.from === 0 && selection.to === doc.content.size;
            if (coversAll) return editor.commands.selectAll();
            return setBlockRangeSelection(editor, 0, doc.content.size);
          }
          // Cell rectangle: first Mod-a takes the whole table, the
          // next falls through to the block-range cycle below.
          if (selectAllTableCells(editor)) return true;
          if (selection instanceof NodeSelection) {
            return setBlockRangeSelection(editor, 0, doc.content.size);
          }
          const block = currentBlock(editor);
          if (!block) return false;
          const $from = doc.resolve(selection.from);
          const parent = $from.parent;
          const textSelected =
            selection.from === $from.start() && selection.to === $from.end();
          if (!textSelected && parent.isTextblock && parent.textContent.length > 0) {
            editor.view.dispatch(
              editor.state.tr.setSelection(
                TextSelection.create(doc, $from.start(), $from.end()),
              ),
            );
            return true;
          }
          return selectBlockRange(editor, block);
        },
        Delete: () =>
          isNodeRangeSelection(editor.state.selection)
            ? deleteSelectedBlocks(editor)
            : deleteEmptyParagraph(editor, 1),
        Backspace: () =>
          isNodeRangeSelection(editor.state.selection)
            ? deleteSelectedBlocks(editor)
            : deleteEmptyParagraph(editor, -1),
      };
    },
  });
}

/**
 * Tab fallback (AFFiNE §2.16/2.17): paragraph indent + swallow.
 *
 * Registered at low priority so every stock Tab owner runs first:
 * code block indentation (elements/code-block/extension.tsx `enableTabIndentation`), list
 * sink/lift, table cell jump, and the slash/completion menus. This
 * handler only sees Tab when all of those declined — a plain
 * paragraph, a heading, the first list item (nothing to sink into),
 * the first table cell on Shift-Tab, a block selection. AFFiNE
 * indents the paragraph and otherwise swallows Tab so focus never
 * leaves the editor; before this, Tab jumped to the next focusable
 * element in all of those cases.
 *
 * Paragraph indent is one level of 2 leading spaces, stored as text
 * so it round-trips through Markdown (`  hello` re-parses to the
 * same paragraph; `.ProseMirror` `white-space: break-spaces` makes
 * it visible). It is capped at one level: a second level would be
 * 4 leading spaces, which Markdown parses as an indented code
 * block, so Tab on an already-indented paragraph is a no-op rather
 * than corrupting the block type on the next open. Shift-Tab
 * removes up to 2 leading spaces. Headings and table cells have no
 * leading-space expression (`##   hi` / `|   hi |` re-parse without
 * the spaces), empty paragraphs lose them too, and an image-only
 * paragraph would stop being image-only — all of those just
 * swallow. External Markdown readers strip 1-3 leading spaces, so
 * the indent is a Mica-visible, file-preserved level, not portable
 * rendering.
 */
const TAB_INDENT = "  ";
const NO_INDENT_ANCESTORS = new Set([
  "listItem",
  "taskItem",
  "tableCell",
  "tableHeader",
  "codeBlock",
]);

type IndentTarget = { start: number; leading: number };

function collectIndentTargets(
  node: PMNode,
  pos: number,
  ancestors: string[],
  from: number,
  to: number,
  targets: IndentTarget[],
) {
  if (node.type.name === "paragraph") {
    const parent = ancestors[ancestors.length - 1];
    const start = pos + 1;
    const end = start + node.content.size;
    const touched =
      from === to ? from >= start && from <= end : from < end && to > start;
    const imageOnly =
      node.childCount === 1 &&
      ["image", "wikiEmbed"].includes(node.firstChild?.type.name ?? "");
    const blankText =
      node.childCount > 0 &&
      node.children.every((child) => child.isText) &&
      node.textContent.trim() === "";
    if (
      touched &&
      (parent === "doc" || parent === "blockquote" || parent === "callout") &&
      !ancestors.some((name) => NO_INDENT_ANCESTORS.has(name)) &&
      node.content.size > 0 &&
      !imageOnly &&
      !blankText
    ) {
      const first = node.firstChild;
      const leading =
        first?.isText && first.text ? /^ */.exec(first.text)?.[0].length ?? 0 : 0;
      targets.push({ start, leading });
    }
    return;
  }
  node.forEach((child, offset) => {
    const childPos = pos + (node.type.name === "doc" ? 0 : 1) + offset;
    collectIndentTargets(child, childPos, [...ancestors, node.type.name], from, to, targets);
  });
}

/**
 * Handle Tab (direction 1) / Shift-Tab (-1) after the stock owners
 * declined. Always returns true for an editable editor: indent what
 * can be indented, swallow the rest so focus stays in the editor.
 * Also wired to the mobile toolbar indent buttons, which try
 * sink/lift first and land here for paragraphs.
 */
export function handleTabFallback(editor: Editor, direction: 1 | -1): boolean {
  if (editor.isEditable === false) return false;
  const { state } = editor;
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return true;
  const targets: IndentTarget[] = [];
  collectIndentTargets(state.doc, 0, [], selection.from, selection.to, targets);
  const edits = targets
    .map((target) =>
      direction === 1
        ? target.leading >= TAB_INDENT.length
          ? null
          : { start: target.start, remove: 0 }
        : target.leading === 0
          ? null
          : { start: target.start, remove: Math.min(TAB_INDENT.length, target.leading) },
    )
    .filter((edit): edit is { start: number; remove: number } => edit !== null)
    .sort((a, b) => b.start - a.start);
  if (edits.length === 0) return true;
  const tr = state.tr;
  for (const edit of edits) {
    if (direction === 1) tr.insertText(TAB_INDENT, edit.start);
    else tr.delete(edit.start, edit.start + edit.remove);
  }
  // Assoc 1 keeps a caret/selection start that sat at the paragraph
  // start in front of the text (after the inserted indent), matching
  // AFFiNE's unchanged cursor relative to the block text.
  tr.setSelection(
    TextSelection.create(
      tr.doc,
      tr.mapping.map(selection.from, 1),
      tr.mapping.map(selection.to, 1),
    ),
  );
  editor.view.dispatch(tr);
  return true;
}

/** Low-priority Tab/Shift-Tab: paragraph indent, else swallow. */
export const TabFallbackKeys = Extension.create({
  name: "micaTabFallbackKeys",
  // Below every stock Tab owner (default priority 100: code block,
  // list item, table, slash/completion suggestion plugins) and far
  // below BlockKeys, so this only fires when they all declined.
  priority: 10,
  addKeyboardShortcuts() {
    const editor = this.editor as Editor;
    return {
      Tab: () => handleTabFallback(editor, 1),
      "Shift-Tab": () => handleTabFallback(editor, -1),
    };
  },
});
