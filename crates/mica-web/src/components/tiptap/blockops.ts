// Block/table operations for the Tiptap UI layer (batch 3). All operations
// are ProseMirror transactions on the document; Markdown is only produced
// by the serializer on save, so nothing here can invent file syntax.
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { closeHistory } from "@tiptap/pm/history";
import { NodeRangeSelection, isNodeRangeSelection } from "@tiptap/extension-node-range";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";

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

export type TurnIntoId =
  | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
  | "ul" | "ol" | "todo" | "quote" | "callout" | "code"
  | "math" | "divider" | "table";

type Schema = Editor["schema"];

function calloutNode(schema: Schema, content: PMNode[] | Fragment): PMNode {
  return schema.nodes.callout.create(
    { kind: "NOTE", title: "", inlineBody: false, emoji: "" },
    content,
  );
}

function wrapList(schema: Schema, id: "ul" | "ol" | "todo", paragraphs: PMNode[]): PMNode {
  if (id === "todo") {
    return schema.nodes.taskList.create(
      null,
      paragraphs.map((paragraph) =>
        schema.nodes.taskItem.create({ checked: false }, [paragraph]),
      ),
    );
  }
  const listType = id === "ul" ? schema.nodes.bulletList : schema.nodes.orderedList;
  return listType.create(
    null,
    paragraphs.map((paragraph) => schema.nodes.listItem.create(null, [paragraph])),
  );
}

/** Inline content as plain-text lines, or null when atoms would be lost. */
function inlineTextLines(node: PMNode): string[] | null {
  const lines: string[] = [""];
  let ok = true;
  node.forEach((child) => {
    if (child.isText) lines[lines.length - 1] += child.text ?? "";
    else if (child.type.name === "hardBreak") lines.push("");
    else ok = false;
  });
  return ok ? lines : null;
}

function paragraphsOf(node: PMNode): PMNode[] | null {
  const paragraphs: PMNode[] = [];
  let ok = node.childCount > 0;
  node.forEach((child) => {
    if (child.type.name === "paragraph") paragraphs.push(child);
    else ok = false;
  });
  return ok ? paragraphs : null;
}

/** Item paragraphs of a simple list (one paragraph per item, no nesting). */
function simpleListParagraphs(node: PMNode): PMNode[] | null {
  const paragraphs: PMNode[] = [];
  let ok = node.childCount > 0;
  node.forEach((item) => {
    if (item.childCount === 1 && item.firstChild?.type.name === "paragraph") {
      paragraphs.push(item.firstChild);
    } else ok = false;
  });
  return ok ? paragraphs : null;
}

function textParagraphs(schema: Schema, lines: string[]): PMNode[] {
  return lines.map((line) =>
    schema.nodes.paragraph.create(null, line ? schema.text(line) : undefined),
  );
}

function headingNode(schema: Schema, id: TurnIntoId, paragraph: PMNode): PMNode | null {
  const lines = inlineTextLines(paragraph);
  if (!lines || lines.length !== 1) return null;
  return schema.nodes.heading.create({ level: Number(id[1]) }, paragraph.content);
}

function codeNode(schema: Schema, paragraphs: PMNode[]): PMNode | null {
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const own = inlineTextLines(paragraph);
    if (!own) return null;
    lines.push(...own);
  }
  const text = lines.join("\n");
  return schema.nodes.codeBlock.create(null, text ? schema.text(text) : undefined);
}

function mathNode(schema: Schema, paragraphs: PMNode[]): PMNode | null {
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const own = inlineTextLines(paragraph);
    if (!own) return null;
    lines.push(...own);
  }
  return schema.nodes.blockMath.create({ latex: lines.join("\n") });
}

/**
 * 2-column table (at least 2 rows): each source paragraph/line lands
 * in the first column of its own row (inline content, marks and
 * atoms preserved), the second column starts empty for the user to
 * fill. A single paragraph therefore becomes a 2x2 table whose
 * header cell holds the original text.
 */
function tableNode(schema: Schema, paragraphs: PMNode[]): PMNode {
  const rows = Math.max(2, paragraphs.length);
  const rowNodes: PMNode[] = [];
  for (let row = 0; row < rows; row += 1) {
    const cellType = row === 0 ? schema.nodes.tableHeader : schema.nodes.tableCell;
    const source = paragraphs[row];
    rowNodes.push(
      schema.nodes.tableRow.create(null, [
        cellType.create(null, [source ?? schema.nodes.paragraph.create()]),
        cellType.create(null, [schema.nodes.paragraph.create()]),
      ]),
    );
  }
  return schema.nodes.table.create(null, rowNodes);
}

