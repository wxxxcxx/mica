// Floating toolbar for a block-range selection, plus the
// pointerdown exemption that keeps the selection alive while
// interacting with editor-owned surfaces.
import { useEffect, useState } from "react";
import { type Editor } from "@tiptap/core";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  CopyPlus,
  Ellipsis,
  Plus,
  Repeat2,
  SquarePen,
  Trash2,
} from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import {
  canTurnInto,
  canTurnIntoBlocks,
  insertParagraphAfter,
  turnInto,
} from "../blockops";
import type { EditorHost } from "../host";
import {
  clearBlockSelection,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectedBlocks,
} from "../selection";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { Button } from "../../ui/button";
import { type BlockMenuActions, BlockMenuItems } from "./block-menu";
import { TURN_INTO, copyBlocks, runTurnIntoBlocks } from "./shared";
import { TipButton } from "../official";
import { Separator } from "../../ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";

/**
 * Pointerdown targets that must not clear a block selection: the
 * editor wrap itself, plus every editor-owned surface that lives
 * outside it. Radix menus/dialogs/popovers portal to <body>; the
 * mobile toolbar (with its panel nested inside) renders through
 * BodyPortal, so without the exemption tapping its context-bar
 * copy/delete/more cleared the selection in the capture phase
 * before the button's click could act on the selected block
 * (2026-12-28 audit P1-3). The floating block toolbar and the
 * selection bubble currently mount inside the wrap, but are named
 * explicitly so moving them to a portal cannot reintroduce the
 * same bug. Mirrors the tap model's document-click exemption in
 * tapmodel.ts. Structural types keep the predicate unit-testable
 * without a DOM.
 */
export function pointerDownKeepsBlockSelection(
  target: unknown,
  wrap: { contains: (node: never) => boolean } | null,
): boolean {
  if (!target) return false;
  if (wrap?.contains(target as never)) return true;
  if (typeof target !== "object") return false;
  const closest = (target as { closest?: unknown }).closest;
  if (typeof closest !== "function") return false;
  return Boolean(
    (closest as (selector: string) => unknown).call(
      target,
      "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], " +
        ".mica-mobile-toolbar, .mica-mobile-panel, " +
        ".mica-block-selection-toolbar, .mica-sel-toolbar",
    ),
  );
}

/**
 * Floating toolbar for a block-range selection (AFFiNE Flag.Block
 * toolbar, spec U6/6.8): the grip click only selects, operations
 * live here as an icon row — Turn into | Copy, Duplicate, Move up,
 * Move down, Insert below | Source | Delete | More. More is pure
 * overflow (Cut / Paste / Copy as Markdown / Turn into page /
 * Move to… / kind submenu; multi: Cut alone) via BlockMenuItems'
 * "overflow" surface, so nothing on the row repeats in the menu
 * and no menu function is lost. Multi-selection drops Insert
 * below and Source (single-block actions). Overlay only —
 * absolute inside the wrap, never changes block layout.
 */
