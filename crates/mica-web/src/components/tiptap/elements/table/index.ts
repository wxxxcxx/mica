// Table element: row/column operations (insert / duplicate /
// clear / move / align / delete) as menu actions. One action list,
// three presentations via ctx.axis: the whole-table block menu
// ("both", move included as the non-drag path) and the row/column
// handles in ./ui.tsx (move omitted — dragging the handle
// reorders).
import type { Editor } from "@tiptap/core";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpToLine,
  Columns3,
  CopyPlus,
  Eraser,
  Rows3,
  Table2,
  Trash2,
} from "lucide-react";
import type { BlockRef } from "../../blockops";
import {
  alignTableColumn,
  clearTableColumn,
  clearTableRow,
  duplicateTableColumn,
  duplicateTableRow,
  moveTableColumn,
  moveTableRow,
  tableAt,
  type TableRef,
} from "./model";
import type {
  ElementAction,
  ElementContext,
  ElementDefinition,
} from "../../element-framework/definition";
import {
  catalogueSlash,
  kindAction,
  slashChain,
  type KindActionInput,
} from "../../element-framework/helpers";

export const TABLE_CHILD_ACTION_IDS = [
  "table.insert-row-above",
  "table.insert-row-below",
  "table.insert-column-left",
  "table.insert-column-right",
  "table.duplicate-row",
  "table.duplicate-column",
  "table.clear-row",
  "table.clear-column",
  "table.move-row-up",
  "table.move-row-down",
  "table.move-column-left",
  "table.move-column-right",
  "table.align-column",
  "table.delete-row",
  "table.delete-column",
] as const;

/** The table + row/col a menu opened on `block` should act on. */
function resolveTableRef(
  editor: Editor,
  block: BlockRef,
  atPos?: number,
): TableRef {
  const atTable = atPos !== undefined ? tableAt(editor, atPos) : null;
  const current = atTable && atTable.pos === block.pos ? atTable : tableAt(editor);
  const row = current && current.pos === block.pos ? current.row : 0;
  const col = current && current.pos === block.pos ? current.col : 0;
  return { pos: block.pos, node: block.node, row, col };
}

/** Park the caret in a cell so stock table commands apply to it. */
function selectTableCell(editor: Editor, table: TableRef, row: number, col: number) {
  let pos = table.pos + 1;
  table.node.forEach((rowNode, rowOffset, rowIndex) => {
    if (rowIndex !== row) return;
    rowNode.forEach((_cell, cellOffset, colIndex) => {
      if (colIndex === col) pos = table.pos + 1 + rowOffset + 1 + cellOffset + 2;
    });
  });
  editor.chain().focus().setTextSelection(pos).run();
}