/** Divider conversion never discards text: only empty blocks qualify. */
function dividerNode(schema: Schema, paragraphs: PMNode[]): PMNode[] | null {
  const empty =
    paragraphs.length === 1 && paragraphs[0].content.size === 0;
  return empty ? [schema.nodes.horizontalRule.create()] : null;
}

function isHeadingId(id: TurnIntoId): boolean {
  return /^h[1-6]$/.test(id);
}

/**
 * Whole-block "Turn into" replacement, or null when the conversion
 * cannot be done without damaging structure. The previous
 * implementation placed the caret inside the block and ran chain
 * commands, which for a table/list/quote/callout only converted the
 * first inner paragraph and mangled the rest, and for atom blocks
 * (divider, block math, TOC, link card) could throw on the caret
 * placement. Here containers convert as a whole (list type swap,
 * quote<->callout swap, wrap/unwrap of paragraph children) and
 * everything else — tables, atoms, complex nested lists to text,
 * inline atoms to code — is refused so the menu can disable it.
 */
export function turnIntoNodes(schema: Schema, node: PMNode, id: TurnIntoId): PMNode[] | null {
  const name = node.type.name;
  const sameType =
    (id === "p" && name === "paragraph") ||
    (isHeadingId(id) &&
      name === "heading" &&
      node.attrs.level === Number(id[1])) ||
    (id === "ul" && name === "bulletList") ||
    (id === "ol" && name === "orderedList") ||
    (id === "todo" && name === "taskList") ||
    (id === "quote" && name === "blockquote") ||
    (id === "callout" && name === "callout") ||
    (id === "code" && name === "codeBlock") ||
    (id === "math" && name === "blockMath") ||
    (id === "divider" && name === "horizontalRule") ||
    (id === "table" && name === "table");
  if (sameType) return null;

  if (name === "paragraph" || name === "heading") {
    const paragraph = schema.nodes.paragraph.create(null, node.content);
    switch (id) {
      case "p":
        return [paragraph];
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const heading = headingNode(schema, id, paragraph);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, [paragraph])];
      case "quote":
        return [schema.nodes.blockquote.create(null, [paragraph])];
      case "callout":
        return [calloutNode(schema, [paragraph])];
      case "code": {
        const code = codeNode(schema, [paragraph]);
        return code ? [code] : null;
      }
      case "math": {
        const math = mathNode(schema, [paragraph]);
        return math ? [math] : null;
      }
      case "divider":
        return dividerNode(schema, [paragraph]);
      case "table":
        return [tableNode(schema, [paragraph])];
    }
  }

  if (name === "codeBlock") {
    const lines = node.textContent.split("\n");
    switch (id) {
      case "p":
        return textParagraphs(schema, lines);
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        if (lines.length !== 1) return null;
        const heading = headingNode(schema, id, textParagraphs(schema, lines)[0]);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, textParagraphs(schema, lines))];
      case "quote":
        return [schema.nodes.blockquote.create(null, [node])];
      case "callout":
        return [calloutNode(schema, [node])];
      case "math":
        return [schema.nodes.blockMath.create({ latex: node.textContent })];
      case "divider":
        return dividerNode(schema, textParagraphs(schema, lines));
      case "table":
        return [tableNode(schema, textParagraphs(schema, lines))];
      default:
        return null;
    }
  }

  if (name === "bulletList" || name === "orderedList" || name === "taskList") {
    switch (id) {
      case "ul":
      case "ol":
      case "todo": {
        // Swap the list type, preserving every item's full content
        // (nested lists included); only the top level changes type.
        const items: PMNode[] = [];
        node.forEach((item) => {
          items.push(
            id === "todo"
              ? schema.nodes.taskItem.create(
                  { checked: Boolean(item.attrs.checked) },
                  item.content,
                )
              : schema.nodes.listItem.create(null, item.content),
          );
        });
        const listType =
          id === "ul"
            ? schema.nodes.bulletList
            : id === "ol"
              ? schema.nodes.orderedList
              : schema.nodes.taskList;
        return [listType.create(null, items)];
      }
      case "quote":
        return [schema.nodes.blockquote.create(null, [node])];
      case "callout":
        return [calloutNode(schema, [node])];
      case "p":
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
      case "code":
      case "math":
      case "divider":
      case "table": {
        const paragraphs = simpleListParagraphs(node);
        if (!paragraphs) return null;
        if (id === "p") return paragraphs;
        if (id === "code") {
          const code = codeNode(schema, paragraphs);
          return code ? [code] : null;
        }
        if (id === "math") {
          const math = mathNode(schema, paragraphs);
          return math ? [math] : null;
        }
        if (id === "divider") return dividerNode(schema, paragraphs);
        if (id === "table") return [tableNode(schema, paragraphs)];
        if (paragraphs.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
    }
  }

  if (name === "blockquote" || name === "callout") {
    switch (id) {
      case "quote":
        return [schema.nodes.blockquote.create(null, node.content)];
      case "callout":
        return [calloutNode(schema, node.content)];
      case "p":
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
      case "ul":
      case "ol":
      case "todo":
      case "code":
      case "math":
      case "divider":
      case "table": {
        const paragraphs = paragraphsOf(node);
        if (!paragraphs) return null;
        if (id === "p") return paragraphs;
        if (id === "ul" || id === "ol" || id === "todo") return [wrapList(schema, id, paragraphs)];
        if (id === "code") {
          const code = codeNode(schema, paragraphs);
          return code ? [code] : null;
        }
        if (id === "math") {
          const math = mathNode(schema, paragraphs);
          return math ? [math] : null;
        }
        if (id === "divider") return dividerNode(schema, paragraphs);
        if (id === "table") return [tableNode(schema, paragraphs)];
        if (paragraphs.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
    }
  }

  if (name === "blockMath") {
    // The LaTeX source is plain text, so it converts like code lines.
    const lines = String(node.attrs.latex ?? "").split("\n");
    const paragraphs = textParagraphs(schema, lines);
    switch (id) {
      case "p":
        return paragraphs;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        if (lines.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, paragraphs)];
      case "quote":
        return [schema.nodes.blockquote.create(null, paragraphs)];
      case "callout":
        return [calloutNode(schema, paragraphs)];
      case "code": {
        const code = codeNode(schema, paragraphs);
        return code ? [code] : null;
      }
      case "divider":
        return dividerNode(schema, paragraphs);
      case "table":
        return [tableNode(schema, paragraphs)];
      default:
        return null;
    }
  }

  if (name === "horizontalRule") {
    // A divider carries no text; every target starts empty.
    const empty = schema.nodes.paragraph.create();
    switch (id) {
      case "p":
        return [empty];
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const heading = headingNode(schema, id, empty);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, [empty])];
      case "quote":
        return [schema.nodes.blockquote.create(null, [empty])];
      case "callout":
        return [calloutNode(schema, [empty])];
      case "code":
        return [schema.nodes.codeBlock.create()];
      case "math":
        return [schema.nodes.blockMath.create({ latex: "" })];
      case "table":
        return [tableNode(schema, [empty])];
      default:
        return null;
    }
  }

  // Tables and other atom blocks (TOC, link card, standalone
  // embed): no safe whole-block conversion.
  return null;
}

