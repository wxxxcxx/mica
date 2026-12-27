// Block/table operations for the Tiptap UI layer (batch 3). All operations
// are ProseMirror transactions on the document; Markdown is only produced
// by the serializer on save, so nothing here can invent file syntax.
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { NodeRangeSelection } from "@tiptap/extension-node-range";
import type { Node as PMNode } from "@tiptap/pm/model";

export type BlockRef = { pos: number; node: PMNode };

/** Top-level block containing `pos` (or the block starting at `pos`). */
export function blockAt(editor: Editor, pos: number): BlockRef | null {
  const { doc } = editor.state;
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  let found: BlockRef | null = null;
  doc.forEach((node, offset) => {
    if (clamped >= offset && clamped <= offset + node.nodeSize) {
      found = { pos: offset, node };
    }
  });
  return found;
}

export function currentBlock(editor: Editor): BlockRef | null {
  // Always normalise to the top-level ancestor: block operations (delete,
  // duplicate, move, turn-into, menus) are defined on top-level blocks,
  // while a NodeSelection can sit on a nested node (list item, image).
  return blockAt(editor, editor.state.selection.from);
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
  if (block.pos >= 0 && block.pos <= doc.content.size) {
    const atPos = doc.nodeAt(block.pos);
    if (atPos && atPos.eq(block.node)) return { pos: block.pos, node: atPos };
  }
  const matches: BlockRef[] = [];
  doc.forEach((node, offset) => {
    if (node.eq(block.node)) matches.push({ pos: offset, node });
  });
  return matches.length === 1 ? matches[0] : null;
}

export function selectBlock(editor: Editor, pos: number): boolean {
  const block = blockAt(editor, pos);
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

export type TurnIntoId =
  | "p" | "h1" | "h2" | "h3" | "ul" | "ol" | "todo" | "quote" | "callout" | "code";

export function turnInto(editor: Editor, captured: BlockRef, id: TurnIntoId): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  // Select inside the block first so chain commands apply to it.
  const inside = Math.min(block.pos + 1, block.pos + block.node.nodeSize - 1);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, inside)),
  );
  const chain = editor.chain().focus();
  switch (id) {
    case "p":
      chain.setParagraph().run();
      break;
    case "h1":
    case "h2":
    case "h3":
      chain.setHeading({ level: Number(id[1]) as 1 | 2 | 3 }).run();
      break;
    case "ul":
      chain.toggleBulletList().run();
      break;
    case "ol":
      chain.toggleOrderedList().run();
      break;
    case "todo":
      chain.toggleTaskList().run();
      break;
    case "quote":
      chain.toggleBlockquote().run();
      break;
    case "code":
      chain.setCodeBlock().run();
      break;
    case "callout": {
      const current = blockAt(editor, block.pos);
      if (!current || current.node.type.name === "callout") break;
      const callout = editor.schema.nodes.callout.create(
        { kind: "note", title: "", inlineBody: false },
        current.node.type.name === "paragraph"
          ? [current.node]
          : [editor.schema.nodes.paragraph.create(null, current.node.content)],
      );
      editor.view.dispatch(
        editor.state.tr.replaceWith(
          current.pos,
          current.pos + current.node.nodeSize,
          callout,
        ),
      );
      editor.view.focus();
      break;
    }
  }
  return true;
}

// ------------------------------------------------------------------- table
export type TableRef = { pos: number; node: PMNode; row: number; col: number };

export function tableAt(editor: Editor): TableRef | null {
  const { selection, doc } = editor.state;
  const $pos = doc.resolve(selection.from);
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

/** Innermost list item containing the selection, if any. */
export function currentListItem(editor: Editor): ListItemRef | null {
  const { selection, doc } = editor.state;
  const $pos = doc.resolve(selection.from);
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

export function setOrderedStart(editor: Editor, block: BlockRef, start: number) {
  if (block.node.type.name !== "orderedList") return false;
  const clamped = Math.min(9999, Math.max(0, Math.round(start) || 1));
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
