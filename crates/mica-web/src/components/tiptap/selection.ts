// Block-range selection helpers built on the official
// @tiptap/extension-node-range NodeRangeSelection (what Tiptap's own
// DragHandle extension drags when a range is active). A block selection
// is a real ProseMirror selection, so clicking, typing, undo and drag
// handle drags all follow ProseMirror's normal selection semantics.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import {
  NodeRangeSelection,
  getNodeRangeDecorations,
  getSelectionRanges,
  isNodeRangeSelection,
} from "@tiptap/extension-node-range";
import type { BlockRef } from "./blockops";
import { topLevelBlocks } from "./missing";

/**
 * Block-range selection decorations (official NodeRangeSelection, like
 * Tiptap's NodeRange extension) without its default keyboard shortcuts —
 * BlockKeys owns those. Keeps the `ProseMirror-selectednoderange` class
 * on every selected block and suppresses the native text highlight while
 * a block range is active.
 */
export function makeBlockRangeExtension() {
  return Extension.create({
    name: "micaBlockRange",
    addProseMirrorPlugins() {
      let activeMouseSelection = false;
      return [
        new Plugin({
          key: new PluginKey("micaBlockRange"),
          props: {
            attributes: () =>
              isNodeRangeSelection(this.editor.state.selection)
                ? { class: "ProseMirror-noderangeselection" }
                : { class: "" },
            decorations: (state) => {
              const { selection } = state;
              if (isNodeRangeSelection(selection)) {
                return getNodeRangeDecorations([...selection.ranges]);
              }
              if (activeMouseSelection && !selection.$from.sameParent(selection.$to)) {
                const ranges = getSelectionRanges(selection.$from, selection.$to, 0);
                if (ranges.length) return getNodeRangeDecorations(ranges);
              }
              return null;
            },
            handleDOMEvents: {
              mousedown: (view, event) => {
                // Click-drag across blocks (no modifier) shows block-range
                // decorations live, matching Notion's drag-select.
                if (event.button !== 0) return false;
                activeMouseSelection = true;
                const onUp = () => {
                  activeMouseSelection = false;
                  const { state } = view;
                  const { $anchor, $head } = state.selection;
                  const ranges = getSelectionRanges($anchor, $head, 0);
                  if (ranges.length > 1) {
                    const from = ranges[0].$from.pos;
                    const to = ranges[ranges.length - 1].$to.pos;
                    const next = NodeRangeSelection.create(state.doc, from, to, 0);
                    view.dispatch(state.tr.setSelection(next));
                  }
                };
                document.addEventListener("mouseup", onUp, { once: true });
                return false;
              },
            },
          },
        }),
      ];
    },
  });
}

/** Top-level blocks covered by the current block-range selection. */
export function selectedBlocks(editor: Editor): BlockRef[] {
  const { selection, doc } = editor.state;
  if (!isNodeRangeSelection(selection)) return [];
  const blocks = topLevelBlocks(doc);
  const out: BlockRef[] = [];
  for (const range of selection.ranges) {
    const pos = range.$from.pos;
    const block = blocks.find((entry) => entry.pos === pos);
    if (block) out.push(block);
  }
  return out;
}

/** Dispatch a block-range selection over [from, to] of top-level blocks. */
export function setBlockRangeSelection(editor: Editor, from: number, to: number): boolean {
  const { doc } = editor.state;
  if (doc.childCount === 0) return false;
  const start = Math.max(0, Math.min(from, doc.content.size));
  const end = Math.max(start, Math.min(to, doc.content.size));
  const selection = NodeRangeSelection.create(doc, start, end, 0);
  if (!selection.ranges.length) return false;
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  editor.view.focus();
  return true;
}

/** Select a single top-level block (replaces the old NodeSelection mode). */
export function selectBlockRange(editor: Editor, block: BlockRef): boolean {
  return setBlockRangeSelection(editor, block.pos, block.pos + block.node.nodeSize);
}

/** Duplicate all blocks in the current block-range selection below them. */
export function duplicateSelectedBlocks(editor: Editor): boolean {
  const { state } = editor;
  const { selection } = state;
  if (!isNodeRangeSelection(selection)) return false;
  const from = selection.from;
  const to = selection.to;
  if (from >= to) return false;
  const content = state.doc.slice(from, to).content;
  if (!content.size) return false;
  const tr = state.tr.insert(to, content);
  tr.setSelection(NodeRangeSelection.create(tr.doc, to, to + content.size, 0));
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** Delete every block in the current block-range selection. */
export function deleteSelectedBlocks(editor: Editor): boolean {
  const { state } = editor;
  const { selection, doc } = state;
  if (!isNodeRangeSelection(selection)) return false;
  const from = selection.from;
  const to = selection.to;
  if (from >= to || doc.childCount === 0) return false;
  const tr = state.tr.delete(from, to);
  if (tr.doc.childCount === 0) tr.insert(0, editor.schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
  tr.scrollIntoView();
  // Own undo event (see deleteBlock in blockops).
  closeHistory(tr);
  editor.view.dispatch(tr);
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.focus();
  return true;
}

/** Move the selected block range one block up or down (Notion swap). */
export function moveSelectedBlocks(editor: Editor, direction: -1 | 1): boolean {
  const { state } = editor;
  const { selection, doc } = state;
  if (!isNodeRangeSelection(selection)) return false;
  const blocks = topLevelBlocks(doc);
  const from = selection.from;
  const to = selection.to;
  const firstIdx = blocks.findIndex((block) => block.pos === from);
  const lastIdx = blocks.findIndex((block) => block.pos + block.node.nodeSize === to);
  if (firstIdx < 0 || lastIdx < firstIdx) return false;
  if (direction === -1 && firstIdx === 0) return false;
  if (direction === 1 && lastIdx >= blocks.length - 1) return false;
  const nodes = blocks.map((block) => block.node);
  const moved = nodes.splice(firstIdx, lastIdx - firstIdx + 1);
  const insertIndex = direction === -1 ? firstIdx - 1 : firstIdx + 1;
  nodes.splice(insertIndex, 0, ...moved);
  let newFrom = 0;
  for (let i = 0; i < insertIndex; i += 1) newFrom += nodes[i].nodeSize;
  const newTo = newFrom + moved.reduce((sum, node) => sum + node.nodeSize, 0);
  const tr = state.tr.replaceWith(0, doc.content.size, nodes);
  tr.setSelection(NodeRangeSelection.create(tr.doc, newFrom, newTo, 0));
  tr.scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}