/** Whether the menu should offer this conversion for the block. */
export function canTurnInto(schema: Schema, node: PMNode, id: TurnIntoId): boolean {
  try {
    return turnIntoNodes(schema, node, id) !== null;
  } catch {
    return false;
  }
}

export function turnInto(editor: Editor, captured: BlockRef, id: TurnIntoId): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  try {
    const replacement = turnIntoNodes(editor.schema, block.node, id);
    if (!replacement) return false;
    const tr = editor.state.tr.replaceWith(
      block.pos,
      block.pos + block.node.nodeSize,
      replacement,
    );
    // Atom results (divider, block math) have no caret inside:
    // select the node itself so Enter/Delete act on it at once.
    if (replacement.length === 1 && replacement[0].isAtom) {
      tr.setSelection(NodeSelection.create(tr.doc, block.pos));
    } else {
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(block.pos + 1, tr.doc.content.size))),
      );
    }
    editor.view.dispatch(tr);
    editor.view.focus();
    return true;
  } catch {
    return false;
  }
}

export type TurnIntoBlocksResult = { converted: number; skipped: number };

/**
 * Batch "Turn into" for a block-range selection: every convertible
 * block converts in ONE transaction (one undo), blocks that cannot
 * convert safely (table, atom, non-empty divider target, ...) are
 * left untouched and counted as skipped so the caller can tell the
 * user instead of silently half-applying. The resulting span stays
 * block-selected. Returns null when nothing could convert or the
 * captured blocks no longer match the document.
 */
