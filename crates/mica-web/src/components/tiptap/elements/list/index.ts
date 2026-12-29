// List element: item operations (add / move / indent / outdent /
// ordered start / delete) as menu actions. The drag handle and
// add/delete tools live in ./ui.tsx; both dispatch the
// same blockops transactions, so a reorder (menu move or drag
// drop) is one document edit and the view re-renders from the
// new document.
import {
  ArrowDown,
  ArrowUp,
  IndentDecrease,
  IndentIncrease,
  List,
  ListChecks,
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
  ElementContext,
  ElementDefinition,
} from "../../element-framework/definition";
import { catalogueSlash, kindAction, slashChain } from "../../element-framework/helpers";

export const LIST_CHILD_ACTION_IDS = [
  "list.add-item",
  "list.move-item-up",
  "list.move-item-down",
  "list.indent-item",
  "list.outdent-item",
  "list.ordered-start",
  "list.delete-item",
] as const;

function listActions(ctx: ElementContext): ElementAction[] {
  const { editor, block, atPos, dialogs } = ctx;
  if (!block) return [];
  // The item a menu acts on: the right-clicked item first, then
  // the caret's item in this list, then the first item — never
  // an item of another list (resolveListItem).
  const item = resolveListItem(editor, block, atPos);
  const itemType = block.node.type.name === "taskList" ? "taskItem" : "listItem";
  const count = item?.listNode.childCount ?? 0;
  const focusItem = () => {
    if (item) editor.chain().focus().setTextSelection(item.pos + 2).run();
  };
  const actions: ElementAction[] = [
    kindAction({
      id: "list.add-item",
      label: { zh: "添加列表项", en: "Add list item" },
      icon: ListPlus,
      disabled: () => !item,
      run: () => {
        if (item) addListItemAfter(editor, item);
      },
    }),
    kindAction({
      id: "list.move-item-up",
      label: { zh: "上移列表项", en: "Move item up" },
      icon: ArrowUp,
      disabled: () => !item || item.index === 0,
      run: () => {
        if (item) moveListItem(editor, item, -1);
      },
    }),
    kindAction({
      id: "list.move-item-down",
      label: { zh: "下移列表项", en: "Move item down" },
      icon: ArrowDown,
      disabled: () => !item || item.index >= count - 1,
      run: () => {
        if (item) moveListItem(editor, item, 1);
      },
    }),
    kindAction({
      id: "list.indent-item",
      label: { zh: "缩进列表项", en: "Indent item" },
      icon: IndentIncrease,
      shortcut: "Tab",
      disabled: () => !item,
      run: () => {
        focusItem();
        editor.chain().focus().sinkListItem(itemType).run();
      },
    }),
    kindAction({
      id: "list.outdent-item",
      label: { zh: "取消缩进", en: "Outdent item" },
      icon: IndentDecrease,
      shortcut: "⇧Tab",
      disabled: () => !item,
      run: () => {
        focusItem();
        editor.chain().focus().liftListItem(itemType).run();
      },
    }),
  ];
  if (block.node.type.name === "orderedList") {
    actions.push(
      kindAction({
        id: "list.ordered-start",
        label: { zh: "有序列表起始编号…", en: "Ordered list start number…" },
        icon: ListOrdered,
        run: () => dialogs?.onOrderedStart(block),
      }),
    );
  }
  actions.push(
    kindAction({
      id: "list.delete-item",
      label: { zh: "删除当前列表项", en: "Delete current list item" },
      icon: Trash2,
      danger: true,
      separatorBefore: ["context", "more", "overflow"],
      disabled: () => !item,
      run: () => {
        if (item) deleteListItem(editor, item);
      },
    }),
  );
  return actions;
}

export const listElement: ElementDefinition = {
  type: "list",
  label: { zh: "列表", en: "List" },
  icon: List,
  match: (ctx) =>
    ["bulletList", "orderedList", "taskList"].includes(
      ctx.block?.node.type.name ?? "",
    ),
  actions: listActions,
  click: "none",
  turnInto: [
    { id: "ul", label: { zh: "无序列表", en: "Bulleted list" }, icon: List, order: 8 },
    { id: "ol", label: { zh: "有序列表", en: "Numbered list" }, icon: ListOrdered, order: 9 },
    { id: "todo", label: { zh: "待办", en: "To-do" }, icon: ListChecks, order: 10 },
  ],
  slash: [
    catalogueSlash({
      id: "ul", group: "list",
      label: { zh: "无序列表", en: "Bulleted list" },
      desc: { zh: "项目符号列表", en: "Simple bulleted list" },
      md: "-", kwZh: "无序 列表 项目符号", kwEn: "bullet unordered list",
      order: 10,
      insert: (ctx) => { slashChain(ctx).toggleBulletList().run(); },
    }),
    catalogueSlash({
      id: "ol", group: "list",
      label: { zh: "有序列表", en: "Numbered list" },
      desc: { zh: "编号列表", en: "Numbered list" },
      md: "1.", kwZh: "有序 列表 编号 数字", kwEn: "ordered numbered list",
      order: 11,
      insert: (ctx) => { slashChain(ctx).toggleOrderedList().run(); },
    }),
    catalogueSlash({
      id: "todo", group: "list",
      label: { zh: "任务", en: "To-do" },
      desc: { zh: "可勾选的待办", en: "Checkable task" },
      md: "- [ ]", kwZh: "任务 待办 勾选", kwEn: "todo task checkbox check",
      order: 12,
      insert: (ctx) => { slashChain(ctx).toggleTaskList().run(); },
    }),
  ],
};
