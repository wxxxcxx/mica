// Table model: pure table document operations and cell-selection/TSV
// logic (no React/DOM). Selected-cell clipboard is stock CellSelection;
// this layer only adds TSV copy/cut/paste and grid transforms.
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";

// Rectangular table-cell selection clipboard support (AFFiNE gap
// B24/B26). Drag-selecting across cells is stock behaviour: the table
// extension's `tableEditing` plugin (prosemirror-tables) already turns
// a cross-cell drag into a CellSelection and marks the cells with
// `.selectedCell` (highlighted in tiptap.css). What stock does not do
// is speak TSV: its copy payload is an HTML table slice / flattened
// text, cut leaves the grid shape to deleteSelection, and pasting TSV
// into a cell used to flatten to inline text. This module adds that
// layer only — no parallel selection state.
//
// Paste policy (explicit, spreadsheet-style):
// - Anchor is the top-left of the cell selection, or the caret cell.
// - A selection larger than the TSV in a dimension tiles (repeats) the
//   TSV to fill it; a partial final repeat is clipped at the
//   selection edge.
// - TSV larger than the selection writes at its full size, expanding
//   the table with new rows/columns when it runs past the edge
//   instead of silently dropping cells.
// - Pasted cells are plain text (hard breaks for inner newlines);
//   target cell type/attrs (header, align, session colwidth) survive.

export type CellRect = {
  /** Inclusive top/left, exclusive bottom/right (TableMap rect). */
  top: number;
  left: number;
  bottom: number;
  right: number;
};

export type CellSelectionInfo = {
  tablePos: number;
  table: PMNode;
  rect: CellRect;
};

/** The selected rectangle, or null when the selection is not cells. */
export function cellSelectionInfo(state: EditorState): CellSelectionInfo | null {
  const { selection } = state;
  if (!(selection instanceof CellSelection)) return null;
  const $anchor = selection.$anchorCell;
  let tablePos = -1;
  let table: PMNode | null = null;
  for (let depth = $anchor.depth; depth > 0; depth -= 1) {
    if ($anchor.node(depth).type.name === "table") {
      tablePos = $anchor.before(depth);
      table = $anchor.node(depth);
      break;
    }
  }
  if (!table || tablePos < 0) return null;
  // TableMap offsets are relative to the table's content start.
  const rect = TableMap.get(table).rectBetween(
    $anchor.pos - (tablePos + 1),
    selection.$headCell.pos - (tablePos + 1),
  );
  return { tablePos, table, rect };
}

