// Generic block actions + surface assembly. The generic set
// (turn into / copy / cut / paste / duplicate / move / delete …)
// is defined once here; each element adds its kind actions.
// Every surface — context sheet, More dropdown, desktop icon
// toolbar, mobile block bar — renders the same definitions,
// selected and ordered by the placement data on each action.
// All runs dispatch ProseMirror transactions (via blockops /
// selection helpers) or clipboard writes; none touches DOM state.
import {
  ArrowDown, ArrowUp, ClipboardPaste, Copy, CopyPlus, Ellipsis,
  FileCode2, FilePlus2, MoveRight, Plus, Repeat2, Replace, Scissors,
  SquarePen, Trash2,
} from "lucide-react";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import {
  blockMarkdown,
  canTurnInto,
  canTurnIntoBlocks,
  deleteBlock,
  duplicateBlock,
  insertParagraphAfter,
  moveBlock,
  turnInto,
} from "../blockops";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
} from "../selection";
import { cellSelectionTsv, clearCellSelection } from "./table/tablesel";
import {
  copyBlocks,
  copyText,
  cutBlocks,
  pasteBlock,
  runTurnIntoBlocks,
} from "../menus/shared";
import { elementsForBlock, turnIntoEntries } from "./index";
import type { Editor } from "@tiptap/core";
import type { BlockRef } from "../blockops";
import type { EditorHost } from "../host";
import { selectedBlocks } from "../selection";
import type {
  BlockDialogActions,
  ElementAction,
  ElementContext,
  ElementSurface,
} from "./definition";

/** Kind-submenu placement, shared by every element's own actions:
 *  the context sheet shows the submenu after the primary actions,
 *  More/overflow fold it in after the generic group. The desktop
 *  icon row and mobile block bar never carry kind submenus (they
 *  stay on the right-click / long-press sheet). */
const KIND_ORDER = { context: 40, more: 110, overflow: 60 } as const;

/**
 * Build the context for a block surface. With an explicit block
 * (right-click / long-press target), a block-range selection
 * containing it wins, otherwise the block itself; with an
 * explicit block set (toolbar / mobile bar) it is used as-is.
 * This is the only selection resolution the menus need — there
 * is no unified Selection model behind it.
 */
export function blockContext(
  editor: Editor,
  host: EditorHost,
  surface: ElementSurface,
  opts: {
    block?: BlockRef;
    blocks?: BlockRef[];
    atPos?: number;
    dialogs?: BlockDialogActions;
    openPanel?: (kind: "turn") => void;
    panelOpen?: boolean;
  } = {},
): ElementContext {
  let blocks = opts.blocks ?? [];
  if (!opts.blocks && opts.block) {
    const range = selectedBlocks(editor);
    blocks = range.some((entry) => entry.pos === opts.block?.pos)
      ? range
      : [opts.block];
  }
  return {
    editor,
    host,
    block: opts.block ?? blocks[0],
    blocks,
    atPos: opts.atPos,
    surface,
    dialogs: opts.dialogs,
    openPanel: opts.openPanel,
    panelOpen: opts.panelOpen,
  };
}

/**
 * What Copy/Cut operate on for a single block: the text selection
 * inside it, a table cell rectangle as TSV, or the whole block's
 * Markdown. A block-range selection is not a text selection: its
 * payload is the block Markdown (textBetween drops atoms).
 */
function singleBlockPayload(ctx: ElementContext) {
  const { editor, block } = ctx;
  const { selection } = editor.state;
  const hasSelection =
    block !== undefined &&
    !isNodeRangeSelection(selection) &&
    !selection.empty &&
    selection.from >= block.pos &&
    selection.to <= block.pos + block.node.nodeSize;
  const cellTsv =
    block?.node.type.name === "table" ? cellSelectionTsv(editor) : null;
  const selectedText =
    cellTsv !== null
      ? cellTsv
      : hasSelection
        ? editor.state.doc.textBetween(selection.from, selection.to, "\n")
        : null;
  return { selection, cellTsv, selectedText };
}

