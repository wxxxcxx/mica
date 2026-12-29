// Block operations for the Tiptap UI layer. Turn-into conversions live
// in turninto.ts and table operations in elements/table/model.ts; both are
// re-exported here so existing imports keep working. All operations
// are ProseMirror transactions on the document; Markdown is only produced
// by the serializer on save, so nothing here can invent file syntax.
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { NodeRangeSelection, isNodeRangeSelection } from "@tiptap/extension-node-range";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";

export * from "./turninto";
export * from "./elements/table/model";

export type BlockRef = {
  pos: number;
  node: PMNode;
  /**
   * Neighbouring blocks at capture time, for revalidateBlock to tell
   * identical duplicate blocks apart after the document shifts.
   * Absent on hand-built refs; present on everything blockAt returns.
   */
  prev?: PMNode | null;
  next?: PMNode | null;
};

function blockRefAt(doc: PMNode, index: number): BlockRef {
  let pos = 0;
  let node: PMNode | null = null;
  let prev: PMNode | null = null;
  let next: PMNode | null = null;
  doc.forEach((child, offset, childIndex) => {
    if (childIndex === index - 1) prev = child;
    if (childIndex === index) {
      pos = offset;
      node = child;
    }
    if (childIndex === index + 1) next = child;
  });
  return { pos, node: node as unknown as PMNode, prev, next };
}

/**
 * Top-level block containing `pos`.
 *
 * A pos exactly on a block boundary belongs to the block that ends
 * there by default (`bias: "before"`): pointer coordinates on the
 * seam between two blocks (hover handle, right-click at a block's
 * bottom edge) used to resolve to the following block, so the menu
 * acted on the wrong block. Callers that hold a block *start* (a
 * NodeRange/Node selection, selectBlock) pass `bias: "after"` so the
 * block starting at `pos` wins. The document edges always resolve
 * to the first/last block.
 */
export function blockAt(
  editor: Editor,
  pos: number,
  bias: "before" | "after" = "before",
): BlockRef | null {
  const { doc } = editor.state;
  if (doc.childCount === 0) return null;
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  if (clamped === 0) return blockRefAt(doc, 0);
  let index = doc.childCount - 1;
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const node = doc.child(i);
    const end = offset + node.nodeSize;
    const inside =
      bias === "after"
        ? clamped >= offset && clamped < end
        : clamped > offset && clamped <= end;
    if (inside) {
      index = i;
      break;
    }
    offset = end;
  }
  return blockRefAt(doc, index);
}

export function currentBlock(editor: Editor): BlockRef | null {
  // Always normalise to the top-level ancestor: block operations (delete,
  // duplicate, move, turn-into, menus) are defined on top-level blocks,
  // while a NodeSelection can sit on a nested node (list item, image).
  // A block-range/node selection starts exactly at the block start,
  // hence the "after" boundary bias.
  return blockAt(editor, editor.state.selection.from, "after");
}

/**
 * Re-resolve a captured block against the current document. Async flows
 * (convert-to-page, move-to-note) and menus hold a BlockRef across edits
 * that can shift or replace it; acting on the stale pos would delete or
 * replace whatever block now happens to sit there. Returns the fresh
 * ref when the exact node is still present (at the captured pos, or
 * uniquely elsewhere after a shift), otherwise null so the caller can
 * abort/roll back instead of corrupting a different block. Identical
 * duplicate blocks are ambiguous and also return null.
 */