export function turnIntoBlocks(
  editor: Editor,
  captured: BlockRef[],
  id: TurnIntoId,
): TurnIntoBlocksResult | null {
  if (!captured.length) return null;
  // Captured blocks must still be the contiguous top-level span they
  // were captured as; otherwise positions cannot be trusted.
  const sorted = [...captured].sort((a, b) => a.pos - b.pos);
  const { doc } = editor.state;
  let expected = sorted[0].pos;
  for (const block of sorted) {
    if (block.pos !== expected) return null;
    const atPos = doc.nodeAt(block.pos);
    if (!atPos || !atPos.eq(block.node)) return null;
    expected += block.node.nodeSize;
  }
  const replacements = sorted.map((block) => {
    try {
      return turnIntoNodes(editor.schema, block.node, id);
    } catch {
      return null;
    }
  });
  const converted = replacements.filter(Boolean).length;
  if (!converted) return null;
  try {
    const tr = editor.state.tr;
    // Replace back to front so earlier positions stay valid.
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const replacement = replacements[i];
      if (!replacement) continue;
      tr.replaceWith(sorted[i].pos, sorted[i].pos + sorted[i].node.nodeSize, replacement);
    }
    const from = sorted[0].pos;
    const to = tr.mapping.map(expected);
    tr.setSelection(NodeRangeSelection.create(tr.doc, from, to, 0));
    editor.view.dispatch(closeHistory(tr));
    editor.view.dispatch(closeHistory(editor.state.tr));
    editor.view.focus();
    return { converted, skipped: sorted.length - converted };
  } catch {
    return null;
  }
}

/** Whether a batch turn would convert at least one of the blocks. */
export function canTurnIntoBlocks(
  schema: Schema,
  blocks: BlockRef[],
  id: TurnIntoId,
): boolean {
  return blocks.some((block) => canTurnInto(schema, block.node, id));
}

// ------------------------------------------------------------------- table
export type TableRef = { pos: number; node: PMNode; row: number; col: number };

export function tableAt(editor: Editor, atPos?: number): TableRef | null {
  const { selection, doc } = editor.state;
  // A cell rectangle's `from` sits before a cell (row known, column
  // lost); resolve from the anchor cell so row/col are the anchor's.
  const fallback =
    atPos === undefined && selection instanceof CellSelection
      ? selection.$anchorCell.pos + 2
      : selection.from;
  const pos = Math.max(0, Math.min(atPos ?? fallback, doc.content.size));
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === "table") {
      const pos = $pos.before(depth);
      // Row/col from the cell ancestors.
      let row = 0;
      let col = 0;
      for (let d = $pos.depth; d > depth; d -= 1) {
        const name = $pos.node(d).type.name;
        if (name === "tableRow") row = $pos.index(depth);
        if (name === "tableCell" || name === "tableHeader") col = $pos.index(d - 1);
      }
      return { pos, node, row, col };
    }
  }
  return null;
}

function replaceTable(editor: Editor, table: TableRef, rows: PMNode[][]) {
  const { schema } = editor;
  const rowNodes = rows.map((cells, rowIndex) =>
    schema.nodes.tableRow.create(
      null,
      cells.map((cell) => {
        const wantHeader = rowIndex === 0;
        const isHeader = cell.type.name === "tableHeader";
        if (wantHeader === isHeader) return cell;
        const type = wantHeader ? schema.nodes.tableHeader : schema.nodes.tableCell;
        return type.create(cell.attrs, cell.content);
      }),
    ),
  );
  const next = schema.nodes.table.create(table.node.attrs, rowNodes);
  editor.view.dispatch(
    editor.state.tr.replaceWith(table.pos, table.pos + table.node.nodeSize, next),
  );
  editor.view.focus();
}

function tableGrid(table: PMNode): PMNode[][] {
  const rows: PMNode[][] = [];
  table.forEach((row) => {
    const cells: PMNode[] = [];
    row.forEach((cell) => cells.push(cell));
    rows.push(cells);
  });
  return rows;
}

export function moveTableRow(editor: Editor, table: TableRef, from: number, to: number) {
  const rows = tableGrid(table.node);
  if (from === to || !rows[from] || to < 0 || to >= rows.length) return;
  const [row] = rows.splice(from, 1);
  rows.splice(to, 0, row);
  replaceTable(editor, table, rows);
}

export function moveTableColumn(editor: Editor, table: TableRef, from: number, to: number) {
  const rows = tableGrid(table.node);
  if (from === to) return;
  for (const row of rows) {
    if (!row[from] || to < 0 || to >= row.length) return;
    const [cell] = row.splice(from, 1);
    row.splice(to, 0, cell);
  }
  replaceTable(editor, table, rows);
}