function cutSingleBlock(ctx: ElementContext): void {
  const { editor, block } = ctx;
  if (!block) return;
  const { selection, cellTsv, selectedText } = singleBlockPayload(ctx);
  // Cut must not delete before the copy is known to have
  // succeeded — a blocked clipboard would lose the content.
  void (async () => {
    if (selectedText !== null) {
      const { from, to } = selection;
      if (!(await copyText(selectedText))) return;
      const now = editor.state.selection;
      if (now.from === from && now.to === to) {
        // Cell rectangle: clear the cells, keep the grid. Text:
        // delete the range. Both revalidate against the captured
        // payload first.
        if (cellTsv !== null) {
          if (cellSelectionTsv(editor) === cellTsv) {
            clearCellSelection(editor);
          }
        } else if (
          editor.state.doc.textBetween(from, to, "\n") === selectedText
        ) {
          editor.chain().focus().deleteSelection().run();
        }
      }
    } else if (await copyText(blockMarkdown(editor, block))) {
      // deleteBlock revalidates the captured pos internally.
      deleteBlock(editor, block);
    }
  })();
}

/** Toolbar/mobile act on the live block-range selection even for
 *  one block (the selection follows the duplicated/moved block);
 *  menus act on the captured block. */
function usesRangeSelection(ctx: ElementContext): boolean {
  return (
    ctx.blocks.length > 1 || ctx.surface === "toolbar" || ctx.surface === "mobile"
  );
}

