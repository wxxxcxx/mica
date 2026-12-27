// Block-selection keyboard layer (replication doc §3): Escape / Arrow
// block-range selection, block-scoped Mod-a cycle, Mod-d duplicate,
// Mod-Shift+Arrow moves, Mod-k link editor, Delete/Backspace on selected
// blocks. Block ranges are the official @tiptap/extension-node-range
// NodeRangeSelection (see ./selection), the same selection Tiptap's
// DragHandle extension drags.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { currentBlock, duplicateBlock, moveBlock } from "./blockops";
import { topLevelBlocks } from "./missing";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectBlockRange,
  shiftBlockRangeSelection,
  setBlockRangeSelection,
} from "./selection";

/**
 * Enter on a node selection. Text blocks take the caret inside;
 * inline atoms (image, wiki link, inline math) move the caret past
 * them; block atoms (TOC, link card, rule, block math) open a new
 * paragraph below, Notion-style. The old code always placed the
 * caret at from+1, which is not a valid text position inside an
 * atom and could throw.
 */
export function handleNodeSelectionEnter(editor: Editor): boolean {
  const { selection, doc } = editor.state;
  if (!(selection instanceof NodeSelection)) return false;
  try {
    const node = selection.node;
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

/** Collapse a block-range selection back to a caret at the range start. */
function collapseToText(editor: Editor): boolean {
  const { selection, doc } = editor.state;
  if (!isNodeRangeSelection(selection)) return false;
  const pos = Math.min(selection.from + 1, doc.content.size);
  const next = TextSelection.near(doc.resolve(pos));
  editor.view.dispatch(editor.state.tr.setSelection(next));
  editor.view.focus();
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

/** Block-selection keyboard layer (replication doc §3). */
export const BlockKeys = Extension.create({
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
      Escape: () => {
        const { selection } = editor.state;
        if (isNodeRangeSelection(selection)) {
          // Range -> single block -> caret (gradual exit).
          if (selection.ranges.length > 1) {
            const block = currentBlock(editor);
            if (block) return selectBlockRange(editor, block);
          }
          return collapseToText(editor);
        }
        const block = currentBlock(editor);
        if (!block) return false;
        return selectBlockRange(editor, block);
      },
      "Shift-ArrowDown": () => shiftBlockRangeSelection(editor, 1),
      "Shift-ArrowUp": () => shiftBlockRangeSelection(editor, -1),
      "Mod-k": () => {
        window.dispatchEvent(new CustomEvent("mica:link-editor"));
        return true;
      },
      ArrowDown: () => {
        if (isNodeRangeSelection(editor.state.selection)) {
          return stepSingleBlock(editor, 1);
        }
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        const blocks = topLevelBlocks(editor.state.doc);
        const index = blocks.findIndex((block) => block.pos === selection.from);
        const next = blocks[index + 1];
        return next ? selectBlockRange(editor, next) : false;
      },
      ArrowUp: () => {
        if (isNodeRangeSelection(editor.state.selection)) {
          return stepSingleBlock(editor, -1);
        }
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        const blocks = topLevelBlocks(editor.state.doc);
        const index = blocks.findIndex((block) => block.pos === selection.from);
        const prev = index > 0 ? blocks[index - 1] : null;
        return prev ? selectBlockRange(editor, prev) : false;
      },
      Enter: () => {
        const { selection } = editor.state;
        if (isNodeRangeSelection(selection)) return collapseToText(editor);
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

/** Arrow (no shift) moves a single-block range to the previous/next block. */
function stepSingleBlock(editor: Editor, direction: -1 | 1): boolean {
  const { selection, doc } = editor.state;
  if (!isNodeRangeSelection(selection) || selection.ranges.length !== 1) return false;
  const blocks = topLevelBlocks(doc);
  const index = blocks.findIndex((block) => block.pos === selection.from);
  const next = blocks[index + direction];
  if (!next) return false;
  return selectBlockRange(editor, next);
}