export function revalidateBlock(editor: Editor, block: BlockRef): BlockRef | null {
  const { doc } = editor.state;
  const matches: BlockRef[] = [];
  doc.forEach((node, offset, index) => {
    if (node.eq(block.node)) matches.push(blockRefAt(doc, index));
    void offset;
  });
  if (matches.length === 0) return null;
  // Identical duplicates: the captured pos alone proves nothing —
  // after a shift a different copy can sit exactly there, and acting
  // on it edits/deletes the wrong instance. The neighbour context
  // captured by blockAt identifies the instance; without context
  // (hand-built ref) an exact-pos match is the best evidence left,
  // and a shifted duplicate set is ambiguous. Context is checked
  // even for a single match: if the captured block was edited and
  // an identical copy survives elsewhere, that copy is not it.
  const hasContext = block.prev !== undefined || block.next !== undefined;
  if (hasContext) {
    const contextual = matches.filter((match) => {
      const prevOk =
        block.prev === undefined ||
        (block.prev === null ? match.prev === null : Boolean(match.prev?.eq(block.prev)));
      const nextOk =
        block.next === undefined ||
        (block.next === null ? match.next === null : Boolean(match.next?.eq(block.next)));
      return prevOk && nextOk;
    });
    if (contextual.length === 1) return contextual[0];
    // Context itself duplicated (e.g. three identical blocks in a
    // row): the captured pos breaks the tie only if it is still one
    // of the contextual matches.
    const atCaptured = contextual.find((match) => match.pos === block.pos);
    return atCaptured ?? null;
  }
  if (matches.length === 1) return matches[0];
  return matches.find((match) => match.pos === block.pos) ?? null;
}

export function selectBlock(editor: Editor, pos: number): boolean {
  const block = blockAt(editor, pos, "after");
  if (!block) return false;
  // Block-range selection (official NodeRangeSelection) so single and
  // multi block selection share one selection type.
  const selection = NodeRangeSelection.create(
    editor.state.doc,
    block.pos,
    block.pos + block.node.nodeSize,
    0,
  );
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  editor.view.focus();
  return true;
}

export function blockMarkdown(editor: Editor, block: BlockRef): string {
  const manager = editor.markdown;
  if (!manager) return block.node.textContent;
  return manager
    .serialize({ type: "doc", content: [block.node.toJSON()] })
    .replace(/\n+$/, "");
}

/** Markdown for several top-level blocks (block-range copy/cut). */
export function blocksMarkdown(editor: Editor, blocks: BlockRef[]): string {
  const manager = editor.markdown;
  if (!manager) return blocks.map((block) => block.node.textContent).join("\n\n");
  return manager
    .serialize({ type: "doc", content: blocks.map((block) => block.node.toJSON()) })
    .replace(/\n+$/, "");
}

/**
 * Re-resolve a captured (possibly nested) node, e.g. an image whose
 * replacement upload finished after edits shifted the document. Exact
 * node equality at the captured pos wins; otherwise the node must be
 * uniquely present elsewhere. Ambiguous duplicates return null so the
 * caller aborts instead of rewriting a different node that now sits
 * at the old pos.
 */
export function revalidateNode(
  editor: Editor,
  pos: number,
  node: PMNode,
): { pos: number; node: PMNode } | null {
  const { doc } = editor.state;
  if (pos >= 0 && pos <= doc.content.size) {
    const atPos = doc.nodeAt(pos);
    if (atPos && atPos.eq(node)) return { pos, node: atPos };
  }
  const matches: { pos: number; node: PMNode }[] = [];
  doc.descendants((child, childPos) => {
    if (child.eq(node)) matches.push({ pos: childPos, node: child });
    return true;
  });
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Point the caret at the block/cell/item a menu was opened for, before
 * the menu acts. Table and list menu entries derive row/col/item from
 * the selection, so opening the menu while the caret sits in another
 * cell/item would delete or edit the wrong one. An existing text
 * selection covering the clicked pos, or a block range covering the
 * block, is preserved (the menu then acts on that selection).
 */
export function ensureMenuSelection(editor: Editor, block: BlockRef, atPos?: number): void {
  const { selection, doc } = editor.state;
  if (block.node.isAtom) return;
  if (
    isNodeRangeSelection(selection) &&
    selection.ranges.some((range) => range.$from.pos === block.pos)
  ) {
    return;
  }
  const target = atPos ?? block.pos + 1;
  if (atPos === undefined) {
    // Grip menu: a caret/selection already inside this block stays.
    if (selection.from >= block.pos && selection.to <= block.pos + block.node.nodeSize) return;
  } else if (!selection.empty && target >= selection.from && target <= selection.to) {
    return;
  }
  try {
    const clamped = Math.max(0, Math.min(target, doc.content.size));
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.near(doc.resolve(clamped))),
    );
  } catch {
    // A pos that cannot hold a caret (atom boundary) leaves the
    // selection alone; the menu still targets the captured block.
  }
}