/** The generic actions for a block context (single or range). */
export function genericBlockActions(ctx: ElementContext): ElementAction[] {
  const multi = ctx.blocks.length > 1;
  const single = (c: ElementContext) => c.blocks.length === 1;
  const count = ctx.blocks.length;
  return [
    {
      id: "turn-into",
      label: multi
        ? { zh: `转换为（${count} 个块）`, en: `Turn into (${count} blocks)` }
        : { zh: "转换为", en: "Turn into" },
      icon: Repeat2,
      surfaceIcons: { mobile: Replace },
      group: "primary",
      order: { context: 10, toolbar: 10, mobile: 10 },
      active: (c) => c.surface === "mobile" && Boolean(c.panelOpen),
      // Mobile swaps the keyboard for the turn panel instead of
      // opening a submenu; other surfaces render the submenu.
      run: (c) => {
        if (c.surface === "mobile") c.openPanel?.("turn");
      },
      submenu: (c) =>
        turnIntoEntries().map((entry) => ({
          id: `turn-into.${entry.id}`,
          label: entry.label,
          icon: entry.icon,
          group: "primary" as const,
          order: {},
          disabled: () =>
            c.blocks.length > 1
              ? !canTurnIntoBlocks(c.editor.schema, c.blocks, entry.id)
              : !c.block || !canTurnInto(c.editor.schema, c.block.node, entry.id),
          run: () => {
            if (c.blocks.length > 1) {
              runTurnIntoBlocks({ editor: c.editor, blocks: c.blocks, id: entry.id });
            } else if (c.block) {
              turnInto(c.editor, c.block, entry.id);
            }
          },
        })),
    },
    {
      id: "convert-to-page",
      label: { zh: "转换为页面", en: "Turn into page" },
      icon: FilePlus2,
      group: "primary",
      order: { context: 20, more: 60, overflow: 40, mobile: 90 },
      separatorBefore: ["more"],
      visible: single,
      run: (c) => { if (c.block) c.dialogs?.onConvertToPage(c.block); },
    },
    {
      id: "insert-below",
      label: { zh: "在下方插入块", en: "Insert block below" },
      icon: Plus,
      group: "primary",
      order: { context: 30, more: 70, toolbar: 60, mobile: 60 },
      visible: single,
      run: (c) => { if (c.block) insertParagraphAfter(c.editor, c.block); },
    },
    {
      id: "copy",
      label: multi
        ? { zh: `复制 ${count} 个块`, en: `Copy ${count} blocks` }
        : { zh: "复制", en: "Copy" },
      icon: Copy,
      shortcut: "⌘C",
      group: "more",
      order: { more: 10, toolbar: 20, mobile: 20 },
      separatorBefore: ["toolbar", "mobile"],
      run: (c) => {
        if (c.blocks.length > 1 || c.surface === "mobile" || c.surface === "toolbar") {
          copyBlocks(c.editor, c.blocks);
        } else if (c.block) {
          const { selectedText } = singleBlockPayload(c);
          void copyText(selectedText ?? blockMarkdown(c.editor, c.block));
        }
      },
    },
    {
      id: "cut",
      label: multi
        ? { zh: `剪切 ${count} 个块`, en: `Cut ${count} blocks` }
        : { zh: "剪切", en: "Cut" },
      icon: Scissors,
      shortcut: "⌘X",
      group: "more",
      order: { more: 20, overflow: 10, mobile: 80 },
      run: (c) => {
        // The mobile block bar always cuts whole blocks (it is a
        // block selection bar, never a text selection).
        if (c.blocks.length > 1 || c.surface === "mobile") {
          cutBlocks(c.editor, c.blocks);
        } else if (c.surface === "overflow") {
          // Same cut as the More group: with a block-range
          // selection the payload is the whole block.
          const { selectedText } = singleBlockPayload(c);
          if (selectedText !== null) cutSingleBlock(c);
          else if (c.block) cutBlocks(c.editor, [c.block]);
        } else cutSingleBlock(c);
      },
    },
    {
      id: "paste",
      label: { zh: "粘贴", en: "Paste" },
      icon: ClipboardPaste,
      shortcut: "⌘V",
      group: "more",
      order: { more: 30, overflow: 20, mobile: 85 },
      visible: single,
      run: (c) => pasteBlock(c.editor, c.host),
    },
    {
      id: "copy-markdown",
      label: { zh: "复制为 Markdown", en: "Copy as Markdown" },
      icon: FileCode2,
      group: "more",
      order: { more: 40, overflow: 30, mobile: 88 },
      visible: single,
      run: (c) => {
        if (c.block) void copyText(blockMarkdown(c.editor, c.block));
      },
    },
    {
      id: "duplicate",
      label: { zh: "复制块", en: "Duplicate" },
      icon: CopyPlus,
      shortcut: "⌘D",
      group: "more",
      order: { more: 50, toolbar: 30, mobile: 30 },
      run: (c) => {
        if (usesRangeSelection(c)) duplicateSelectedBlocks(c.editor);
        else if (c.block) duplicateBlock(c.editor, c.block);
      },
    },
    {
      id: "move-up",
      label: { zh: "上移块", en: "Move up" },
      icon: ArrowUp,
      shortcut: "⌘⇧↑",
      group: "more",
      order: { more: 80, toolbar: 40, mobile: 40 },
      // Context More / multi More separate the move group from
      // copy/duplicate; the flat single More already separated at
      // convert-to-page.
      separatorBefore: (c) =>
        c.blocks.length > 1 ? ["context", "more"] : ["context"],
      run: (c) => {
        if (usesRangeSelection(c)) moveSelectedBlocks(c.editor, -1);
        else if (c.block) moveBlock(c.editor, c.block, -1);
      },
    },
    {
      id: "move-down",
      label: { zh: "下移块", en: "Move down" },
      icon: ArrowDown,
      shortcut: "⌘⇧↓",
      group: "more",
      order: { more: 90, toolbar: 50, mobile: 50 },
      run: (c) => {
        if (usesRangeSelection(c)) moveSelectedBlocks(c.editor, 1);
        else if (c.block) moveBlock(c.editor, c.block, 1);
      },
    },
    {
      id: "move-to",
      label: { zh: "移动到…", en: "Move to…" },
      icon: MoveRight,
      group: "more",
      order: { more: 100, overflow: 50, mobile: 100 },
      visible: single,
      run: (c) => { if (c.block) c.dialogs?.onMoveTo(c.block); },
    },
    {
      id: "source-edit",
      label: { zh: "源码编辑此块", en: "Edit block source" },
      icon: SquarePen,
      group: "more",
      order: { more: 120, toolbar: 70, mobile: 70 },
      separatorBefore: ["context", "more", "toolbar"],
      visible: single,
      run: (c) => { if (c.block) c.dialogs?.onSourceEdit(c.block); },
    },
    {
      id: "delete",
      label: multi
        ? { zh: "删除选中块", en: "Delete selected blocks" }
        : { zh: "删除", en: "Delete" },
      icon: Trash2,
      shortcut: "⌫",
      group: "more",
      danger: true,
      order: { more: 130, toolbar: 80, mobile: 110 },
      separatorBefore: ["context", "more", "toolbar", "mobile"],
      run: (c) => {
        if (usesRangeSelection(c)) deleteSelectedBlocks(c.editor);
        else if (c.block) deleteBlock(c.editor, c.block);
      },
    },
  ];
}

