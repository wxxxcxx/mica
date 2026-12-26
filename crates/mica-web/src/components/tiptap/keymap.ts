// Block-selection keyboard layer (replication doc §3): Escape / Arrow
// block-range selection, block-scoped Mod-a cycle, Mod-d duplicate,
// Mod-Shift+Arrow moves, Mod-k link editor, Delete/Backspace on selected
// blocks. Block ranges are the official @tiptap/extension-node-range
// NodeRangeSelection (see ./selection), the same selection Tiptap's
// DragHandle extension drags.
import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { currentBlock, duplicateBlock, moveBlock } from "./blockops";
import { topLevelBlocks } from "./missing";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectBlockRange,
  setBlockRangeSelection,
} from "./selection";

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

/** Block-selection keyboard layer (replication doc §3). */
export const BlockKeys = Extension.create({
  name: "micaBlockKeys",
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
      "Shift-ArrowDown": () => expandBlockRange(editor, 1),
      "Shift-ArrowUp": () => expandBlockRange(editor, -1),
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
        if (!(selection instanceof NodeSelection)) return false;
        const inside = Math.min(selection.from + 1, selection.to - 1);
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, inside)),
        );
        return true;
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
        isNodeRangeSelection(editor.state.selection) ? deleteSelectedBlocks(editor) : false,
      Backspace: () =>
        isNodeRangeSelection(editor.state.selection) ? deleteSelectedBlocks(editor) : false,
    };
  },
});

/** Shift+Arrow while a block range is active extends/shrinks it. */
function expandBlockRange(editor: Editor, direction: -1 | 1): boolean {
  const { selection, doc } = editor.state;
  if (!isNodeRangeSelection(selection)) return false;
  const blocks = topLevelBlocks(doc);
  if (!blocks.length) return true;
  const firstPos = selection.ranges[0].$from.pos;
  const lastRange = selection.ranges[selection.ranges.length - 1];
  const firstIndex = blocks.findIndex((block) => block.pos === firstPos);
  const lastIndex = blocks.findIndex((block) => block.pos === lastRange.$from.pos);
  if (firstIndex < 0 || lastIndex < 0) return true;
  if (direction === 1) {
    const next = blocks[lastIndex + 1];
    if (!next) return true;
    return setBlockRangeSelection(editor, selection.anchor, next.pos + next.node.nodeSize);
  }
  const prev = blocks[firstIndex - 1];
  if (!prev) return true;
  return setBlockRangeSelection(editor, selection.anchor, prev.pos);
}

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
