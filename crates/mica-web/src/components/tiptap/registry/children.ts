// Children descriptors: the sub-element operations of composite
// blocks (list items, table rows/columns) declared in the element
// descriptor shape from docs/design/extension-points.md, ahead of
// the full registry (steps 1-3). When the registry lands, these
// descriptors slot into it unchanged: `nodeNames` / `actions` /
// `children` already carry the final field names, and the generic
// renderer in ../menus/element-actions.tsx consumes ElementAction
// without knowing which element produced it.
//
// Data-driven rule (design doc): every action here is a document
// transaction (blockops/tableops or a stock Tiptap command). No
// action touches DOM state; surfaces re-render from the document.
import type { Editor } from "@tiptap/core";
import type { LucideIcon } from "lucide-react";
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
  IndentDecrease,
  IndentIncrease,
  ListOrdered,
  ListPlus,
  Rows3,
  Trash2,
} from "lucide-react";
import {
  addListItemAfter,
  alignTableColumn,
  clearTableColumn,
  clearTableRow,
  deleteListItem,
  duplicateTableColumn,
  duplicateTableRow,
  moveListItem,
  moveTableColumn,
  moveTableRow,
  resolveListItem,
  tableAt,
  type BlockRef,
  type TableRef,
} from "../blockops";

/** One menu/toolbar entry, as declared by an element descriptor. */
export type ElementAction = {
  id: string;
  label: { zh: string; en: string };
  icon: LucideIcon;
  shortcut?: string;
  group: "primary" | "kind" | "more";
  danger?: boolean;
  separatorBefore?: boolean;
  disabled?: boolean;
  run: () => void;
  submenu?: ElementAction[];
};

/** What a children descriptor needs to build its actions. */
export type ChildrenContext = {
  editor: Editor;
  /** Top-level block the surface was opened on. */
  block: BlockRef;
  /** Doc pos the surface was opened at (right-click / long-press). */
  atPos?: number;
  surface: "toolbar" | "context" | "more" | "overflow" | "mobile" | "slash" | "handle";
  /** Table only: row handle, column handle, or the whole-table menu. */
  axis?: "row" | "column" | "both";
  /** Table handle only: the row/column the handle sits on. */
  index?: number;
  /** Host dialog for the ordered-list start number, when available. */
  onOrderedStart?: (block: BlockRef) => void;
};

/**
 * Sub-element capability of a composite element, in the design
 * doc's `children` shape. `actions` is the renderable form of
 * add/remove/move for menu surfaces; the drag handle uses the same
 * underlying operations directly.
 */
/** Context for descriptor actions; children descriptors add the
 *  table axis/index fields. The full registry (step 1) widens this
 *  with host/range/surface variants. */
export type ElementActionContext = ChildrenContext;

export type ChildrenDescriptor = {
  id: string;
  /** PM node names this descriptor covers. */
  nodeNames: string[];
  /** PM node names of the children it operates on. */
  childNodeNames: string[];
  draggable: boolean;
  actions: (ctx: ChildrenContext) => ElementAction[];
};

// ---------------------------------------------------------------- list

export const LIST_CHILD_ACTION_IDS = [
  "list.add-item",
  "list.move-item-up",
  "list.move-item-down",
  "list.indent-item",
  "list.outdent-item",
  "list.ordered-start",
  "list.delete-item",
] as const;