/** Kind submenus for the matching elements (single block only;
 *  a range selection has no kind group). Registry order is the
 *  submenu order. */
export function kindSubmenuActions(ctx: ElementContext): ElementAction[] {
  if (ctx.blocks.length > 1 || !ctx.block) return [];
  return elementsForBlock(ctx)
    .filter((element) => element.actions)
    .flatMap((element, index) => {
      const items = element.actions?.(ctx) ?? [];
      if (items.length === 0) return [];
      return [
        {
          id: `kind.${element.type}`,
          label: element.label,
          icon: element.icon,
          group: "kind" as const,
          order: { ...KIND_ORDER },
          separatorBefore:
            index === 0
              ? (["context", "more", "overflow"] as ElementSurface[])
              : undefined,
          submenu: () => items,
        },
      ];
    });
}

function placed(
  actions: ElementAction[],
  ctx: ElementContext,
  surface: ElementSurface,
): ElementAction[] {
  return actions
    .filter(
      (action) =>
        action.order[surface] !== undefined &&
        (action.visible?.(ctx) ?? true),
    )
    .sort((a, b) => (a.order[surface] ?? 0) - (b.order[surface] ?? 0));
}

/**
 * Actions for one surface, in render order. The context sheet is
 * primary + kind submenus + a More submenu holding the more group
 * (AFFiNE grouping); More/overflow are flat; toolbar/mobile are
 * the icon rows. Nothing is dropped between surfaces — only
 * regrouped, exactly as before the registry.
 */
export function actionsForSurface(ctx: ElementContext): ElementAction[] {
  const generic = genericBlockActions(ctx);
  const kind = kindSubmenuActions(ctx);
  const all = [...generic, ...kind];
  if (ctx.surface === "context") {
    const top = placed(
      all.filter((action) => action.group !== "more"),
      ctx,
      "context",
    );
    const moreItems = placed(
      generic.filter((action) => action.group === "more"),
      ctx,
      "more",
    );
    return [
      ...top,
      {
        id: "more",
        label: { zh: "更多", en: "More" },
        icon: Ellipsis,
        group: "more",
        order: { context: 90 },
        separatorBefore: ["context"],
        submenu: () => moreItems,
      },
    ];
  }
  return placed(all, ctx, ctx.surface);
}

export function separatorBeforeSurface(
  action: ElementAction,
  ctx: ElementContext,
  surface: ElementSurface,
): boolean {
  const surfaces =
    typeof action.separatorBefore === "function"
      ? action.separatorBefore(ctx)
      : (action.separatorBefore ?? []);
  return surfaces.includes(surface);
}