/** Top-level boundary before/after the block containing `pos` (Alt-drag drop). */
export function dropBoundary(doc: PMNode, pos: number, after: boolean): number {
  let boundary = after ? doc.content.size : 0;
  doc.forEach((node, offset) => {
    if (pos >= offset && pos < offset + node.nodeSize) {
      boundary = after ? offset + node.nodeSize : offset;
    }
  });
  return boundary;
}

/**
 * Insert a copy of dragged blocks at a top-level boundary as ONE
 * transaction, so a single undo removes the copy (Alt+drag copy).
 */
export function insertBlocksCopy(editor: Editor, content: Fragment, at: number): boolean {
  if (!content.size || !content.firstChild?.isBlock) return false;
  const boundary = Math.max(0, Math.min(at, editor.state.doc.content.size));
  const tr = editor.state.tr.insert(boundary, content);
  tr.setSelection(NodeRangeSelection.create(tr.doc, boundary, boundary + content.size, 0));
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export function replaceBlockWithMarkdown(editor: Editor, captured: BlockRef, markdown: string) {
  const manager = editor.markdown;
  if (!manager) return false;
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const parsed = manager.parse(markdown);
  const nodes = (parsed.content ?? []).map((child) =>
    editor.schema.nodeFromJSON(child),
  );
  const tr = editor.state.tr.replaceWith(
    block.pos,
    block.pos + block.node.nodeSize,
    nodes.length ? nodes : editor.schema.nodes.paragraph.create(),
  );
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export function duplicateBlock(editor: Editor, captured: BlockRef): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const at = block.pos + block.node.nodeSize;
  editor.view.dispatch(editor.state.tr.insert(at, block.node));
  selectBlock(editor, at);
  return true;
}

export function deleteBlock(editor: Editor, captured: BlockRef): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const { doc } = editor.state;
  if (doc.childCount <= 1) {
    editor.chain().focus().clearContent().run();
    return true;
  }
  // Own undo event: without closeHistory a delete within 500ms of
  // typing/Enter groups with it and Ctrl+Z appears to do nothing
  // (notably for empty blocks, whose create+delete net to zero).
  editor.view.dispatch(
    closeHistory(
      editor.state.tr.delete(block.pos, block.pos + block.node.nodeSize),
    ),
  );
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.focus();
  return true;
}

export function moveBlock(editor: Editor, captured: BlockRef, direction: -1 | 1): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const { doc } = editor.state;
  const blocks: BlockRef[] = [];
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }));
  const index = blocks.findIndex((entry) => entry.pos === block.pos);
  const target = blocks[index + direction];
  if (!target) return false;
  const tr = editor.state.tr;
  if (direction === 1) {
    tr.delete(block.pos, block.pos + block.node.nodeSize);
    tr.insert(target.pos + target.node.nodeSize - block.node.nodeSize, block.node);
    editor.view.dispatch(tr);
    selectBlock(editor, target.pos + target.node.nodeSize - block.node.nodeSize);
  } else {
    tr.delete(block.pos, block.pos + block.node.nodeSize);
    tr.insert(target.pos, block.node);
    editor.view.dispatch(tr);
    selectBlock(editor, target.pos);
  }
  return true;
}

/**
 * Move a top-level block to an arbitrary top-level boundary (touch
 * drag on the grip). A boundary inside the block itself (including
 * its own start/end) is a no-op, so dropping back where the drag
 * started never churns the document or the undo stack.
 */
export function moveBlockToBoundary(
  editor: Editor,
  captured: BlockRef,
  boundary: number,
): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const size = block.node.nodeSize;
  const target = Math.max(0, Math.min(boundary, editor.state.doc.content.size));
  if (target >= block.pos && target <= block.pos + size) return false;
  const insertAt = target > block.pos ? target - size : target;
  const tr = editor.state.tr;
  tr.delete(block.pos, block.pos + size);
  tr.insert(insertAt, block.node);
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  selectBlock(editor, insertAt);
  return true;
}


