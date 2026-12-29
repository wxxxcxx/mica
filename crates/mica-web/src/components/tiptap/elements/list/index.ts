// List element: item operations (add / move / indent / outdent /
// ordered start / delete) as menu actions. The drag handle and
// add/delete tools live in ../../overlays.tsx; both dispatch the
// same blockops transactions, so a reorder is one document edit
// and the view re-renders from the new document.
import {
  ArrowDown,
  ArrowUp,
  IndentDecrease,
  IndentIncrease,
  List,
  ListOrdered,
  ListPlus,
  Trash2,
} from "lucide-react";
import {
  addListItemAfter,
  deleteListItem,
  moveListItem,
  resolveListItem,
} from "../../blockops";
import type {
  ElementAction,
  ElementActionContext,
  ElementDefinition,
} from "../definition";

export const LIST_CHILD_ACTION_IDS = [
  "list.add-item",
  "list.move-item-up",
  "list.move-item-down",
  "list.indent-item",
  "list.outdent-item",
  "list.ordered-start",
  "list.delete-item",
] as const;

function listActions(ctx: ElementActionContext): ElementAction[] {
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
      disabled: !item,
      run: () => {
        if (item) addListItemAfter(editor, item);
      },
    },
    {
      id: "list.move-item-up",
      label: { zh: "上移列表项", en: "Move item up" },
      icon: ArrowUp,
      disabled: !item || item.index === 0,
      run: () => {
        if (item) moveListItem(editor, item, -1);
      },
    },
    {
      id: "list.move-item-down",
      label: { zh: "下移列表项", en: "Move item down" },
      icon: ArrowDown,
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
      run: () => onOrderedStart(block),
    });
  }
  actions.push({
    id: "list.delete-item",
    label: { zh: "删除当前列表项", en: "Delete current list item" },
    icon: Trash2,
    danger: true,
    separatorBefore: true,
    disabled: !item,
    run: () => {
      if (item) deleteListItem(editor, item);
    },
  });
  return actions;
}

export const listElement: ElementDefinition = {
  type: ["bulletList", "orderedList", "taskList"],
  label: { zh: "列表", en: "List" },
  icon: List,
  actions: listActions,
};

