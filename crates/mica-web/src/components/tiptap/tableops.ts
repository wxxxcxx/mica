// Table operations for the Tiptap UI layer: row/column move, duplicate,
// clear, align, resize. Split out of blockops.ts; re-exported from there.
import type { Editor } from "@tiptap/core";
import { CellSelection } from "@tiptap/pm/tables";
import type { Node as PMNode } from "@tiptap/pm/model";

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
