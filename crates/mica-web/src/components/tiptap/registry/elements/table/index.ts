import {
  AlignCenter, AlignLeft, AlignRight, Columns3, CopyPlus, Eraser,
  Rows3, Table2, Trash2,
} from "lucide-react";
import {
  alignTableColumn,
  clearTableColumn,
  clearTableRow,
  duplicateTableColumn,
  duplicateTableRow,
  tableAt,
} from "../../../blockops";
import { catalogueSlash, kindAction, slashChain } from "../../helpers";
import type { ElementAction, ElementContext, ElementDefinition } from "../../types";

// Kind actions, moved verbatim from the old block-menu branches.
// Row/col derive from where the menu was opened (atPos), falling
// back to the caret; every run dispatches a transaction.
function tableActions(ctx: ElementContext): ElementAction[] {
  const { editor, block, atPos } = ctx;
  if (!block) return [];
  const selectCell = (row: number, col: number) => {
    let pos = block.pos + 1;
    block.node.forEach((rowNode, rowOffset, rowIndex) => {
      if (rowIndex !== row) return;
      rowNode.forEach((_cell, cellOffset, colIndex) => {
        if (colIndex === col) pos = block.pos + 1 + rowOffset + 1 + cellOffset + 2;
      });
    });
    editor.chain().focus().setTextSelection(pos).run();
    return tableAt(editor);
  };
  const atTable = atPos !== undefined ? tableAt(editor, atPos) : null;
  const cur = atTable && atTable.pos === block.pos ? atTable : tableAt(editor);
  const row = cur && cur.pos === block.pos ? cur.row : 0;
  const col = cur && cur.pos === block.pos ? cur.col : 0;
  const tableRef = { pos: block.pos, node: block.node, row, col };
  return [
    kindAction({
      id: "table.add-row",
      label: { zh: "在下方插入行", en: "Insert row below" },
      icon: Rows3,
      run: () => { selectCell(row, col); editor.chain().focus().addRowAfter().run(); },
    }),
    kindAction({
      id: "table.add-column",
      label: { zh: "在右侧插入列", en: "Insert column right" },
      icon: Columns3,
      run: () => { selectCell(row, col); editor.chain().focus().addColumnAfter().run(); },
    }),
    kindAction({
      id: "table.duplicate-row",
      label: { zh: "复制行", en: "Duplicate row" },
      icon: CopyPlus,
      separatorBefore: ["context", "more", "overflow"],
      run: () => duplicateTableRow(editor, tableRef, row),
    }),
    kindAction({
      id: "table.duplicate-column",
      label: { zh: "复制列", en: "Duplicate column" },
      icon: CopyPlus,
      run: () => duplicateTableColumn(editor, tableRef, col),
    }),
    kindAction({
      id: "table.clear-row",
      label: { zh: "清空行", en: "Clear row" },
      icon: Eraser,
      run: () => clearTableRow(editor, tableRef, row),
    }),
    kindAction({
      id: "table.clear-column",
      label: { zh: "清空列", en: "Clear column" },
      icon: Eraser,
      run: () => clearTableColumn(editor, tableRef, col),
    }),
    kindAction({
      id: "table.align",
      label: { zh: "列对齐", en: "Column alignment" },
      icon: AlignLeft,
      submenu: () =>
        ([
          ["left", AlignLeft, "左对齐", "Align left"],
          ["center", AlignCenter, "居中", "Align center"],
          ["right", AlignRight, "右对齐", "Align right"],
        ] as const).map(([align, icon, zh, en]) =>
          kindAction({
            id: `table.align.${align}`,
            label: { zh, en },
            icon,
            run: () => alignTableColumn(editor, tableRef, col, align),
          }),
        ),
    }),
    kindAction({
      id: "table.delete-row",
      label: { zh: "删除行", en: "Delete row" },
      icon: Trash2,
      danger: true,
      separatorBefore: ["context", "more", "overflow"],
      run: () => { selectCell(row, col); editor.chain().focus().deleteRow().run(); },
    }),
    kindAction({
      id: "table.delete-column",
      label: { zh: "删除列", en: "Delete column" },
      icon: Trash2,
      danger: true,
      run: () => { selectCell(row, col); editor.chain().focus().deleteColumn().run(); },
    }),
  ];
}

export const tableElement: ElementDefinition = {
  type: "table",
  label: { zh: "表格", en: "Table" },
  icon: Table2,
  actions: tableActions,
  click: { policy: "none" },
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