export function insertParagraphAfter(editor: Editor, captured: BlockRef, before = false): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  const at = before ? block.pos : block.pos + block.node.nodeSize;
  const paragraph = editor.schema.nodes.paragraph.create();
  const tr = editor.state.tr.insert(at, paragraph);
  tr.setSelection(TextSelection.create(tr.doc, at + 1));
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export type ListItemRef = {
  pos: number;
  node: PMNode;
  listPos: number;
  listNode: PMNode;
  index: number;
};

/** Innermost list item containing `atPos` (default: the selection), if any. */
export function currentListItem(editor: Editor, atPos?: number): ListItemRef | null {
  const { selection, doc } = editor.state;
  const pos = Math.max(0, Math.min(atPos ?? selection.from, doc.content.size));
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === "listItem" || node.type.name === "taskItem") {
      return {
        pos: $pos.before(depth),
        node,
        listPos: $pos.before(depth - 1),
        listNode: $pos.node(depth - 1),
        index: $pos.index(depth - 1),
      };
    }
  }
  return null;
}

/**
 * Re-resolve a captured list item against the current document.
 * Menus and the drag handle hold a ListItemRef across the gesture /
 * menu lifetime; acting on a stale pos would edit whichever item now
 * sits there. The exact item node must still sit at the captured pos
 * inside the exact captured parent list — anything else (edited,
 * shifted, replaced) returns null and the caller aborts. Identical
 * duplicate items are deliberately not searched for elsewhere: they
 * are indistinguishable, so guessing could move the wrong copy.
 */
export function revalidateListItem(editor: Editor, item: ListItemRef): ListItemRef | null {
  const { doc } = editor.state;
  if (item.pos < 0 || item.listPos < 0 || item.pos + item.node.nodeSize > doc.content.size) {
    return null;
  }
  const listNode = doc.nodeAt(item.listPos);
  const node = doc.nodeAt(item.pos);
  if (!listNode || !node || !listNode.eq(item.listNode) || !node.eq(item.node)) return null;
  if (listNode.child(item.index) !== node) return null;
  return { ...item, node, listNode };
}

/**
 * The list item a menu opened on `block` should act on: the item at
 * `atPos` (right-click / long-press point) first, then the caret's
 * item, then the block's first item. Nested items count: an item
 * anywhere inside the block's range is a valid target, and its
 * parent is the nested list it actually belongs to — children
 * operations never silently retarget to the top-level list.
 */
export function resolveListItem(
  editor: Editor,
  block: BlockRef,
  atPos?: number,
): ListItemRef | null {
  const insideBlock = (item: ListItemRef | null): item is ListItemRef =>
    item !== null &&
    item.pos >= block.pos &&
    item.pos + item.node.nodeSize <= block.pos + block.node.nodeSize;
  const atItem = atPos !== undefined ? currentListItem(editor, atPos) : null;
  if (insideBlock(atItem)) return atItem;
  const caretItem = currentListItem(editor);
  if (insideBlock(caretItem)) return caretItem;
  return currentListItem(editor, block.pos + 2);
}