export function BlockSelectionToolbar({
  editor,
  host,
  actions,
  wrapRef,
}: {
  editor: Editor;
  host: EditorHost;
  actions: BlockMenuActions;
  wrapRef: { current: HTMLDivElement | null };
}) {
  const { lang } = useTranslation();
  const [, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((tick) => tick + 1);
    editor.on("transaction", bump);
    editor.on("selectionUpdate", bump);
    editor.on("focus", bump);
    editor.on("blur", bump);
    window.addEventListener("resize", bump);
    document.addEventListener("scroll", bump, true);
    // Clicking outside the editor clears the block selection
    // (AFFiNE: click elsewhere exits BlockSelection). Editor-owned
    // surfaces outside the wrap (Radix portals, the mobile
    // toolbar) must not clear it — see
    // pointerDownKeepsBlockSelection.
    const onPointerDown = (event: PointerEvent) => {
      if (!isNodeRangeSelection(editor.state.selection)) return;
      if (pointerDownKeepsBlockSelection(event.target, wrapRef.current)) return;
      clearBlockSelection(editor);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      editor.off("transaction", bump);
      editor.off("selectionUpdate", bump);
      editor.off("focus", bump);
      editor.off("blur", bump);
      window.removeEventListener("resize", bump);
      document.removeEventListener("scroll", bump, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [editor, wrapRef]);

  const blocks = selectedBlocks(editor);
  const wrap = wrapRef.current;
  if (!blocks.length || !wrap) return null;
  const firstDom = editor.view.nodeDOM(blocks[0].pos);
  const lastBlock = blocks[blocks.length - 1];
  const lastDom = editor.view.nodeDOM(lastBlock.pos);
  if (!(firstDom instanceof HTMLElement) || !(lastDom instanceof HTMLElement)) {
    return null;
  }
  const wrapRect = wrap.getBoundingClientRect();
  const firstRect = firstDom.getBoundingClientRect();
  const lastRect = lastDom.getBoundingClientRect();
  // Prefer floating above the selection (AFFiNE block toolbar); the
  // offset may go negative relative to the wrap when the selection is
  // the first block — the wrap does not clip. Only when the viewport
  // itself has no room above does it drop below the selection.
  const top =
    firstRect.top > 52
      ? firstRect.top - wrapRect.top - 42
      : lastRect.bottom - wrapRect.top + 6;
  // Icon row width estimate (32px buttons + separators + count
  // chip) so the bar stays inside the wrap near the right edge.
  const estimatedWidth = blocks.length > 1 ? 330 : 360;
  const left = Math.max(
    0,
    Math.min(firstRect.left - wrapRect.left, wrapRect.width - estimatedWidth),
  );
  const single = blocks.length === 1 ? blocks[0] : null;
  const keepSelection = (event: React.MouseEvent) => event.preventDefault();
  const iconButton = (
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    destructive = false,
  ) => (
    <TipButton
      label={label}
      side="top"
      className={`size-8 shrink-0 ${destructive ? "text-destructive hover:text-destructive" : ""}`}
      onMouseDown={keepSelection}
      onClick={onClick}
    >
      {icon}
    </TipButton>
  );
  const sep = (
    <Separator orientation="vertical" className="mx-0.5 h-5 shrink-0 self-center" />
  );
  // Dropdown triggers double as tooltip triggers: both Radix
  // primitives compose onto the same official Button via asChild.
  const menuTrigger = (label: string, icon: React.ReactNode) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-8 shrink-0"
            aria-label={label}
            onMouseDown={keepSelection}
          >
            {icon}
          </Button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
  return (
    <div
      className="mica-block-selection-toolbar"
      role="toolbar"
      aria-label={tr(lang, "块操作", "Block actions")}
      style={{ top, left }}
    >
      {blocks.length > 1 && (
        <span className="mica-block-selection-count">
          {tr(lang, `${blocks.length} 个块`, `${blocks.length} blocks`)}
        </span>
      )}
      <DropdownMenu modal={false}>
        {menuTrigger(
          tr(lang, "转换为", "Turn into"),
          <Repeat2 className="size-4" />,
        )}
        <DropdownMenuContent
          align="start"
          side="bottom"
          className="mica-block-sheet"
          // Turn-into refocuses the editor; Radix returning focus
          // to the trigger would swallow the next Ctrl+Z.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {TURN_INTO.map((entry) => (
            <DropdownMenuItem
              key={entry.id}
              disabled={
                single
                  ? !canTurnInto(editor.schema, single.node, entry.id)
                  : !canTurnIntoBlocks(editor.schema, blocks, entry.id)
              }
              onSelect={() =>
                single
                  ? turnInto(editor, single, entry.id)
                  : runTurnIntoBlocks({ editor, blocks: blocks, id: entry.id })
              }
            >
              <entry.icon />{tr(lang, entry.zh, entry.en)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {sep}
      {iconButton(
        blocks.length > 1
          ? tr(lang, `复制 ${blocks.length} 个块`, `Copy ${blocks.length} blocks`)
          : tr(lang, "复制", "Copy"),
        () => copyBlocks(editor, blocks),
        <Copy className="size-4" />,
      )}
      {iconButton(
        tr(lang, "复制块", "Duplicate"),
        () => duplicateSelectedBlocks(editor),
        <CopyPlus className="size-4" />,
      )}
      {iconButton(
        tr(lang, "上移块", "Move up"),
        () => moveSelectedBlocks(editor, -1),
        <ArrowUp className="size-4" />,
      )}
      {iconButton(
        tr(lang, "下移块", "Move down"),
        () => moveSelectedBlocks(editor, 1),
        <ArrowDown className="size-4" />,
      )}
      {single &&
        iconButton(
          tr(lang, "在下方插入块", "Insert block below"),
          () => insertParagraphAfter(editor, single),
          <Plus className="size-4" />,
        )}
      {single && (
        <>
          {sep}
          {iconButton(
            tr(lang, "源码编辑此块", "Edit block source"),
            () => actions.onSourceEdit(single),
            <SquarePen className="size-4" />,
          )}
        </>
      )}
      {sep}
      {iconButton(
        blocks.length > 1
          ? tr(lang, "删除选中块", "Delete selected blocks")
          : tr(lang, "删除", "Delete"),
        () => deleteSelectedBlocks(editor),
        <Trash2 className="size-4" />,
        true,
      )}
      {sep}
      <DropdownMenu modal={false}>
        {menuTrigger(
          tr(lang, "更多块操作", "More block actions"),
          <Ellipsis className="size-4" />,
        )}
        <DropdownMenuContent align="start" side="bottom" className="mica-block-sheet">
          <BlockMenuItems
            editor={editor}
            block={blocks[0]}
            host={host}
            actions={actions}
            variant="dropdown"
            surface="overflow"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