function listActions(ctx: ChildrenContext): ElementAction[] {
  const { editor, block, atPos } = ctx;
  const item = resolveListItem(editor, block, atPos);
  const itemType = block.node.type.name === "taskList" ? "taskItem" : "listItem";
  const count = item?.listNode.childCount ?? 0;
  const focusItem = () => {
    if (item) editor.chain().focus().setTextSelection(item.pos + 2).run();
  };
  const actions: ElementAction[] = [
    {
      id: "list.add-item",
      label: { zh: "添加列表项", en: "Add list item" },
      icon: ListPlus,
      group: "kind",
      disabled: !item,
      run: () => {
        if (item) addListItemAfter(editor, item);
      },
    },
    {
      id: "list.move-item-up",
      label: { zh: "上移列表项", en: "Move item up" },
      icon: ArrowUp,
      group: "kind",
      disabled: !item || item.index === 0,
      run: () => {
        if (item) moveListItem(editor, item, -1);
      },
    },
    {
      id: "list.move-item-down",
      label: { zh: "下移列表项", en: "Move item down" },
      icon: ArrowDown,
      group: "kind",
      disabled: !item || item.index >= count - 1,
      run: () => {
        if (item) moveListItem(editor, item, 1);
      },
    },
    {
      id: "list.indent-item",
      label: { zh: "缩进列表项", en: "Indent item" },
      icon: IndentIncrease,
      shortcut: "Tab",
      group: "kind",
      disabled: !item,
      run: () => {
        focusItem();
        editor.chain().focus().sinkListItem(itemType).run();
      },
    },
    {
      id: "list.outdent-item",
      label: { zh: "取消缩进", en: "Outdent item" },
      icon: IndentDecrease,
      shortcut: "⇧Tab",
      group: "kind",
      disabled: !item,
      run: () => {
        focusItem();
        editor.chain().focus().liftListItem(itemType).run();
      },
    },
  ];
  if (block.node.type.name === "orderedList" && ctx.onOrderedStart) {
    const onOrderedStart = ctx.onOrderedStart;
    actions.push({
      id: "list.ordered-start",
      label: { zh: "有序列表起始编号…", en: "Ordered list start number…" },
      icon: ListOrdered,
      group: "kind",
      run: () => onOrderedStart(block),
    });
  }
  actions.push({
    id: "list.delete-item",
    label: { zh: "删除当前列表项", en: "Delete current list item" },
    icon: Trash2,
    group: "kind",
    danger: true,
    separatorBefore: true,
    disabled: !item,
    run: () => {
      if (item) deleteListItem(editor, item);
    },
  });
  return actions;
}

export const listChildren: ChildrenDescriptor = {
  id: "list",
  nodeNames: ["bulletList", "orderedList", "taskList"],
  childNodeNames: ["listItem", "taskItem"],
  draggable: true,
  actions: listActions,
};