export function addListItemAfter(editor: Editor, captured: ListItemRef): boolean {
  const item = revalidateListItem(editor, captured);
  if (!item) return false;
  const empty =
    item.node.type.name === "taskItem"
      ? editor.schema.nodes.taskItem.create({ checked: false }, [
          editor.schema.nodes.paragraph.create(),
        ])
      : editor.schema.nodes.listItem.create(null, [editor.schema.nodes.paragraph.create()]);
  const at = item.pos + item.node.nodeSize;
  const tr = editor.state.tr.insert(at, empty);
  tr.setSelection(TextSelection.create(tr.doc, at + 2));
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export function deleteListItem(editor: Editor, captured: ListItemRef): boolean {
  const item = revalidateListItem(editor, captured);
  if (!item) return false;
  if (item.listNode.childCount <= 1) {
    // Last item: remove the whole list, leave an empty paragraph.
    // For a nested list this removes only the nested list node from
    // its parent item; the parent item and its text survive.
    const tr = editor.state.tr.replaceWith(
      item.listPos,
      item.listPos + item.listNode.nodeSize,
      editor.schema.nodes.paragraph.create(),
    );
    tr.setSelection(TextSelection.create(tr.doc, item.listPos + 1));
    editor.view.dispatch(closeHistory(tr));
  } else {
    editor.view.dispatch(
      closeHistory(editor.state.tr.delete(item.pos, item.pos + item.node.nodeSize)),
    );
  }
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.focus();
  return true;
}

/**
 * Insertion boundary (0..midpoints.length) for a pointer Y over a
 * list's items, from the sibling items' vertical midpoints. Pure
 * geometry: the drag handle measures rects (read-only) and this
 * decides the boundary; the document itself is only touched by
 * moveListItemToBoundary on drop.
 */
export function listItemDropBoundary(midpoints: readonly number[], y: number): number {
  let boundary = 0;
  while (boundary < midpoints.length && y > midpoints[boundary]) boundary += 1;
  return boundary;
}

/**
 * Move a list item to an insertion boundary within its own parent
 * list (drag reorder). Data-driven: one transaction deletes the
 * item node (nested sublist included, untouched) and reinserts it
 * at the boundary; the view re-renders from the new document. The
 * item never changes parent, so a drag cannot re-nest or flatten
 * it. Dropping on either of the item's own boundaries is a no-op
 * that leaves the undo stack alone. The caret follows the item,
 * keeping its offset when it was inside the item.
 */
export function moveListItemToBoundary(
  editor: Editor,
  captured: ListItemRef,
  boundary: number,
): boolean {
  const item = revalidateListItem(editor, captured);
  if (!item) return false;
  const count = item.listNode.childCount;
  const target = Math.max(0, Math.min(Math.round(boundary), count));
  if (target === item.index || target === item.index + 1) return false;
  // Document position of the boundary inside the parent list.
  let boundaryPos = item.listPos + 1;
  for (let index = 0; index < target; index += 1) {
    boundaryPos += item.listNode.child(index).nodeSize;
  }
  const size = item.node.nodeSize;
  const insertAt = boundaryPos > item.pos ? boundaryPos - size : boundaryPos;
  const { selection } = editor.state;
  const caretOffset =
    selection.from > item.pos && selection.from < item.pos + size
      ? selection.from - item.pos
      : 2;
  const tr = editor.state.tr;
  tr.delete(item.pos, item.pos + size);
  tr.insert(insertAt, item.node);
  tr.setSelection(TextSelection.create(tr.doc, insertAt + caretOffset));
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.focus();
  return true;
}

/** Move a list item one step within its parent list (menu up/down). */
export function moveListItem(
  editor: Editor,
  captured: ListItemRef,
  direction: -1 | 1,
): boolean {
  const item = revalidateListItem(editor, captured);
  if (!item) return false;
  const boundary = direction === -1 ? item.index - 1 : item.index + 2;
  if (boundary < 0 || boundary > item.listNode.childCount) return false;
  return moveListItemToBoundary(editor, item, boundary);
}

/** Ordered-list start clamped to the Markdown-expressible range; 0 is valid. */
export function clampOrderedStart(start: number): number {
  if (!Number.isFinite(start)) return 1;
  return Math.min(9999, Math.max(0, Math.round(start)));
}

export function setOrderedStart(editor: Editor, block: BlockRef, start: number) {
  if (block.node.type.name !== "orderedList") return false;
  const clamped = clampOrderedStart(start);
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(block.pos, undefined, { ...block.node.attrs, start: clamped }),
  );
  editor.view.focus();
  return true;
}

/** First image / wiki-embed node inside a block (for its context menu). */
export function imageInBlock(
  block: BlockRef,
): { pos: number; node: PMNode; kind: "image" | "wikiEmbed" } | null {
  let found: { pos: number; node: PMNode; kind: "image" | "wikiEmbed" } | null = null;
  block.node.descendants((node, offset) => {
    if (found) return false;
    if (node.type.name === "image" || node.type.name === "wikiEmbed") {
      found = {
        pos: block.pos + 1 + offset,
        node,
        kind: node.type.name as "image" | "wikiEmbed",
      };
      return false;
    }
    return true;
  });
  return found;
}

/** Table at an exact document position (hover overlay), row/col 0. */