function tableActions(ctx: ElementContext): ElementAction[] {
  const { editor, block } = ctx;
  if (!block) return [];
  const axis = ctx.axis ?? "both";
  const table = resolveTableRef(editor, block, ctx.atPos);
  const rows = table.node.childCount;
  const cols = table.node.firstChild?.childCount ?? 0;
  const row = axis === "row" && ctx.index !== undefined ? ctx.index : table.row;
  const col = axis === "column" && ctx.index !== undefined ? ctx.index : table.col;
  const ref: TableRef = { ...table, row, col };
  const inCell = (r: number, c: number) => selectTableCell(editor, ref, r, c);

  const rowActions: KindActionInput[] = [
    ...(axis === "row"
      ? [
          {
            id: "table.insert-row-above",
            label: { zh: "在上方插入行", en: "Insert row above" },
            icon: ArrowUpToLine,
            run: () => {
              inCell(row, 0);
              editor.chain().focus().addRowBefore().run();
            },
          },
        ]
      : []),
    {
      id: "table.insert-row-below",
      label: { zh: "在下方插入行", en: "Insert row below" },
      icon: axis === "row" ? ArrowDownToLine : Rows3,
      run: () => {
        inCell(row, axis === "row" ? 0 : col);
        editor.chain().focus().addRowAfter().run();
      },
    },
    {
      id: "table.duplicate-row",
      label: { zh: "复制行", en: "Duplicate row" },
      icon: CopyPlus,
      run: () => duplicateTableRow(editor, ref, row),
    },
    {
      id: "table.clear-row",
      label: { zh: "清空行", en: "Clear row" },
      icon: Eraser,
      run: () => clearTableRow(editor, ref, row),
    },
    {
      id: "table.move-row-up",
      label: { zh: "上移行", en: "Move row up" },
      icon: ArrowUp,
      disabled: () => row === 0,
      run: () => moveTableRow(editor, ref, row, row - 1),
    },
    {
      id: "table.move-row-down",
      label: { zh: "下移行", en: "Move row down" },
      icon: ArrowDown,
      disabled: () => row >= rows - 1,
      run: () => moveTableRow(editor, ref, row, row + 1),
    },
    {
      id: "table.delete-row",
      label: { zh: "删除行", en: "Delete row" },
      icon: Trash2,
      danger: true,
      separatorBefore: axis === "row" ? ["context"] : undefined,
      run: () => {
        inCell(row, axis === "row" ? 0 : col);
        editor.chain().focus().deleteRow().run();
      },
    },
  ];

  const columnActions: KindActionInput[] = [
    ...(axis === "column"
      ? [
          {
            id: "table.insert-column-left",
            label: { zh: "在左侧插入列", en: "Insert column left" },
            icon: ArrowLeftToLine,
            run: () => {
              inCell(0, col);
              editor.chain().focus().addColumnBefore().run();
            },
          },
        ]
      : []),
    {
      id: "table.insert-column-right",
      label: { zh: "在右侧插入列", en: "Insert column right" },
      icon: axis === "column" ? ArrowRightToLine : Columns3,
      run: () => {
        inCell(axis === "column" ? 0 : row, col);
        editor.chain().focus().addColumnAfter().run();
      },
    },
    {
      id: "table.duplicate-column",
      label: { zh: "复制列", en: "Duplicate column" },
      icon: CopyPlus,
      run: () => duplicateTableColumn(editor, ref, col),
    },
    {
      id: "table.clear-column",
      label: { zh: "清空列", en: "Clear column" },
      icon: Eraser,
      run: () => clearTableColumn(editor, ref, col),
    },
    {
      id: "table.move-column-left",
      label: { zh: "左移列", en: "Move column left" },
      icon: ArrowLeft,
      disabled: () => col === 0,
      run: () => moveTableColumn(editor, ref, col, col - 1),
    },
    {
      id: "table.move-column-right",
      label: { zh: "右移列", en: "Move column right" },
      icon: ArrowRight,
      disabled: () => col >= cols - 1,
      run: () => moveTableColumn(editor, ref, col, col + 1),
    },
    {
      id: "table.align-column",
      label: { zh: "列对齐", en: "Column alignment" },
      icon: axis === "column" ? AlignCenter : AlignLeft,
      run: () => undefined,
      submenu: () =>
        [
        {
          id: "table.align-column-left",
          label: { zh: "左对齐", en: "Align left" },
          icon: AlignLeft,
          run: () => alignTableColumn(editor, ref, col, "left"),
        },
        {
          id: "table.align-column-center",
          label: { zh: "居中", en: "Align center" },
          icon: AlignCenter,
          run: () => alignTableColumn(editor, ref, col, "center"),
        },
        {
          id: "table.align-column-right",
          label: { zh: "右对齐", en: "Align right" },
          icon: AlignRight,
          run: () => alignTableColumn(editor, ref, col, "right"),
        },
        ].map(kindAction),
    },
    {
      id: "table.delete-column",
      label: { zh: "删除列", en: "Delete column" },
      icon: Trash2,
      danger: true,
      separatorBefore: axis === "column" ? ["context"] : undefined,
      run: () => {
        inCell(axis === "column" ? 0 : row, col);
        editor.chain().focus().deleteColumn().run();
      },
    },
  ];

  // Handle menus omit Move (AFFiNE T8/T10: dragging the handle
  // reorders, element-framework/overlay.tsx); the whole-table menu keeps it as the
  // non-drag path (touch long-press, keyboard).
  const withoutMove = (actions: KindActionInput[]) =>
    actions.filter((action) => !action.id.startsWith("table.move-"));
  if (axis === "row") return withoutMove(rowActions).map(kindAction);
  if (axis === "column") return withoutMove(columnActions).map(kindAction);
  // Whole-table menu: insert row/column first, then the row group,
  // then the column group, deletes last (the established order,
  // with move row/column added beside duplicate/clear).
  const byId = new Map(
    [...rowActions, ...columnActions].map((action) => [action.id, action]),
  );
  const order = [
    "table.insert-row-below",
    "table.insert-column-right",
    "table.duplicate-row",
    "table.duplicate-column",
    "table.clear-row",
    "table.clear-column",
    "table.move-row-up",
    "table.move-row-down",
    "table.move-column-left",
    "table.move-column-right",
    "table.align-column",
    "table.delete-row",
    "table.delete-column",
  ];
  return order.map((id, index) => {
    const action = byId.get(id) as KindActionInput;
    return kindAction(
      index === 2 || index === order.length - 2
        ? { ...action, separatorBefore: ["context", "more", "overflow"] }
        : action,
    );
  });
}

export const tableElement: ElementDefinition = {
  type: "table",
  label: { zh: "表格", en: "Table" },
  icon: Table2,
  actions: tableActions,
  click: "none",
  turnInto: [
    { id: "table", label: { zh: "表格", en: "Table" }, icon: Table2, order: 16 },
  ],
  slash: [
    catalogueSlash({
      id: "table", group: "insert",
      label: { zh: "表格", en: "Table" },
      desc: { zh: "Markdown 表格 · Tab 跳格", en: "Markdown table · Tab between cells" },
      md: "| |", kwZh: "表格", kwEn: "table grid",
      order: 13,
      insert: (ctx) => {
        slashChain(ctx).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      },
    }),
  ],
};