// --------------------------------------------------------------- table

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
export function resolveTableRef(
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
export function selectTableCell(editor: Editor, table: TableRef, row: number, col: number) {
  let pos = table.pos + 1;
  table.node.forEach((rowNode, rowOffset, rowIndex) => {
    if (rowIndex !== row) return;
    rowNode.forEach((_cell, cellOffset, colIndex) => {
      if (colIndex === col) pos = table.pos + 1 + rowOffset + 1 + cellOffset + 2;
    });
  });
  editor.chain().focus().setTextSelection(pos).run();
}

function tableActions(ctx: ChildrenContext): ElementAction[] {
  const { editor, block } = ctx;
  const axis = ctx.axis ?? "both";
  const table = resolveTableRef(editor, block, ctx.atPos);
  const rows = table.node.childCount;
  const cols = table.node.firstChild?.childCount ?? 0;
  const row = axis === "row" && ctx.index !== undefined ? ctx.index : table.row;
  const col = axis === "column" && ctx.index !== undefined ? ctx.index : table.col;
  const ref: TableRef = { ...table, row, col };
  const inCell = (r: number, c: number) => selectTableCell(editor, ref, r, c);

  const rowActions: ElementAction[] = [
    ...(axis === "row"
      ? [
          {
            id: "table.insert-row-above",
            label: { zh: "在上方插入行", en: "Insert row above" },
            icon: ArrowUpToLine,
            group: "kind" as const,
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
      group: "kind",
      run: () => {
        inCell(row, axis === "row" ? 0 : col);
        editor.chain().focus().addRowAfter().run();
      },
    },
    {
      id: "table.duplicate-row",
      label: { zh: "复制行", en: "Duplicate row" },
      icon: CopyPlus,
      group: "kind",
      run: () => duplicateTableRow(editor, ref, row),
    },
    {
      id: "table.clear-row",
      label: { zh: "清空行", en: "Clear row" },
      icon: Eraser,
      group: "kind",
      run: () => clearTableRow(editor, ref, row),
    },
    {
      id: "table.move-row-up",
      label: { zh: "上移行", en: "Move row up" },
      icon: ArrowUp,
      group: "kind",
      disabled: row === 0,
      run: () => moveTableRow(editor, ref, row, row - 1),
    },
    {
      id: "table.move-row-down",
      label: { zh: "下移行", en: "Move row down" },
      icon: ArrowDown,
      group: "kind",
      disabled: row >= rows - 1,
      run: () => moveTableRow(editor, ref, row, row + 1),
    },
    {
      id: "table.delete-row",
      label: { zh: "删除行", en: "Delete row" },
      icon: Trash2,
      group: "kind",
      danger: true,
      separatorBefore: axis === "row",
      run: () => {
        inCell(row, axis === "row" ? 0 : col);
        editor.chain().focus().deleteRow().run();
      },
    },
  ];

  const columnActions: ElementAction[] = [
    ...(axis === "column"
      ? [
          {
            id: "table.insert-column-left",
            label: { zh: "在左侧插入列", en: "Insert column left" },
            icon: ArrowLeftToLine,
            group: "kind" as const,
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
      group: "kind",
      run: () => {
        inCell(axis === "column" ? 0 : row, col);
        editor.chain().focus().addColumnAfter().run();
      },
    },
    {
      id: "table.duplicate-column",
      label: { zh: "复制列", en: "Duplicate column" },
      icon: CopyPlus,
      group: "kind",
      run: () => duplicateTableColumn(editor, ref, col),
    },
    {
      id: "table.clear-column",
      label: { zh: "清空列", en: "Clear column" },
      icon: Eraser,
      group: "kind",
      run: () => clearTableColumn(editor, ref, col),
    },
    {
      id: "table.move-column-left",
      label: { zh: "左移列", en: "Move column left" },
      icon: ArrowLeft,
      group: "kind",
      disabled: col === 0,
      run: () => moveTableColumn(editor, ref, col, col - 1),
    },
    {
      id: "table.move-column-right",
      label: { zh: "右移列", en: "Move column right" },
      icon: ArrowRight,
      group: "kind",
      disabled: col >= cols - 1,
      run: () => moveTableColumn(editor, ref, col, col + 1),
    },
    {
      id: "table.align-column",
      label: { zh: "列对齐", en: "Column alignment" },
      icon: axis === "column" ? AlignCenter : AlignLeft,
      group: "kind",
      run: () => undefined,
      submenu: [
        {
          id: "table.align-column-left",
          label: { zh: "左对齐", en: "Align left" },
          icon: AlignLeft,
          group: "kind",
          run: () => alignTableColumn(editor, ref, col, "left"),
        },
        {
          id: "table.align-column-center",
          label: { zh: "居中", en: "Align center" },
          icon: AlignCenter,
          group: "kind",
          run: () => alignTableColumn(editor, ref, col, "center"),
        },
        {
          id: "table.align-column-right",
          label: { zh: "右对齐", en: "Align right" },
          icon: AlignRight,
          group: "kind",
          run: () => alignTableColumn(editor, ref, col, "right"),
        },
      ],
    },
    {
      id: "table.delete-column",
      label: { zh: "删除列", en: "Delete column" },
      icon: Trash2,
      group: "kind",
      danger: true,
      separatorBefore: axis === "column",
      run: () => {
        inCell(axis === "column" ? 0 : row, col);
        editor.chain().focus().deleteColumn().run();
      },
    },
  ];

  // Handle menus omit Move (AFFiNE T8/T10: dragging the handle
  // reorders, tableui.tsx); the whole-table menu keeps it as the
  // non-drag path (touch long-press, keyboard).
  const withoutMove = (actions: ElementAction[]) =>
    actions.filter((action) => !action.id.startsWith("table.move-"));
  if (axis === "row") return withoutMove(rowActions);
  if (axis === "column") return withoutMove(columnActions);
  // Whole-table menu: insert row/column first, then the row group,
  // then the column group, deletes last (the pre-descriptor order,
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
    const action = byId.get(id) as ElementAction;
    return index === 2 || index === order.length - 2
      ? { ...action, separatorBefore: true }
      : action;
  });
}

export const tableChildren: ChildrenDescriptor = {
  id: "table",
  nodeNames: ["table"],
  childNodeNames: ["tableRow", "tableCell", "tableHeader"],
  draggable: true,
  actions: tableActions,
};

/** Every children descriptor, keyed lookup by PM node name. */
export const CHILDREN_DESCRIPTORS: ChildrenDescriptor[] = [listChildren, tableChildren];

export function childrenDescriptorFor(nodeName: string): ChildrenDescriptor | null {
  return (
    CHILDREN_DESCRIPTORS.find((descriptor) => descriptor.nodeNames.includes(nodeName)) ??
    null
  );
}