export function duplicateTableRow(editor: Editor, table: TableRef, row: number) {
  const rows = tableGrid(table.node);
  if (!rows[row]) return;
  rows.splice(row + 1, 0, rows[row].map((cell) => cell.copy(cell.content)));
  replaceTable(editor, table, rows);
}

export function duplicateTableColumn(editor: Editor, table: TableRef, col: number) {
  const rows = tableGrid(table.node);
  for (const row of rows) {
    if (row[col]) row.splice(col + 1, 0, row[col].copy(row[col].content));
  }
  replaceTable(editor, table, rows);
}

export function clearTableRow(editor: Editor, table: TableRef, row: number) {
  const rows = tableGrid(table.node);
  if (!rows[row]) return;
  rows[row] = rows[row].map((cell) =>
    cell.type.create(cell.attrs, editor.schema.nodes.paragraph.create()),
  );
  replaceTable(editor, table, rows);
}

export function clearTableColumn(editor: Editor, table: TableRef, col: number) {
  const rows = tableGrid(table.node);
  for (const row of rows) {
    if (row[col]) {
      row[col] = row[col].type.create(
        row[col].attrs,
        editor.schema.nodes.paragraph.create(),
      );
    }
  }
  replaceTable(editor, table, rows);
}

export function alignTableColumn(
  editor: Editor,
  table: TableRef,
  col: number,
  align: "left" | "center" | "right" | null,
) {
  const rows = tableGrid(table.node);
  for (const row of rows) {
    if (row[col]) row[col] = row[col].type.create({ ...row[col].attrs, align }, row[col].content);
  }
  replaceTable(editor, table, rows);
}

/** Insert an empty paragraph after the block and put the cursor in it. */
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

export function addListItemAfter(editor: Editor, item: ListItemRef) {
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
}

export function deleteListItem(editor: Editor, item: ListItemRef) {
  if (item.listNode.childCount <= 1) {
    // Last item: remove the whole list, leave an empty paragraph.
    const tr = editor.state.tr.replaceWith(
      item.listPos,
      item.listPos + item.listNode.nodeSize,
      editor.schema.nodes.paragraph.create(),
    );
    tr.setSelection(TextSelection.create(tr.doc, item.listPos + 1));
    editor.view.dispatch(tr);
  } else {
    editor.view.dispatch(editor.state.tr.delete(item.pos, item.pos + item.node.nodeSize));
  }
  editor.view.focus();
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

/**
 * Open the slash menu from a "+" button wherever the cursor is. The
 * slash suggestion only triggers at line start (typing "/" mid-text
 * must stay literal), so from a non-empty block this first opens a
 * fresh paragraph below and types "/" there.
 */
export function insertSlashBlock(editor: Editor): void {
  const block = currentBlock(editor);
  const emptyParagraph =
    block?.node.type.name === "paragraph" && block.node.content.size === 0;
  if (block && !emptyParagraph) {
    insertParagraphAfter(editor, block);
  }
  editor.chain().focus().insertContent("/").run();
}

/** Table at an exact document position (hover overlay), row/col 0. */
export function tableAtPos(editor: Editor, pos: number): TableRef | null {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "table") return null;
  return { pos, node, row: 0, col: 0 };
}

/**
 * Resize a table to rows x cols in one transaction (corner drag):
 * growing appends empty cells/rows, shrinking truncates. Minimum
 * 1x1 so the header row always survives. Re-validates that the exact
 * table node is still at the captured position.
 */
export function resizeTable(
  editor: Editor,
  table: TableRef,
  rows: number,
  cols: number,
): boolean {
  const current = editor.state.doc.nodeAt(table.pos);
  if (!current || !current.eq(table.node)) return false;
  const targetRows = Math.max(1, rows);
  const targetCols = Math.max(1, cols);
  const grid = tableGrid(current);
  const emptyCell = (header: boolean) =>
    (header ? editor.schema.nodes.tableHeader : editor.schema.nodes.tableCell).create(
      null,
      editor.schema.nodes.paragraph.create(),
    );
  const next: PMNode[][] = [];
  for (let r = 0; r < targetRows; r += 1) {
    const row: PMNode[] = [];
    for (let c = 0; c < targetCols; c += 1) {
      row.push(grid[r]?.[c] ?? emptyCell(r === 0));
    }
    next.push(row);
  }
  replaceTable(editor, { ...table, node: current }, next);
  return true;
}
