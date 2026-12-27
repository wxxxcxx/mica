// Block-range selection helpers built on the official
// @tiptap/extension-node-range NodeRangeSelection (what Tiptap's own
// DragHandle extension drags when a range is active). A block selection
// is a real ProseMirror selection, so clicking, typing, undo and drag
// handle drags all follow ProseMirror's normal selection semantics.
import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import {
  NodeRangeSelection,
  getNodeRangeDecorations,
  isNodeRangeSelection,
} from "@tiptap/extension-node-range";
import { blockAt, blocksMarkdown, revalidateBlock, type BlockRef } from "./blockops";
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
      const editor = this.editor as Editor;
      const copyBlocks = (event: ClipboardEvent, cut: boolean): boolean => {
        const { selection } = editor.state;
        let blocks: BlockRef[] = [];
        if (isNodeRangeSelection(selection)) {
          blocks = selectedBlocks(editor);
        } else if (selection instanceof NodeSelection && selection.node.isBlock) {
          const block = blockAt(editor, selection.from, "after");
          if (block && block.pos === selection.from) blocks = [block];
        }
        if (!blocks.length || !event.clipboardData) return false;
        // Markdown, not ProseMirror's default text/plain: the default
        // drops atom nodes (wiki links, embeds, images) to empty
        // strings, so a copied block lost its [[links]] and ![[embeds]].
        event.clipboardData.setData("text/plain", blocksMarkdown(editor, blocks));
        event.preventDefault();
        if (cut) deleteCapturedBlocks(editor, blocks);
        return true;
      };
      return [
        new Plugin({
          key: new PluginKey("micaBlockRange"),
          props: {
            attributes: () =>
              isNodeRangeSelection(editor.state.selection)
                ? { class: "ProseMirror-noderangeselection" }
                : { class: "" },
            decorations: (state) => {
              const { selection } = state;
              if (isNodeRangeSelection(selection)) {
                return getNodeRangeDecorations([...selection.ranges]);
              }
              return null;
            },
            // No mousedown drag-select conversion: a cross-block text
            // drag stays a text selection (Notion behaviour), so copy
            // and typing act on the selected text, not whole blocks.
            // Block selection has explicit entries instead: the drag
            // handle, Escape, and Shift+Arrow once a range is active.
            // (The old conversion also leaked its document mouseup
            // listener when the button was released outside the window.)
            handleDOMEvents: {
              copy: (_view, event) => copyBlocks(event, false),
              cut: (_view, event) => copyBlocks(event, true),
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
  if (!isNodeRangeSelection(editor.state.selection)) return false;
  return deleteCapturedBlocks(editor, selectedBlocks(editor));
}

/**
 * Delete exactly the captured blocks, revalidated against the current
 * document. Async flows (menu cut after the clipboard write resolves)
 * must not delete whatever selection happens to be active by then:
 * if any captured block changed, moved non-contiguously, or became
 * ambiguous, nothing is deleted.
 */
export function deleteCapturedBlocks(editor: Editor, captured: BlockRef[]): boolean {
  if (!captured.length || editor.state.doc.childCount === 0) return false;
  const fresh: BlockRef[] = [];
  for (const block of captured) {
    const resolved = revalidateBlock(editor, block);
    if (!resolved) return false;
    fresh.push(resolved);
  }
  fresh.sort((a, b) => a.pos - b.pos);
  for (let i = 1; i < fresh.length; i += 1) {
    if (fresh[i].pos !== fresh[i - 1].pos + fresh[i - 1].node.nodeSize) return false;
  }
  const from = fresh[0].pos;
  const to = fresh[fresh.length - 1].pos + fresh[fresh.length - 1].node.nodeSize;
  const tr = editor.state.tr.delete(from, to);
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

/**
 * Shift+Arrow with an active block range: move the head one block,
 * keeping the anchor block fixed, so reversing direction shrinks the
 * range back toward the anchor instead of only ever growing it. The
 * selection direction (which end is the anchor) is preserved in the
 * new NodeRangeSelection.
 */
export function shiftBlockRangeSelection(editor: Editor, direction: -1 | 1): boolean {
  const { selection, doc } = editor.state;
  if (!isNodeRangeSelection(selection)) return false;
  const blocks = topLevelBlocks(doc);
  if (!blocks.length) return true;
  const firstIndex = blocks.findIndex((block) => block.pos === selection.ranges[0].$from.pos);
  const lastRange = selection.ranges[selection.ranges.length - 1];
  const lastIndex = blocks.findIndex((block) => block.pos === lastRange.$from.pos);
  if (firstIndex < 0 || lastIndex < firstIndex) return true;
  const anchorIndex = selection.isForwards ? firstIndex : lastIndex;
  const headIndex = selection.isForwards ? lastIndex : firstIndex;
  const nextHead = Math.max(0, Math.min(blocks.length - 1, headIndex + direction));
  if (nextHead === headIndex) return true;
  const anchorBlock = blocks[anchorIndex];
  const headBlock = blocks[nextHead];
  const anchor =
    anchorIndex <= nextHead ? anchorBlock.pos : anchorBlock.pos + anchorBlock.node.nodeSize;
  const head =
    anchorIndex <= nextHead ? headBlock.pos + headBlock.node.nodeSize : headBlock.pos;
  const next = NodeRangeSelection.create(doc, anchor, head, 0);
  editor.view.dispatch(editor.state.tr.setSelection(next));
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
