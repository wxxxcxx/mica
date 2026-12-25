/**
 * GFM table model: parse / transform / serialize.
 *
 * The Markdown source is the only truth. Every visual table operation is
 * "parse the whole table -> transform the model -> rewrite the block source
 * in one canonical shape" (design doc §8). Only the edited table is
 * normalized; cell contents are kept verbatim (raw inline Markdown, with
 * `\|` escapes preserved) unless that cell itself was edited.
 *
 * `rows[0]` is always the header row: GFM tables cannot omit it, so
 * inserting a row above the header promotes the new row to header and
 * deleting the header promotes the first body row.
 */

export type TableAlign = "left" | "center" | "right";

export type TableModel = {
  /** rows[0] is the header row. Every row has the same length. */
  rows: string[][];
  aligns: TableAlign[];
};

export function tableColumnCount(model: TableModel): number {
  return model.aligns.length;
}

/**
 * Split one table row line into raw cell sources.
 * A pipe preceded by an odd number of backslashes is escaped (`\|`) and
 * does not delimit; the escape is kept in the returned cell source.
 */
export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) {
    // Drop the closing pipe only when it is not escaped.
    let backslashes = 0;
    for (let i = text.length - 2; i >= 0 && text[i] === "\\"; i -= 1) backslashes += 1;
    if (backslashes % 2 === 0) text = text.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  let backslashes = 0;
  for (const ch of text) {
    if (ch === "|" && backslashes % 2 === 0) {
      cells.push(current.trim());
      current = "";
      backslashes = 0;
      continue;
    }
    current += ch;
    backslashes = ch === "\\" ? backslashes + 1 : 0;
  }
  cells.push(current.trim());
  return cells;
}

function parseAlign(cell: string): TableAlign | null {
  const value = cell.trim();
  if (!/^:?-+:?$/.test(value)) return null;
  if (value.startsWith(":") && value.endsWith(":")) return "center";
  if (value.endsWith(":")) return "right";
  return "left";
}

/** Parse a GFM table block source. Returns null when it is not a table. */
export function parseTable(source: string): TableModel | null {
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2 || !lines[0].includes("|")) return null;
  const separator = splitTableRow(lines[1]);
  const aligns: TableAlign[] = [];
  for (const cell of separator) {
    const align = parseAlign(cell);
    if (!align) return null;
    aligns.push(align);
  }
  const header = splitTableRow(lines[0]);
  const body = lines.slice(2).map(splitTableRow);
  // Preserve every cell the author wrote, even if a body row is wider
  // than the header (GFM renderers would truncate it; editing must not
  // silently drop content).
  const width = Math.max(header.length, aligns.length, ...body.map((row) => row.length), 1);
  const pad = (row: string[]) =>
    Array.from({ length: width }, (_, index) => row[index] ?? "");
  return {
    rows: [pad(header), ...body.map(pad)],
    aligns: Array.from({ length: width }, (_, index) => aligns[index] ?? "left"),
  };
}

/**
 * Escape a raw cell source for serialization: newlines become `<br>`
 * (the approved in-cell line break), unescaped pipes become `\|`.
 */
export function escapeTableCell(raw: string): string {
  const singleLine = raw.replace(/\r\n/g, "\n").replace(/\n/g, "<br>").trim();
  let out = "";
  let backslashes = 0;
  for (const ch of singleLine) {
    if (ch === "|" && backslashes % 2 === 0) out += "\\|";
    else out += ch;
    backslashes = ch === "\\" ? backslashes + 1 : 0;
  }
  return out;
}

function alignSeparator(align: TableAlign): string {
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  return "---";
}

function serializeRow(cells: string[]): string {
  return `| ${cells.map(escapeTableCell).join(" | ")} |`;
}

/** Serialize the model back to a GFM table block source. */
export function serializeTable(model: TableModel): string {
  const [header, ...body] = model.rows;
  const lines = [
    serializeRow(header ?? []),
    `| ${model.aligns.map(alignSeparator).join(" | ")} |`,
    ...body.map(serializeRow),
  ];
  return lines.join("\n");
}

function clone(model: TableModel): TableModel {
  return {
    rows: model.rows.map((row) => [...row]),
    aligns: [...model.aligns],
  };
}