/** Plain text of one cell: hard breaks and block joins become \n. */
export function cellText(cell: PMNode): string {
  const lines: string[] = [];
  cell.forEach((block) => {
    let line = "";
    block.descendants((node) => {
      if (node.isText) line += node.text ?? "";
      else if (node.type.name === "hardBreak") line += "\n";
      else if (node.type.name === "wikiLink" || node.type.name === "wikiEmbed") {
        line += String(node.attrs.target ?? "");
        return false;
      } else if (node.type.name === "inlineMath") {
        line += String(node.attrs.latex ?? "");
        return false;
      }
      return true;
    });
    lines.push(line);
  });
  return lines.join("\n");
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

function hasSpans(grid: PMNode[][]): boolean {
  return grid.some((row) =>
    row.some((cell) => (cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1),
  );
}

/** Spreadsheet TSV: quote fields holding a tab, newline, or quote. */
export function serializeTsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((field) =>
          /[\t\n"]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field,
        )
        .join("\t"),
    )
    .join("\n");
}

/** TSV payload of the current cell selection, or null if none. */
export function cellSelectionTsv(editor: Editor): string | null {
  const info = cellSelectionInfo(editor.state);
  if (!info) return null;
  const grid = tableGrid(info.table);
  if (hasSpans(grid)) {
    // Spanned cells (HTML paste only; Markdown tables never span):
    // emit each selected cell once via the selection's own ranges.
    const cells: string[] = [];
    (editor.state.selection as CellSelection).forEachCell((cell) => {
      cells.push(cellText(cell));
    });
    return cells.join("\t");
  }
  const rows: string[][] = [];
  for (let r = info.rect.top; r < info.rect.bottom; r += 1) {
    const row: string[] = [];
    for (let c = info.rect.left; c < info.rect.right; c += 1) {
      row.push(grid[r]?.[c] ? cellText(grid[r][c]) : "");
    }
    rows.push(row);
  }
  return serializeTsv(rows);
}

/**
 * Empty every selected cell in one transaction, keeping the grid,
 * cell types/attrs, and the CellSelection itself (cut semantics:
 * the rectangle stays selected, now blank).
 */
export function clearCellSelection(editor: Editor): boolean {
  const { selection } = editor.state;
  if (!(selection instanceof CellSelection)) return false;
  const positions: { pos: number; cell: PMNode }[] = [];
  selection.forEachCell((cell, pos) => positions.push({ pos, cell }));
  if (!positions.length) return false;
  const { schema } = editor;
  const tr = editor.state.tr;
  // Descending so earlier positions stay valid while replacing.
  for (const { pos, cell } of positions.sort((a, b) => b.pos - a.pos)) {
    const empty = cell.type.create(cell.attrs, schema.nodes.paragraph.create());
    tr.replaceWith(pos, pos + cell.nodeSize, empty);
  }
  // Re-assert the same rectangle over the cleared cells.
  const info = cellSelectionInfo(editor.state);
  if (info) {
    const anchor = cellPosInTable(tr.doc.nodeAt(info.tablePos), info.tablePos, info.rect.top, info.rect.left);
    const head = cellPosInTable(
      tr.doc.nodeAt(info.tablePos),
      info.tablePos,
      info.rect.bottom - 1,
      info.rect.right - 1,
    );
    if (anchor !== null && head !== null) {
      tr.setSelection(CellSelection.create(tr.doc, anchor, head));
    }
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

function cellPosInTable(
  table: PMNode | null,
  tablePos: number,
  rowIndex: number,
  colIndex: number,
): number | null {
  if (!table) return null;
  let found: number | null = null;
  table.forEach((row, rowOffset, r) => {
    if (r !== rowIndex) return;
    row.forEach((_cell, cellOffset, c) => {
      if (c === colIndex) found = tablePos + 1 + rowOffset + 1 + cellOffset;
    });
  });
  return found;
}

/** Anchor cell for a TSV paste: selection top-left or the caret cell. */
function pasteAnchor(
  state: EditorState,
): { tablePos: number; table: PMNode; row: number; col: number; selRows: number; selCols: number } | null {
  const info = cellSelectionInfo(state);
  if (info) {
    return {
      tablePos: info.tablePos,
      table: info.table,
      row: info.rect.top,
      col: info.rect.left,
      selRows: info.rect.bottom - info.rect.top,
      selCols: info.rect.right - info.rect.left,
    };
  }
  const $pos = state.selection.$from;
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name !== "table") continue;
    let row = 0;
    let col = 0;
    let inCell = false;
    for (let d = $pos.depth; d > depth; d -= 1) {
      const name = $pos.node(d).type.name;
      if (name === "tableRow") row = $pos.index(depth);
      if (name === "tableCell" || name === "tableHeader") {
        col = $pos.index(d - 1);
        inCell = true;
      }
    }
    if (!inCell) return null;
    return {
      tablePos: $pos.before(depth),
      table: $pos.node(depth),
      row,
      col,
      selRows: 1,
      selCols: 1,
    };
  }
  return null;
}

function textCellContent(editor: Editor, value: string): PMNode {
  const { schema } = editor;
  const inline: PMNode[] = [];
  value.split("\n").forEach((line, index) => {
    if (index > 0) inline.push(schema.nodes.hardBreak.create());
    if (line) inline.push(schema.text(line));
  });
  return schema.nodes.paragraph.create(null, inline);
}

/**
 * Distribute TSV rows over the table from the anchor cell, tiling to
 * fill a larger selection and expanding the table when the TSV (or
 * the tiled selection) runs past its edge. Returns false when the
 * caret/selection is not in a table, or the table has spanned cells
 * (grid rebuild would corrupt them; caller falls back).
 */
export function pasteTsvIntoTable(editor: Editor, rows: string[][]): boolean {
  if (!rows.length || !rows[0].length) return false;
  const anchor = pasteAnchor(editor.state);
  if (!anchor) return false;
  const grid = tableGrid(anchor.table);
  if (hasSpans(grid)) return false;
  const writeRows = Math.max(anchor.selRows, rows.length);
  const writeCols = Math.max(anchor.selCols, rows[0].length);
  const totalRows = Math.max(grid.length, anchor.row + writeRows);
  const totalCols = Math.max(grid[0]?.length ?? 0, anchor.col + writeCols);
  const { schema } = editor;
  const nextRows: PMNode[] = [];
  for (let r = 0; r < totalRows; r += 1) {
    const cells: PMNode[] = [];
    for (let c = 0; c < totalCols; c += 1) {
      const existing = grid[r]?.[c];
      const type =
        existing?.type ?? (r === 0 ? schema.nodes.tableHeader : schema.nodes.tableCell);
      const attrs = existing?.attrs ?? null;
      const inWrite =
        r >= anchor.row && r < anchor.row + writeRows && c >= anchor.col && c < anchor.col + writeCols;
      if (inWrite) {
        const value = rows[(r - anchor.row) % rows.length][(c - anchor.col) % rows[0].length];
        cells.push(type.create(attrs, textCellContent(editor, value)));
      } else if (existing) {
        cells.push(existing);
      } else {
        cells.push(type.create(attrs, schema.nodes.paragraph.create()));
      }
    }
    // Row 0 is the Markdown header row: keep its cells header-typed
    // even when expansion created them.
    nextRows.push(schema.nodes.tableRow.create(null, cells));
  }
  const nextTable = schema.nodes.table.create(anchor.table.attrs, nextRows);
  const tr = editor.state.tr.replaceWith(
    anchor.tablePos,
    anchor.tablePos + anchor.table.nodeSize,
    nextTable,
  );
  const start = cellPosInTable(nextTable, anchor.tablePos, anchor.row, anchor.col);
  const end = cellPosInTable(
    nextTable,
    anchor.tablePos,
    anchor.row + writeRows - 1,
    anchor.col + writeCols - 1,
  );
  if (start !== null && end !== null) {
    tr.setSelection(CellSelection.create(tr.doc, start, end));
  }
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/**
 * Mod-a inside a cell rectangle first expands to the whole table
 * (spreadsheet behaviour); returns false when already whole-table so
 * the block-selection layer can take the next Mod-a.
 */
export function selectAllTableCells(editor: Editor): boolean {
  const info = cellSelectionInfo(editor.state);
  if (!info) return false;
  const grid = tableGrid(info.table);
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (
    info.rect.top === 0 &&
    info.rect.left === 0 &&
    info.rect.bottom === rows &&
    info.rect.right === cols
  ) {
    return false;
  }
  const anchor = cellPosInTable(info.table, info.tablePos, 0, 0);
  const head = cellPosInTable(info.table, info.tablePos, rows - 1, cols - 1);
  if (anchor === null || head === null) return false;
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(editor.state.doc, anchor, head)),
  );
  return true;
}

/**
 * Copy/cut for a cell selection: TSV on text/plain (what spreadsheets
 * and Mica's own paste read back). Cut clears the cells after the
 * payload is on the clipboard event, so a blocked clipboard cannot
 * lose content. Other selections fall through to the block-range
 * plugin / ProseMirror defaults.
 */

// Table operations for the Tiptap UI layer: row/column move, duplicate,
// clear, align, resize. Split out of blockops.ts; re-exported from there.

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