function emptyRow(model: TableModel): string[] {
  return Array.from({ length: tableColumnCount(model) }, () => "");
}

export function setTableCell(
  model: TableModel,
  row: number,
  col: number,
  value: string,
): TableModel {
  if (!model.rows[row] || col < 0 || col >= tableColumnCount(model)) return model;
  const next = clone(model);
  next.rows[row][col] = value;
  return next;
}

/** Insert an empty row at `index` (0 = above the header, becomes header). */
export function insertTableRow(model: TableModel, index: number): TableModel {
  const next = clone(model);
  const at = Math.max(0, Math.min(index, next.rows.length));
  next.rows.splice(at, 0, emptyRow(model));
  return next;
}

export function appendTableRow(model: TableModel): TableModel {
  return insertTableRow(model, model.rows.length);
}

/** Delete a row. The sole remaining (header) row cannot be deleted. */
export function deleteTableRow(model: TableModel, index: number): TableModel {
  if (model.rows.length <= 1 || !model.rows[index]) return model;
  const next = clone(model);
  next.rows.splice(index, 1);
  return next;
}

/** Duplicate a row directly below itself (a copied header becomes body). */
export function duplicateTableRow(model: TableModel, index: number): TableModel {
  if (!model.rows[index]) return model;
  const next = clone(model);
  next.rows.splice(index + 1, 0, [...model.rows[index]]);
  return next;
}

export function clearTableRow(model: TableModel, index: number): TableModel {
  if (!model.rows[index]) return model;
  const next = clone(model);
  next.rows[index] = emptyRow(model);
  return next;
}

/** Move a row to a final index (drag reorder). */
export function moveTableRow(model: TableModel, from: number, to: number): TableModel {
  if (!model.rows[from] || to < 0 || to >= model.rows.length || from === to) return model;
  const next = clone(model);
  const [row] = next.rows.splice(from, 1);
  next.rows.splice(to, 0, row);
  return next;
}

/** Insert an empty column at `index` (0 = before the first column). */
export function insertTableColumn(model: TableModel, index: number): TableModel {
  const next = clone(model);
  const at = Math.max(0, Math.min(index, tableColumnCount(model)));
  for (const row of next.rows) row.splice(at, 0, "");
  next.aligns.splice(at, 0, "left");
  return next;
}

export function appendTableColumn(model: TableModel): TableModel {
  return insertTableColumn(model, tableColumnCount(model));
}

/** Delete a column. The sole remaining column cannot be deleted. */
export function deleteTableColumn(model: TableModel, index: number): TableModel {
  if (tableColumnCount(model) <= 1 || index < 0 || index >= tableColumnCount(model)) {
    return model;
  }
  const next = clone(model);
  for (const row of next.rows) row.splice(index, 1);
  next.aligns.splice(index, 1);
  return next;
}

/** Duplicate a column directly to its right, including its alignment. */
export function duplicateTableColumn(model: TableModel, index: number): TableModel {
  if (index < 0 || index >= tableColumnCount(model)) return model;
  const next = clone(model);
  for (const row of next.rows) row.splice(index + 1, 0, row[index]);
  next.aligns.splice(index + 1, 0, model.aligns[index]);
  return next;
}

export function clearTableColumn(model: TableModel, index: number): TableModel {
  if (index < 0 || index >= tableColumnCount(model)) return model;
  const next = clone(model);
  for (const row of next.rows) row[index] = "";
  return next;
}

/** Move a column to a final index (drag reorder), alignment follows. */
export function moveTableColumn(model: TableModel, from: number, to: number): TableModel {
  const width = tableColumnCount(model);
  if (from < 0 || from >= width || to < 0 || to >= width || from === to) return model;
  const next = clone(model);
  for (const row of next.rows) {
    const [cell] = row.splice(from, 1);
    row.splice(to, 0, cell);
  }
  const [align] = next.aligns.splice(from, 1);
  next.aligns.splice(to, 0, align);
  return next;
}

export function setTableColumnAlign(
  model: TableModel,
  index: number,
  align: TableAlign,
): TableModel {
  if (index < 0 || index >= tableColumnCount(model)) return model;
  const next = clone(model);
  next.aligns[index] = align;
  return next;
}
