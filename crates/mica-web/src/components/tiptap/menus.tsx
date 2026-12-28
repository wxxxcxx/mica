// UI layer for the Tiptap editor (batch 3): block menu (shared by drag
// handle, right-click and mobile long-press), selection bubble menu, slash
// menu, table row/column handles, mobile keyboard toolbar. Menus are the
// official shadcn DropdownMenu/ContextMenu/Dialog/Command/Popover/
// ToggleGroup/Tooltip/Button vendored in components/ui (no hand-rolled
// imitations); every floating tool is an overlay and never changes
// block layout (size-stability hard constraint).
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { Extension } from "@tiptap/core";
import { NodeSelection, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Suggestion, exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { ReactRenderer, useEditorState } from "@tiptap/react";
import {
  Bold,
  Code,
  Copy,
  Ellipsis,
  ExternalLink,
  Eraser,
  FileCode2,
  Highlighter,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Keyboard,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  MoreHorizontal,
  Pencil,
  Plus,
  Repeat2,
  Quote,
  Redo2,
  Replace,
  Sigma,
  Strikethrough,
  Trash2,
  Type,
  Undo2,
  Unlink,
} from "lucide-react";
import { assetUrl } from "./extensions";
import { loadCodeWrap, saveCodeWrap } from "@/lib/blockTools";
import { tr, type Lang } from "@/lib/i18n";
import {
  SLASH_ITEMS,
  filterSlashItems,
  slashAllowedInContext,
  slashGroupLabel,
  slashItemDesc,
  slashItemTitle,
  type SlashContext,
  type SlashItemDef,
} from "@/lib/slash";
import { splitFrontmatter } from "@/lib/markdown";
import { isSafeHref, normalizeLinkHref } from "@/lib/linkSafety";
import { linkClickOpens, linkRangeAt, openLinkHref, type LinkRange } from "./linkhover";
import { scanGuard } from "./guard";
import { insertPaste } from "./paste";
import {
  cellSelectionInfo,
  cellSelectionTsv,
  clearCellSelection,
} from "./tablesel";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import {
  addListItemAfter,
  alignTableColumn,
  blockMarkdown,
  canTurnInto,
  canTurnIntoBlocks,
  clearTableColumn,
  clearTableRow,
  currentBlock,
  currentListItem,
  deleteBlock,
  deleteListItem,
  duplicateBlock,
  duplicateTableColumn,
  duplicateTableRow,
  imageInBlock,
  insertParagraphAfter,
  moveBlock,
  tableAt,
  turnInto,
  turnIntoBlocks,
  type BlockRef,
  type TurnIntoId,
} from "./blockops";
import { completionAllowed, type EditorCtx } from "./extensions";
import { handleTabFallback } from "./keymap";
import {
  clearBlockSelection,
  deleteCapturedBlocks,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectedBlocks,
} from "./selection";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Button } from "../ui/button";
import { CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "../ui/command";
import { Input } from "../ui/input";
import { Separator } from "../ui/separator";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { MotionIn, SuggestionShell, TipButton, usePointerSelect } from "./official";
import { BodyPortal } from "../ui";
import { panelHeightFor, positionKeyboardBarNow, useKeyboardBar } from "@/lib/keyboardBar";

export type BlockMenuActions = {
  onSourceEdit: (block: BlockRef) => void;
  onConvertToPage: (block: BlockRef) => void;
  onMoveTo: (block: BlockRef) => void;
  onOrderedStart: (block: BlockRef) => void;
  onImageCaption: (pos: number, kind: "image" | "wikiEmbed", current: string, node: PMNode) => void;
  onReplaceImage: (pos: number, kind: "image" | "wikiEmbed", node: PMNode) => void;
};

const TURN_INTO: { id: TurnIntoId; zh: string; en: string }[] = [
  { id: "p", zh: "段落", en: "Paragraph" },
  { id: "h1", zh: "标题 1", en: "Heading 1" },
  { id: "h2", zh: "标题 2", en: "Heading 2" },
  { id: "h3", zh: "标题 3", en: "Heading 3" },
  { id: "h4", zh: "标题 4", en: "Heading 4" },
  { id: "h5", zh: "标题 5", en: "Heading 5" },
  { id: "h6", zh: "标题 6", en: "Heading 6" },
  { id: "ul", zh: "无序列表", en: "Bulleted list" },
  { id: "ol", zh: "有序列表", en: "Numbered list" },
  { id: "todo", zh: "待办", en: "To-do" },
  { id: "quote", zh: "引用", en: "Quote" },
  { id: "callout", zh: "Callout", en: "Callout" },
  { id: "code", zh: "代码块", en: "Code block" },
  { id: "math", zh: "公式", en: "Equation" },
  { id: "divider", zh: "分割线", en: "Divider" },
  { id: "table", zh: "表格", en: "Table" },
];

/** Resolves true only when the text actually reached the clipboard. */
async function copyText(text: string, ctx: EditorCtx): Promise<boolean> {
  if (!navigator.clipboard?.writeText) {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    ctx.onToast(tr(ctx.lang, "已复制", "Copied"), "success");
    return true;
  } catch {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
}

/** Batch turn-into with a skipped-count toast (never silent). */
function runTurnIntoBlocks(
  editor: Editor,
  blocks: BlockRef[],
  id: TurnIntoId,
  ctx: EditorCtx,
): void {
  const result = turnIntoBlocks(editor, blocks, id);
  if (!result) {
    ctx.onToast(
      tr(ctx.lang, "这些块无法转换为该类型", "These blocks cannot turn into that type"),
      "error",
    );
    return;
  }
  if (result.skipped > 0) {
    ctx.onToast(
      tr(
        ctx.lang,
        `已转换 ${result.converted} 个块，${result.skipped} 个无法转换已保留`,
        `Turned ${result.converted} blocks; ${result.skipped} could not convert and were kept`,
      ),
      "info",
    );
  }
}

/** Shared menu body; `variant` picks shadcn Dropdown vs Context primitives. */
export function BlockMenuItems({
  editor,
  block,
  ctx,
  actions,
  variant,
  atPos,
}: {
  editor: Editor;
  block: BlockRef;
  ctx: EditorCtx;
  actions: BlockMenuActions;
  variant: "dropdown" | "context";
  /** Doc pos the menu was opened at (right-click / long-press): table
   * row/col and list item derive from here, not the stale caret. */
  atPos?: number;
}) {
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const Sub = variant === "dropdown" ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = variant === "dropdown" ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const SubContent = variant === "dropdown" ? DropdownMenuSubContent : ContextMenuSubContent;
  const { selection } = editor.state;
  const rangeBlocks = selectedBlocks(editor);
  const inBlockRange = rangeBlocks.some((entry) => entry.pos === block.pos);
  const multiSelected = inBlockRange && rangeBlocks.length > 1;
  // A block-range selection is not a text selection: its copy/cut
  // payload is the block Markdown, not textBetween (which drops atoms).
  const hasSelection =
    !isNodeRangeSelection(selection) &&
    !selection.empty &&
    selection.from >= block.pos &&
    selection.to <= block.pos + block.node.nodeSize;
  // A cell rectangle copies as TSV (its textBetween has no tabs, so
  // pasting it back could not rebuild the grid).
  const cellTsv =
    block.node.type.name === "table" ? cellSelectionTsv(editor) : null;
  const selectedText = multiSelected
    ? rangeBlocks.map((entry) => blockMarkdown(editor, entry)).join("\n\n")
    : cellTsv !== null
      ? cellTsv
      : hasSelection
        ? editor.state.doc.textBetween(selection.from, selection.to, "\n")
        : null;
  const isList = ["bulletList", "orderedList", "taskList"].includes(block.node.type.name);

  if (multiSelected) {
    return (
      <>
        <Item
          onSelect={() => {
            // Cut must not delete before the copy is known to have
            // succeeded — a blocked clipboard would lose the content.
            const captured = [...rangeBlocks];
            void (async () => {
              if (!(await copyText(selectedText ?? "", ctx))) return;
              // Delete the captured blocks, not whatever selection is
              // active after the clipboard write resolves.
              if (!deleteCapturedBlocks(editor, captured)) {
                ctx.onToast(
                  tr(ctx.lang, "块已变化，未删除（已复制）", "Blocks changed; not deleted (copied)"),
                  "error",
                );
              }
            })();
          }}
        >
          {tr(ctx.lang, `剪切 ${rangeBlocks.length} 个块`, `Cut ${rangeBlocks.length} blocks`)}
        </Item>
        <Item onSelect={() => void copyText(selectedText ?? "", ctx)}>
          {tr(ctx.lang, `复制 ${rangeBlocks.length} 个块`, `Copy ${rangeBlocks.length} blocks`)}
        </Item>
        <Item onSelect={() => duplicateSelectedBlocks(editor)}>
          {tr(ctx.lang, "复制块", "Duplicate")}
        </Item>
        <Item onSelect={() => moveSelectedBlocks(editor, -1)}>
          {tr(ctx.lang, "上移块", "Move up")}
        </Item>
        <Item onSelect={() => moveSelectedBlocks(editor, 1)}>
          {tr(ctx.lang, "下移块", "Move down")}
        </Item>
        <Sep />
        <Sub>
          <SubTrigger>
            {tr(ctx.lang, `转换为（${rangeBlocks.length} 个块）`, `Turn into (${rangeBlocks.length} blocks)`)}
          </SubTrigger>
          <SubContent>
            {TURN_INTO.map((entry) => (
              <Item
                key={entry.id}
                disabled={!canTurnIntoBlocks(editor.schema, rangeBlocks, entry.id)}
                onSelect={() => runTurnIntoBlocks(editor, rangeBlocks, entry.id, ctx)}
              >
                {tr(ctx.lang, entry.zh, entry.en)}
              </Item>
            ))}
          </SubContent>
        </Sub>
        <Item className="text-destructive" onSelect={() => deleteSelectedBlocks(editor)}>
          {tr(ctx.lang, "删除选中块", "Delete selected blocks")}
        </Item>
      </>
    );
  }

  return (
    <>
      <Item
        onSelect={() => {
          // Cut must not delete before the copy is known to have
          // succeeded — a blocked clipboard would lose the content.
          void (async () => {
            if (selectedText !== null) {
              const { from, to } = selection;
              if (!(await copyText(selectedText, ctx))) return;
              const now = editor.state.selection;
              if (now.from === from && now.to === to) {
                // Cell rectangle: clear the cells, keep the grid.
                // Text: delete the range. Both revalidate against
                // the captured payload first.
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
            } else if (await copyText(blockMarkdown(editor, block), ctx)) {
              // deleteBlock revalidates the captured pos internally.
              deleteBlock(editor, block);
            }
          })();
        }}
      >
        {tr(ctx.lang, "剪切", "Cut")}
      </Item>
      <Item
        onSelect={() =>
          void copyText(selectedText ?? blockMarkdown(editor, block), ctx)
        }
      >
        {tr(ctx.lang, "复制", "Copy")}
      </Item>
      <Item
        onSelect={() => {
          if (!navigator.clipboard?.readText) {
            ctx.onToast(
              tr(ctx.lang, "无法读取剪贴板，请用 Cmd/Ctrl+V", "Clipboard read blocked; use Cmd/Ctrl+V"),
              "error",
            );
            return;
          }
          // Capture the drop point: the clipboard read is async, and
          // pasting into a moved selection or a different note would
          // land the text in the wrong place. Insertion itself honours
          // the context (code/math = plain text, cell = inline only)
          // via the same path as Cmd/Ctrl+V.
          const { from, to } = editor.state.selection;
          const notePath = ctx.notePath;
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (!text || editor.isDestroyed) return;
              const now = editor.state.selection;
              if (ctx.notePath !== notePath || now.from !== from || now.to !== to) {
                ctx.onToast(
                  tr(ctx.lang, "光标已移动，粘贴已取消", "Cursor moved; paste cancelled"),
                  "error",
                );
                return;
              }
              insertPaste(editor, text, undefined, { fromMenu: true });
            })
            .catch(() =>
              ctx.onToast(
                tr(ctx.lang, "无法读取剪贴板，请用 Cmd/Ctrl+V", "Clipboard read blocked; use Cmd/Ctrl+V"),
                "error",
              ),
            );
        }}
      >
        {tr(ctx.lang, "粘贴", "Paste")}
      </Item>
      <Sep />
      <Sub>
        <SubTrigger>{tr(ctx.lang, "转换为", "Turn into")}</SubTrigger>
        <SubContent>
          {TURN_INTO.map((entry) => (
            <Item
              key={entry.id}
              disabled={!canTurnInto(editor.schema, block.node, entry.id)}
              onSelect={() => turnInto(editor, block, entry.id)}
            >
              {tr(ctx.lang, entry.zh, entry.en)}
            </Item>
          ))}
        </SubContent>
      </Sub>
      <Item onSelect={() => actions.onConvertToPage(block)}>
        {tr(ctx.lang, "转换为页面", "Turn into page")}
      </Item>
      <Item onSelect={() => actions.onMoveTo(block)}>
        {tr(ctx.lang, "移动到…", "Move to…")}
      </Item>
      <Sep />
      <Item onSelect={() => insertParagraphAfter(editor, block)}>
        {tr(ctx.lang, "在下方插入块", "Insert block below")}
      </Item>
      <Item onSelect={() => moveBlock(editor, block, -1)}>{tr(ctx.lang, "上移块", "Move up")}</Item>
      <Item onSelect={() => moveBlock(editor, block, 1)}>{tr(ctx.lang, "下移块", "Move down")}</Item>
      <Item onSelect={() => duplicateBlock(editor, block)}>{tr(ctx.lang, "复制块", "Duplicate")}</Item>
      <Item onSelect={() => void copyText(blockMarkdown(editor, block), ctx)}>
        {tr(ctx.lang, "复制为 Markdown", "Copy as Markdown")}
      </Item>
      {block.node.type.name === "table" && (() => {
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
        return (
          <>
            <Sep />
            <Item onSelect={() => { selectCell(row, col); editor.chain().focus().addRowAfter().run(); }}>
              {tr(ctx.lang, "表格：在下方插入行", "Table: insert row below")}
            </Item>
            <Item onSelect={() => { selectCell(row, col); editor.chain().focus().addColumnAfter().run(); }}>
              {tr(ctx.lang, "表格：在右侧插入列", "Table: insert column right")}
            </Item>
            <Item onSelect={() => duplicateTableRow(editor, tableRef, row)}>{tr(ctx.lang, "表格：复制行", "Table: duplicate row")}</Item>
            <Item onSelect={() => duplicateTableColumn(editor, tableRef, col)}>{tr(ctx.lang, "表格：复制列", "Table: duplicate column")}</Item>
            <Item onSelect={() => clearTableRow(editor, tableRef, row)}>{tr(ctx.lang, "表格：清空行", "Table: clear row")}</Item>
            <Item onSelect={() => clearTableColumn(editor, tableRef, col)}>{tr(ctx.lang, "表格：清空列", "Table: clear column")}</Item>
            <Sub>
              <SubTrigger>{tr(ctx.lang, "表格：列对齐", "Table: column alignment")}</SubTrigger>
              <SubContent>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "left")}>{tr(ctx.lang, "左对齐", "Align left")}</Item>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "center")}>{tr(ctx.lang, "居中", "Align center")}</Item>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "right")}>{tr(ctx.lang, "右对齐", "Align right")}</Item>
              </SubContent>
            </Sub>
            <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteRow().run(); }}>
              {tr(ctx.lang, "表格：删除行", "Table: delete row")}
            </Item>
            <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteColumn().run(); }}>
              {tr(ctx.lang, "表格：删除列", "Table: delete column")}
            </Item>
          </>
        );
      })()}
      {block.node.type.name === "codeBlock" && (
        <>
          <Sep />
          <Item onSelect={() => void copyText(block.node.textContent, ctx)}>
            {tr(ctx.lang, "代码：复制代码", "Code: copy code")}
          </Item>
          <Item onSelect={() => { saveCodeWrap(!loadCodeWrap()); ctx.onToast(tr(ctx.lang, "换行偏好已切换（重新打开生效）", "Wrap preference toggled (applies on reopen)")); }}>
            {tr(ctx.lang, "代码：切换自动换行", "Code: toggle wrap")}
          </Item>
          <Sub>
            <SubTrigger>{tr(ctx.lang, "代码：语言", "Code: language")}</SubTrigger>
            <SubContent>
              {["text", "bash", "javascript", "typescript", "python", "rust", "go", "java", "json", "markdown", "mermaid", "sql", "yaml"].map((langId) => (
                <Item
                  key={langId}
                  onSelect={() =>
                    editor.view.dispatch(
                      editor.state.tr.setNodeMarkup(block.pos, undefined, {
                        ...block.node.attrs,
                        language: langId === "text" ? "" : langId,
                      }),
                    )
                  }
                >
                  {langId}
                </Item>
              ))}
            </SubContent>
          </Sub>
        </>
      )}
      {(() => {
        const image = imageInBlock(block);
        if (!image) return null;
        if (
          image.kind === "wikiEmbed" &&
          !/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(String(image.node.attrs.target ?? ""))
        ) return null;
        const src = String(image.kind === "image" ? image.node.attrs.src ?? "" : image.node.attrs.target ?? "");
        const caption = String(image.kind === "image" ? image.node.attrs.alt ?? "" : image.node.attrs.caption ?? "");
        return (
          <>
            <Sep />
            <Item onSelect={() => actions.onImageCaption(image.pos, image.kind, caption, image.node)}>
              {tr(ctx.lang, "图片：图注", "Image: caption")}
            </Item>
            <Item onSelect={() => actions.onReplaceImage(image.pos, image.kind, image.node)}>
              {tr(ctx.lang, "图片：替换", "Image: replace")}
            </Item>
            <Item onSelect={() => {
              const a = document.createElement("a");
              a.href = assetUrl(src, ctx); a.download = ""; a.click();
            }}>
              {tr(ctx.lang, "图片：下载", "Image: download")}
            </Item>
            <Item onSelect={() => window.open(assetUrl(src, ctx), "_blank", "noopener,noreferrer")}>
              {tr(ctx.lang, "图片：全屏", "Image: full screen")}
            </Item>
            <Item onSelect={() =>
              editor.view.dispatch(
                editor.state.tr.setNodeMarkup(image.pos, undefined, { ...image.node.attrs, width: null, height: null }),
              )
            }>
              {tr(ctx.lang, "图片：恢复原始宽度", "Image: reset width")}
            </Item>
          </>
        );
      })()}
      {isList && (() => {
        // The item the menu was opened on: right-clicked item first,
        // then the caret's item in this list, then the first item.
        // (Previously every entry acted on the caret's item, so
        // right-clicking another item deleted/edited the wrong one.)
        const atItem = atPos !== undefined ? currentListItem(editor, atPos) : null;
        const caretItem = currentListItem(editor);
        const item =
          atItem && atItem.listPos === block.pos
            ? atItem
            : caretItem && caretItem.listPos === block.pos
              ? caretItem
              : currentListItem(editor, block.pos + 2);
        const itemType = block.node.type.name === "taskList" ? "taskItem" : "listItem";
        const focusItem = () => {
          if (item) editor.chain().focus().setTextSelection(item.pos + 2).run();
        };
        return (
          <>
            <Sep />
            <Item onSelect={() => { if (item) addListItemAfter(editor, item); }}>
              {tr(ctx.lang, "添加列表项", "Add list item")}
            </Item>
            <Item
              className="text-destructive"
              onSelect={() => { if (item) deleteListItem(editor, item); }}
            >
              {tr(ctx.lang, "删除当前列表项", "Delete current list item")}
            </Item>
            {block.node.type.name === "orderedList" && (
              <Item onSelect={() => actions.onOrderedStart(block)}>
                {tr(ctx.lang, "有序列表起始编号…", "Ordered list start number…")}
              </Item>
            )}
            <Item onSelect={() => { focusItem(); editor.chain().focus().sinkListItem(itemType).run(); }}>
              {tr(ctx.lang, "缩进列表项", "Indent item")}
            </Item>
            <Item onSelect={() => { focusItem(); editor.chain().focus().liftListItem(itemType).run(); }}>
              {tr(ctx.lang, "取消缩进", "Outdent item")}
            </Item>
          </>
        );
      })()}
      <Sep />
      <Item onSelect={() => actions.onSourceEdit(block)}>
        {tr(ctx.lang, "源码编辑此块", "Edit block source")}
      </Item>
      <Item
        className="text-destructive"
        onSelect={() => deleteBlock(editor, block)}
      >
        {tr(ctx.lang, "删除", "Delete")}
      </Item>
    </>
  );
}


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
 * toolbar): the grip click only selects, operations live here.
 * Turn-into (single block), duplicate and delete act directly; the
 * full block menu (cut/copy/paste, move, source, table/code/image
 * entries) stays reachable under More, reusing BlockMenuItems so no
 * menu function is lost in the grip-click change. Overlay only —
 * absolute inside the wrap, never changes block layout.
 */
export function BlockSelectionToolbar({
  editor,
  ctx,
  actions,
  wrapRef,
}: {
  editor: Editor;
  ctx: EditorCtx;
  actions: BlockMenuActions;
  wrapRef: { current: HTMLDivElement | null };
}) {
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
  const left = Math.max(0, Math.min(firstRect.left - wrapRect.left, wrapRect.width - 280));
  const single = blocks.length === 1 ? blocks[0] : null;
  const keepSelection = (event: React.MouseEvent) => event.preventDefault();
  return (
    <div
      className="mica-block-selection-toolbar"
      role="toolbar"
      aria-label={tr(ctx.lang, "块操作", "Block actions")}
      style={{ top, left }}
    >
      {blocks.length > 1 && (
        <span className="mica-block-selection-count">
          {tr(ctx.lang, `${blocks.length} 个块`, `${blocks.length} blocks`)}
        </span>
      )}
      {blocks.length >= 1 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2"
              aria-label={tr(ctx.lang, "转换为", "Turn into")}
              onMouseDown={keepSelection}
            >
              <Repeat2 className="size-4" />
              {tr(ctx.lang, "转换", "Turn into")}
            </Button>
          </DropdownMenuTrigger>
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
                    : runTurnIntoBlocks(editor, blocks, entry.id, ctx)
                }
              >
                {tr(ctx.lang, entry.zh, entry.en)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 gap-1 px-2"
        aria-label={tr(ctx.lang, "复制块", "Duplicate block")}
        onMouseDown={keepSelection}
        onClick={() => duplicateSelectedBlocks(editor)}
      >
        <Copy className="size-4" />
        {tr(ctx.lang, "复制", "Duplicate")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 gap-1 px-2 text-destructive"
        aria-label={tr(ctx.lang, "删除块", "Delete block")}
        onMouseDown={keepSelection}
        onClick={() => deleteSelectedBlocks(editor)}
      >
        <Trash2 className="size-4" />
        {tr(ctx.lang, "删除", "Delete")}
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-8 w-8"
            aria-label={tr(ctx.lang, "更多块操作", "More block actions")}
            onMouseDown={keepSelection}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom" className="mica-block-sheet">
          <BlockMenuItems
            editor={editor}
            block={blocks[0]}
            ctx={ctx}
            actions={actions}
            variant="dropdown"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// ---------------------------------------------------------- selection menu
/**
 * True when the selection contains an inline atom that cannot carry
 * marks (wiki link/embed, image, inline math). Applying bold/link/etc.
 * across one serialises to a wrapper the atom drops (`**[[Note]]**`),
 * so those actions are disabled while such a selection is active.
 */
export function selectionContainsAtom(editor: Editor): boolean {
  const { from, to } = editor.state.selection;
  const { doc } = editor.state;
  if (from === to) return false;
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (["wikiLink", "wikiEmbed", "image", "inlineMath"].includes(node.type.name)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Replication doc §5.1: only where inline marks can land. Shared by
 * the desktop bubble menu and the mobile keyboard toolbar (which
 * carries the same actions on phones, §13), so both apply the same
 * range rules: no code block / math, no cross-block, no node
 * (atom) selection.
 */
export function selectionAllowsInlineFormat(state: EditorState): boolean {
  const { selection, doc } = state;
  if (selection.empty) return false;
  if (selection instanceof NodeSelection) return false;
  const $from = doc.resolve(selection.from);
  const $to = doc.resolve(selection.to);
  for (const $pos of [$from, $to]) {
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      const name = $pos.node(depth).type.name;
      if (name === "codeBlock" || name === "inlineMath" || name === "blockMath") {
        return false;
      }
    }
  }
  // Cross-block selections get no inline menu (block selection handles them).
  if ($from.parent !== $to.parent) return false;
  if (!$from.parent.isTextblock) return false;
  return true;
}

export type MobileBarMode = "main" | "aa" | "context" | "table";
export type SelectionContextKind = "code" | "math" | "blocks" | null;

/**
 * Why a non-collapsed selection cannot carry inline marks, for the
 * mobile bar's context tools: code/math selections get their own
 * tools instead of the Aa format sub-bar (same §5.1 range rules as
 * selectionAllowsInlineFormat); anything else non-collapsed is a
 * cross-block / node selection.
 */
export function selectionContextKind(state: EditorState): SelectionContextKind {
  const { selection, doc } = state;
  if (selection.empty) return null;
  if (selection instanceof NodeSelection) {
    const name = selection.node.type.name;
    if (name === "codeBlock") return "code";
    if (name === "blockMath" || name === "inlineMath") return "math";
    return "blocks";
  }
  for (const pos of [selection.from, selection.to]) {
    const $pos = doc.resolve(pos);
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      const name = $pos.node(depth).type.name;
      if (name === "codeBlock") return "code";
      if (name === "inlineMath" || name === "blockMath") return "math";
    }
  }
  return "blocks";
}

/**
 * Which sub-bar the mobile keyboard toolbar shows (AFFiNE
 * keyboard-toolbar autoShow): a non-collapsed selection that can
 * carry marks switches to the Aa format sub-bar, collapsing the
 * selection restores the main bar; code/math/cross-block
 * selections show context tools, never inline format. A table
 * cell with a collapsed caret keeps the table bar; a markable
 * selection inside a cell is Aa (table actions still lead it).
 */
export function mobileBarMode(state: EditorState, inTable: boolean): MobileBarMode {
  if (selectionAllowsInlineFormat(state)) return "aa";
  // A cell rectangle is table editing, not a cross-block selection:
  // the context bar's duplicate/delete would act on the whole table.
  if (cellSelectionInfo(state)) return "table";
  if (!state.selection.empty) return "context";
  return inTable ? "table" : "main";
}

/** Phones in either orientation: portrait by width, landscape by
 *  short height + coarse pointer (a landscape phone is wider than
 *  the 767px breakpoint but still edits with an on-screen keyboard;
 *  a short desktop window has a fine pointer and keeps the bubble).
 *  Must match the .mica-mobile-toolbar media query in tiptap.scss. */
export const MOBILE_TOOLBAR_QUERY =
  "(max-width: 767px), (max-height: 500px) and (pointer: coarse)";

export function selectionMenuShouldShow(editor: Editor): boolean {
  // On phones the selection actions live in the bottom MobileToolbar
  // (replication doc §13); showing the bubble too would duplicate
  // the toolbar over the text.
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.(MOBILE_TOOLBAR_QUERY).matches
  ) {
    return false;
  }
  // Focus inside the toolbar's own link input still counts: the editor
  // blurs when the input takes focus, but the menu must stay open.
  const inToolbar =
    typeof document !== "undefined" &&
    Boolean(document.activeElement?.closest?.(".mica-sel-toolbar"));
  if (!editor.isFocused && !inToolbar) return false;
  return selectionAllowsInlineFormat(editor.state);
}

/** Wiki-link matches for a link-editor query (shared desktop/mobile). */
export function wikiLinkMatches(ctx: EditorCtx, query: string) {
  const stemCounts = new Map<string, number>();
  for (const note of ctx.allNotes) {
    const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  return ctx.allNotes
    .filter((note) => {
      const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
      return !query || stem.toLowerCase().includes(query.toLowerCase()) || note.title.toLowerCase().includes(query.toLowerCase());
    })
    .slice(0, 5)
    .map((note) => {
      const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
      const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
      // Same-stem notes need the full path as target, not the stem.
      return { note, stem, target: ambiguous ? note.path.replace(/\.md$/i, "") : stem };
    });
}

export function SelectionToolbar({ editor, ctx }: { editor: Editor; ctx: EditorCtx }) {
  const [linkMode, setLinkMode] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const linkSelectionRef = useRef<string | null>(null);
  // Subscribe to editor state so active marks / selection / focus are
  // never stale render-time reads.
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => ({
      focused: ed.isFocused,
      from: ed.state.selection.from,
      to: ed.state.selection.to,
      empty: ed.state.selection.empty,
      code: ed.isActive("code"),
      bold: ed.isActive("bold"),
      italic: ed.isActive("italic"),
      strike: ed.isActive("strike"),
      highlight: ed.isActive("highlight"),
      link: ed.isActive("link"),
      linkHref: String(ed.getAttributes("link").href ?? ""),
      hasAtom: selectionContainsAtom(ed),
      tableCell: (() => { const t = tableAt(ed); return t ? `${t.row}:${t.col}` : ""; })(),
    }),
  });
  const selectionKey = state ? `${state.from}:${state.to}` : "";
  useEffect(() => {
    // Link mode belongs to the selection it was opened for: any other
    // selection, an empty selection, or losing focus closes it instead
    // of applying the URL to whatever is selected now.
    if (!linkMode) return;
    const inToolbar = Boolean(document.activeElement?.closest?.(".mica-sel-toolbar"));
    if (
      !state ||
      state.empty ||
      (!state.focused && !inToolbar) ||
      linkSelectionRef.current !== selectionKey
    ) {
      setLinkMode(false);
      setLinkUrl("");
      linkSelectionRef.current = null;
    }
  }, [linkMode, selectionKey, state]);
  const inCode = state?.code ?? false;
  // Nudge away from the table handles: in the first row the bubble
  // would cover the column handle, in the first column the row one.
  const [tableRow, tableCol] = (state?.tableCell ?? "").split(":").map(Number);
  const toolbarShift =
    state?.tableCell
      ? `translate(${tableCol === 0 ? 16 : 0}px, ${tableRow === 0 ? -16 : 0}px)`
      : undefined;
  const hasAtom = state?.hasAtom ?? false;
  const toggle = (
    value: string,
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
  ) => (
    <Tooltip key={value}>
      <TooltipTrigger asChild>
        <ToggleGroupItem
          value={value}
          disabled={hasAtom}
          aria-label={label}
          className="size-8 min-w-8 px-0 transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
        >
          {icon}
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {hasAtom
          ? tr(ctx.lang, "选区含双链/图片等，格式无法保留", "Selection contains a link/image; formatting would be lost")
          : label}
      </TooltipContent>
    </Tooltip>
  );
  const active = [
    state?.bold && "bold",
    state?.italic && "italic",
    state?.strike && "strike",
    state?.highlight && "highlight",
    inCode && "code",
    state?.link && "link",
  ].filter(Boolean) as string[];

  if (linkMode) {
    const wikiMatches = wikiLinkMatches(ctx, linkUrl);
    return (
      <MotionIn>
        <div className="mica-sel-toolbar" role="toolbar" style={{ transform: toolbarShift }}>
          <Input
            autoFocus
            value={linkUrl}
            className="h-8 w-52"
            placeholder={tr(ctx.lang, "链接 URL 或笔记名", "URL or note name")}
            aria-label={tr(ctx.lang, "链接", "Link")}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const href = normalizeLinkHref(linkUrl);
                if (href) {
                  editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
                  setLinkMode(false);
                } else if (linkUrl.trim()) {
                  // Dangerous/unsupported scheme (javascript:, data:,
                  // ...): keep the input open, write nothing.
                  ctx.onToast(
                    tr(ctx.lang, "不支持的链接协议", "Unsupported link scheme"),
                    "error",
                  );
                } else {
                  setLinkMode(false);
                }
              } else if (event.key === "Escape") {
                setLinkMode(false);
              }
              // preventDefault matters: applying refocuses the editor
              // synchronously, so an unprevented Enter would then
              // split the paragraph and delete the linked selection.
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          {state?.link && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="transition-transform motion-safe:active:scale-95"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                setLinkMode(false);
              }}
            >
              {tr(ctx.lang, "移除链接", "Remove link")}
            </Button>
          )}
          {wikiMatches.length > 0 && <Separator orientation="vertical" className="h-5" />}
          {wikiMatches.map(({ note, stem, target }) => (
            <Button
              key={note.path}
              type="button"
              variant="ghost"
              size="xs"
              className="text-primary transition-transform motion-safe:active:scale-95"
              title={note.path}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const { from, to } = editor.state.selection;
                const label = editor.state.doc.textBetween(from, to);
                editor
                  .chain()
                  .focus()
                  .deleteRange({ from, to })
                  .insertContent({
                    type: "wikiLink",
                    attrs: { target, heading: null, alias: label && label !== stem ? label : null },
                  })
                  .run();
                setLinkMode(false);
              }}
            >
              [[{target}]]
            </Button>
          ))}
        </div>
      </MotionIn>
    );
  }
  return (
    <MotionIn>
      <div className="mica-sel-toolbar" role="toolbar" style={{ transform: toolbarShift }} aria-label={tr(ctx.lang, "行内格式", "Inline format")}>
        <ToggleGroup
          type="multiple"
          value={active}
          onValueChange={() => undefined}
          spacing={2}
          aria-label={tr(ctx.lang, "行内格式", "Inline format")}
        >
          {!inCode && toggle("bold", tr(ctx.lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />)}
          {!inCode && toggle("italic", tr(ctx.lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />)}
          {!inCode && toggle("strike", tr(ctx.lang, "删除线", "Strikethrough"), () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />)}
          {!inCode && toggle("highlight", tr(ctx.lang, "高亮", "Highlight"), () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />)}
          {toggle("code", tr(ctx.lang, "行内代码", "Inline code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />)}
          {!inCode && toggle("link", tr(ctx.lang, "链接 (Cmd/Ctrl+K)", "Link (Cmd/Ctrl+K)"), () => {
            linkSelectionRef.current = selectionKey;
            setLinkUrl(state?.linkHref ?? "");
            setLinkMode(true);
          }, <LinkIcon className="size-4" />)}
        </ToggleGroup>
        {!inCode && (
          <>
            <Separator orientation="vertical" className="h-5" />
            {state?.link && (
              <TipButton
                label={tr(ctx.lang, "移除链接", "Remove link")}
                className="size-8 transition-transform motion-safe:active:scale-90"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
              >
                <Unlink className="size-4" />
              </TipButton>
            )}
            <TipButton
              disabled={hasAtom}
              label={tr(ctx.lang, "行内公式", "Inline math")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const { from, to } = editor.state.selection;
                const latex = editor.state.doc.textBetween(from, to) || "x^2";
                editor.chain().focus().deleteRange({ from, to })
                  .insertContent({ type: "inlineMath", attrs: { latex } }).run();
              }}
            >
              <Sigma className="size-4" />
            </TipButton>
            <TipButton
              disabled={hasAtom}
              label={tr(ctx.lang, "清除格式", "Clear format")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor.chain().focus().unsetAllMarks().run()}
            >
              <Eraser className="size-4" />
            </TipButton>
          </>
        )}
      </div>
    </MotionIn>
  );
}

// ------------------------------------------------------------------- slash
type SlashEntry =
  | { item: SlashItemDef }
  | { action: "duplicate" | "delete"; zh: string; en: string }
  | { turn: TurnIntoId; zh: string; en: string }
  | { insert: "toc" | "toggle" | "linkCard" | "file" | "upload"; zh: string; en: string }
  | { template: string; zh: string; en: string };

/** Innermost structural context at a position, for slash filtering. */
export function slashContextAt(editor: Editor, pos: number): SlashContext {
  const $pos = editor.state.doc.resolve(pos);
  let context: SlashContext = "top";
  for (let depth = 1; depth <= $pos.depth; depth += 1) {
    const name = $pos.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") return "cell";
    if (name === "listItem" || name === "taskItem") context = "list";
    else if (name === "callout" && context === "top") context = "callout";
    else if (name === "blockquote" && context === "top") context = "quote";
  }
  return context;
}

function slashEntryId(entry: SlashEntry): string {
  if ("item" in entry) return entry.item.id;
  if ("turn" in entry) return "turn";
  if ("template" in entry) return "template";
  if ("action" in entry) return "action";
  return entry.insert;
}

/**
 * Slash-menu upload entry: pick files, upload them, and embed the
 * stored paths at the slash range. The range is mapped through
 * every transaction while the upload is in flight (typing meanwhile
 * must not move the landing spot into another block), and a note
 * switch aborts the insert instead of embedding into the new note.
 * Cancelling the picker leaves the slash text untouched.
 */
function runSlashUpload(
  editor: Editor,
  range: { from: number; to: number },
  ctxRef: { current: EditorCtx },
) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute(
    "aria-label",
    tr(ctxRef.current.lang, "上传附件", "Upload attachment"),
  );
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    const notePath = ctxRef.current.notePath;
    let anchor = { ...range };
    const mapAnchor = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
      anchor = {
        from: transaction.mapping.map(anchor.from),
        to: transaction.mapping.map(anchor.to),
      };
    };
    editor.on("transaction", mapAnchor);
    void ctxRef.current
      .uploadFiles(files)
      .then((paths) => {
        if (paths.length === 0) return;
        if (editor.isDestroyed || ctxRef.current.notePath !== notePath) {
          ctxRef.current.onToast(
            tr(
              ctxRef.current.lang,
              "已切换笔记，上传的文件未插入（可在附件中查看）",
              "Note changed; uploaded file was not inserted (see Attachments)",
            ),
            "error",
          );
          return;
        }
        const content = paths.map((path) => ({
          type: "wikiEmbed",
          attrs: { target: path, heading: null, alias: null, caption: "", width: null, height: null },
        }));
        editor
          .chain()
          .focus()
          .deleteRange(anchor)
          .insertContent(content)
          .run();
      })
      .catch((err: unknown) =>
        ctxRef.current.onToast(
          err instanceof Error ? err.message : "Upload failed",
          "error",
        ),
      )
      .finally(() => editor.off("transaction", mapAnchor));
  };
  input.click();
}

function runSlash(
  editor: Editor,
  range: { from: number; to: number },
  entry: SlashEntry,
  ctxRef: { current: EditorCtx },
) {
  const ctx = ctxRef.current;
  // Defence in depth: items are filtered by context, but a stale menu
  // must never insert a block the drop context cannot hold.
  if (!slashAllowedInContext(slashEntryId(entry), slashContextAt(editor, range.from))) {
    ctx.onToast(
      tr(ctx.lang, "此处不能插入该块", "That block cannot be inserted here"),
      "error",
    );
    return;
  }
  const chain = editor.chain().focus().deleteRange(range);
  if ("turn" in entry) {
    chain.run();
    const block = currentBlock(editor);
    if (block) turnInto(editor, block, entry.turn);
    return;
  }
  if ("insert" in entry) {
    if (entry.insert === "toc") chain.insertContent({ type: "tocBlock" }).run();
    else if (entry.insert === "toggle") {
      // A Toggle heading folds the blocks below it (view state only;
      // the file keeps a plain heading + blocks). Guarantee at least
      // one child block so the fold triangle exists immediately, then
      // put the cursor back on the title for editing. The heading
      // starts empty: a prefilled "Toggle 标题" landed in the file
      // whenever the user clicked away without typing.
      chain.setHeading({ level: 2 }).run();
      const heading = currentBlock(editor);
      if (heading) {
        const after = heading.pos + heading.node.nodeSize;
        const next = editor.state.doc.nodeAt(after);
        const nextIsPeerHeading =
          next?.type.name === "heading" && Number(next.attrs.level ?? 1) <= 2;
        if (!next || nextIsPeerHeading) {
          editor.view.dispatch(
            editor.state.tr.insert(after, editor.schema.nodes.paragraph.create()),
          );
        }
        editor.chain().focus().setTextSelection(heading.pos + 1).run();
      }
    }
    else if (entry.insert === "linkCard") {
      // Empty URL: the card opens in edit mode and serialises to
      // nothing until a real URL is entered, instead of writing a
      // placeholder example.com link into the note.
      chain.insertContent({ type: "linkCard", attrs: { url: "", title: "", bare: true } }).run();
    }
    else if (entry.insert === "upload") {
      runSlashUpload(editor, range, ctxRef);
    }    else chain.insertContent("![[").run();
    return;
  }
  if ("template" in entry) {
    // The load is async: keep the slash text in place until it lands,
    // then re-verify the note, the caret, and the slash range itself
    // before inserting. Frontmatter (YAML/TOML/JSON) is stripped with
    // the shared splitter, and guard constructs block the insert
    // instead of being mangled by the block editor.
    const notePath = ctx.notePath;
    const expectedText = editor.state.doc.textBetween(range.from, range.to);
    void ctx.loadTemplateContent(entry.template).then((content) => {
      const nowCtx = ctxRef.current;
      if (content === null) {
        nowCtx.onToast(tr(nowCtx.lang, "模板读取失败", "Template failed to load"), "error");
        return;
      }
      const selection = editor.state.selection;
      const rangeIntact =
        !editor.isDestroyed &&
        range.to <= editor.state.doc.content.size &&
        editor.state.doc.textBetween(range.from, range.to) === expectedText &&
        selection.from >= range.from &&
        selection.to <= range.to;
      if (nowCtx.notePath !== notePath || !rangeIntact) {
        nowCtx.onToast(
          tr(nowCtx.lang, "光标已移动，模板未插入", "Cursor moved; template not inserted"),
          "error",
        );
        return;
      }
      const split = splitFrontmatter(content);
      const body = split.body.trim();
      const guardHits = split.malformed
        ? [{ zh: "无法解析的 Frontmatter", en: "unparseable frontmatter" }]
        : scanGuard(body);
      if (guardHits.length > 0) {
        nowCtx.onToast(
          tr(
            nowCtx.lang,
            `模板含块编辑会损坏的构造（${guardHits.map((hit) => hit.zh).join("、")}），未插入`,
            `Template contains constructs block editing would corrupt (${guardHits.map((hit) => hit.en).join(", ")}); not inserted`,
          ),
          "error",
        );
        return;
      }
      if (!body) {
        nowCtx.onToast(tr(nowCtx.lang, "模板为空，未插入", "Template is empty; not inserted"), "info");
        return;
      }
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent(body, { contentType: "markdown" })
        .run();
    });
    return;
  }
  if ("action" in entry) {
    chain.run();
    const block = currentBlock(editor);
    if (!block) return;
    if (entry.action === "duplicate") duplicateBlock(editor, block);
    else deleteBlock(editor, block);
    return;
  }
  switch (entry.item.id) {
    case "h1": chain.setHeading({ level: 1 }).run(); break;
    case "h2": chain.setHeading({ level: 2 }).run(); break;
    case "h3": chain.setHeading({ level: 3 }).run(); break;
    case "h4": chain.setHeading({ level: 4 }).run(); break;
    case "h5": chain.setHeading({ level: 5 }).run(); break;
    case "h6": chain.setHeading({ level: 6 }).run(); break;
    case "p": chain.setParagraph().run(); break;
    case "quote": chain.setBlockquote().run(); break;
    case "divider": chain.setHorizontalRule().run(); break;
    case "ul": chain.toggleBulletList().run(); break;
    case "ol": chain.toggleOrderedList().run(); break;
    case "todo": chain.toggleTaskList().run(); break;
    case "table": chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
    case "code": chain.setCodeBlock().run(); break;
    case "mermaid": chain.setCodeBlock({ language: "mermaid" }).insertContent("graph LR\n  A --> B").run(); break;
    case "math": chain.insertContent({ type: "blockMath", attrs: { latex: "E = mc^2" } }).run(); break;
    case "callout": {
      chain.run();
      const block = currentBlock(editor);
      if (block) turnInto(editor, block, "callout");
      break;
    }
    case "wikilink": chain.insertContent("[[").run(); break;
    case "attachment": chain.insertContent("![[").run(); break;
    case "tag": chain.insertContent("#").run(); break;
    default: chain.run();
  }
  void ctx;
}

const SlashList = forwardRef<
  { onKeyDown: (event: KeyboardEvent) => boolean },
  {
    items: SlashEntry[];
    command: (entry: SlashEntry) => void;
    dismiss: () => void;
    lang: Lang;
  }
>(function SlashList({ items, command, dismiss, lang }, ref) {
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (!items.length) return false;
      if (event.key === "ArrowDown") { setSelected((v) => (v + 1) % items.length); return true; }
      if (event.key === "ArrowUp") { setSelected((v) => (v - 1 + items.length) % items.length); return true; }
      if ((event.key === "Enter" || event.key === "Tab") && items[selected]) { command(items[selected]); return true; }
      return false;
    },
  }));
  const keyOf = (entry: SlashEntry) =>
    "item" in entry
      ? entry.item.id
      : "turn" in entry
        ? `turn-${entry.turn}`
        : "template" in entry
          ? `tpl-${entry.template}`
          : "insert" in entry
            ? `ins-${entry.insert}`
            : `action-${entry.action}`;
  const { select, pointerHandlers } = usePointerSelect(command, keyOf);
  // Render in the ranked order, repeating a heading when the group
  // changes: bucketing by group moved lower-ranked basic items above
  // the selected best match ("/tab" highlighted Table but showed
  // Quote first).
  const groups: { id: string; heading: string; entries: { entry: SlashEntry; index: number }[] }[] = [];
  const groupOf = (entry: SlashEntry): SlashItemDef["group"] => {
    if ("item" in entry) return entry.item.group;
    if ("turn" in entry || "action" in entry) return "basic";
    if ("template" in entry) return "insert";
    return entry.insert === "toc" || entry.insert === "toggle" ? "extended" : "insert";
  };
  items.forEach((entry, index) => {
    const group = groupOf(entry);
    let bucket = groups[groups.length - 1]?.id === group ? groups[groups.length - 1] : undefined;
    if (!bucket) {
      bucket = { id: group, heading: slashGroupLabel(group, lang), entries: [] };
      groups.push(bucket);
    }
    bucket.entries.push({ entry, index });
  });
  return (
    <SuggestionShell
      label={tr(lang, "插入块", "Insert block")}
      onDismiss={dismiss}
      value={items[selected] ? keyOf(items[selected]) : ""}
      onValueChange={(value) => {
        const index = items.findIndex((entry) => keyOf(entry) === value);
        if (index >= 0) setSelected(index);
      }}
      className="mica-slash-popover"
    >
      <CommandList className="max-h-[340px]">
        <CommandEmpty>{tr(lang, "没有匹配的块", "No matching blocks")}</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup key={`${group.id}-${group.entries[0]?.index ?? 0}`} heading={group.heading}>
            {group.entries.map(({ entry, index }) => {
              const label = "item" in entry ? slashItemTitle(entry.item, lang) : tr(lang, entry.zh, entry.en);
              const desc = "item" in entry ? slashItemDesc(entry.item, lang) : "";
              const md =
                "item" in entry
                  ? entry.item.md
                  : "turn" in entry
                    ? "/turn"
                    : "insert" in entry && entry.insert === "toc"
                      ? "[[toc]]"
                      : "";
              return (
                <CommandItem
                  key={keyOf(entry)}
                  value={keyOf(entry)}
                  onMouseEnter={() => setSelected(index)}
                  onSelect={() => select(entry)}
                  {...pointerHandlers(entry)}
                  onPointerDown={(event) => {
                    setSelected(index);
                    pointerHandlers(entry).onPointerDown(event);
                  }}
                  className="transition-colors"
                >
                  <span className="mica-slash-main">
                    <span>{label}</span>
                    {desc && <span className="mica-slash-desc">{desc}</span>}
                  </span>
                  {md && <CommandShortcut className="mono">{md}</CommandShortcut>}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
    </SuggestionShell>
  );
});

export function makeSlash(ctxRef: { current: EditorCtx }) {
  return Extension.create({
    name: "micaSlash",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      let renderer: ReactRenderer<{ onKeyDown: (event: KeyboardEvent) => boolean }> | null = null;
      let unmount: (() => void) | null = null;
      const slashKey = new PluginKey("micaSlash");
      return [
        Suggestion<SlashEntry, SlashEntry>({
          editor,
          char: "/",
          pluginKey: slashKey,
          // The menu is a Radix portal outside the mounted anchor
          // element, so the plugin's outside check would dismiss on
          // a tap on the menu itself; SuggestionShell dismisses
          // against the real popover element instead.
          dismissOnOutsideClick: false,
          startOfLine: true,
          allowSpaces: false,
          shouldShow: ({ editor: ed, range }) => completionAllowed(ed, range.from, "slash"),
          items: ({ query, editor: ed }) => {
            const ctx = ctxRef.current;
            const context = slashContextAt(ed, ed.state.selection.from);
            const allowed = (id: string) => slashAllowedInContext(id, context);
            const items: SlashEntry[] = filterSlashItems(query, ctx.lang)
              .filter((item) => allowed(item.id))
              .map((item) => ({ item }));
            const q = query.toLowerCase();
            const match = (...words: string[]) => !q || words.some((w) => w.toLowerCase().includes(q) || q.includes(w.toLowerCase()));
            if (allowed("action") && match("duplicate", "复制")) items.push({ action: "duplicate", zh: "复制当前块", en: "Duplicate block" });
            if (allowed("action") && match("delete", "删除")) items.push({ action: "delete", zh: "删除当前块", en: "Delete block" });
            if (allowed("toc") && match("toc", "目录", "table of contents")) items.push({ insert: "toc", zh: "目录 (TOC)", en: "Table of contents" });
            if (allowed("toggle") && match("toggle", "折叠")) items.push({ insert: "toggle", zh: "Toggle 折叠标题", en: "Toggle heading" });
            if (allowed("linkCard") && match("link", "链接卡片", "bookmark", "书签")) items.push({ insert: "linkCard", zh: "链接卡片", en: "Link card" });
            if (allowed("file") && match("file", "文件")) items.push({ insert: "file", zh: "文件块", en: "File block" });
            if (allowed("upload") && match("upload", "上传", "attachment", "附件", "image", "图片")) items.push({ insert: "upload", zh: "上传附件", en: "Upload attachment" });
            if (allowed("turn") && q && match("turn", "转换为", "convert")) {
              for (const entry of TURN_INTO) {
                items.push({ turn: entry.id, zh: `转换为${entry.zh}`, en: `Turn into ${entry.en}` });
              }
            }
            for (const tpl of ctx.templates) {
              if (allowed("template") && q && match("template", "模板", tpl.name)) {
                items.push({ template: tpl.name, zh: `插入模板：${tpl.name}`, en: `Insert template: ${tpl.name}` });
              }
            }
            return items;
          },
          command: ({ editor: ed, range, props }) => runSlash(ed, range, props, ctxRef),
          render: () => ({
            onStart(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer = new ReactRenderer(SlashList, {
                props: {
                  items: props.items,
                  command: props.command,
                  dismiss: () => exitSuggestion(props.editor.view, slashKey),
                  lang: ctxRef.current.lang,
                },
                editor: props.editor,
              });
              unmount = props.mount?.(renderer.element as HTMLElement) ?? null;
            },
            onUpdate(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer?.updateProps({
                items: props.items,
                command: props.command,
                dismiss: () => exitSuggestion(props.editor.view, slashKey),
                lang: ctxRef.current.lang,
              });
            },
            onKeyDown({ event }) {
              if (event.key === "Escape") return true;
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit() {
              unmount?.();
              renderer?.destroy();
              renderer = null;
              unmount = null;
            },
          }),
        }),
      ];
    },
  });
}

// ------------------------------------------------------------- mobile bar
/** Symbols offered next to the inline-format actions (§13); mirrors
 *  the source-mode symbol bar, trimmed to inline-relevant marks. */
const MOBILE_SYMBOLS = ["|", "`", "$", "-", "[[", "]]", "/", "*", "#", ">"];

type MobilePanel = "insert" | "more" | "turn";

/**
 * Mobile keyboard toolbar. Sub-bars (AFFiNE keyboard-toolbar
 * autoShow): collapsed caret → main block actions; non-collapsed
 * markable selection → Aa format sub-bar (bold/italic/strike/
 * highlight/code/link + turn-into entry, §5.1/§13); code/math/
 * cross-block selection → context tools, no inline format; table
 * cell → row/column actions lead. Collapsing the selection
 * restores the main bar.
 *
 * Panels (insert block / more actions / turn into) swap with the
 * keyboard at the same height: opening a panel hides the keyboard
 * and the panel occupies its measured height (330px before any
 * measurement), so the toolbar row and the page do not jump;
 * closing restores the keyboard and editing focus. Hiding uses
 * `inputMode="none"` on the editor DOM (AFFiNE's pure-web
 * fallback), never blur: blur would unmount this bar, drop the
 * DOM selection handles, and need a refocus that iOS may not turn
 * back into a keyboard; inputMode keeps focus and the ProseMirror
 * selection untouched, and restoring it + view.focus() brings
 * the keyboard back inside the close tap's gesture.
 *
 * Fixed overlay: block layout (edit/read size) never changes.
 * Rendered through a body portal and glued to the visual
 * viewport's bottom edge by useKeyboardBar (see lib/keyboardBar
 * for why bottom-inset math floated above the keyboard on a real
 * Android device); an ancestor enter-transition would otherwise
 * re-anchor the fixed bar to its own box.
 */
export function MobileToolbar({ editor, ctx }: { editor: Editor; ctx: EditorCtx }) {
  const [focused, setFocused] = useState(false);
  const [, setTick] = useState(0);
  const [linkMode, setLinkMode] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [panel, setPanel] = useState<MobilePanel | null>(null);
  // Frozen at open time: the swap height must not drift if a new
  // keyboard measurement lands while the panel is up.
  const [panelHeight, setPanelHeight] = useState(0);
  const linkSelectionRef = useRef<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const scrollCaretRef = useRef<() => void>(() => undefined);
  const panelRef = useRef<MobilePanel | null>(null);
  panelRef.current = panel;
  const prevInputModeRef = useRef<string | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const { keyboardOpen, keyboardHeight } = useKeyboardBar(barRef, {
    swapPanelHeight: panel ? panelHeight : 0,
    onHeightChange: () => scrollCaretRef.current(),
  });

  const hideKeyboard = () => {
    if (editor.isDestroyed) return;
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return;
    }
    if (prevInputModeRef.current === null) {
      prevInputModeRef.current = dom.getAttribute("inputmode") ?? "";
    }
    dom.inputMode = "none";
    // Claim ownership so the tap model's inputmode sync (which
    // clears "none" for text selections) leaves the swap alone.
    dom.dataset.micaKeyboardPanel = "1";
  };
  const restoreKeyboard = (refocus: boolean) => {
    const prev = prevInputModeRef.current;
    if (editor.isDestroyed) {
      prevInputModeRef.current = null;
      return;
    }
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      prevInputModeRef.current = null;
      return;
    }
    prevInputModeRef.current = null;
    delete dom.dataset.micaKeyboardPanel;
    if (prev) dom.inputMode = prev;
    else dom.removeAttribute("inputmode");
    // view.focus() always calls dom.focus() and re-syncs the DOM
    // selection from the ProseMirror selection, so the keyboard
    // returns with the selection exactly as it was.
    if (refocus && !editor.isDestroyed) editor.view.focus();
  };
  const openPanel = (kind: MobilePanel) => {
    if (panelRef.current === kind) {
      closePanel(true);
      return;
    }
    setLinkMode(false);
    setLinkUrl("");
    linkSelectionRef.current = null;
    setPanelHeight(panelHeightFor(keyboardHeight));
    setPanel(kind);
    hideKeyboard();
  };
  const closePanel = (refocus: boolean) => {
    if (!panelRef.current) return;
    setPanel(null);
    restoreKeyboard(refocus);
  };
  // Latest closePanel for the editor listeners below (they bind
  // once per editor, not per render).
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;

  useEffect(() => {
    const vv = window.visualViewport;
    // Keyboard opening shrinks the visual viewport; the caret can end
    // up under the keyboard/toolbar because the browser only scrolls
    // for its own focus handling, not for our fixed toolbar. Nudge
    // the scroll container just enough to put the caret above the
    // toolbar: on visual-viewport resize (keyboard opening), and on
    // selection/transaction while the keyboard is open (tapping a
    // lower table cell, typing a new line inside one). Never on
    // scroll — that would fight the user's own scrolling. The bar
    // height measured here includes an open panel, so the caret
    // also clears the panel that swapped with the keyboard.
    let raf = 0;
    const scrollCaretIntoView = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (!vv || editor.isDestroyed || !editor.isFocused) return;
        if (!window.matchMedia(MOBILE_TOOLBAR_QUERY).matches) return;
        // No keyboard-open gate: with resizes-content the layout
        // viewport shrinks with the keyboard (inset stays ~0), and
        // without a keyboard the bar still covers the screen bottom.
        // The visible-band math below is correct in both modes, and
        // the nudge is a no-op when the caret already clears the bar.
        let coords: { top: number; bottom: number; left: number; right: number };
        try {
          coords = editor.view.coordsAtPos(editor.state.selection.from);
        } catch {
          return;
        }
        // Measure the real bar (link row / panel / safe-area padding
        // make it taller than the single 44px row) instead of
        // assuming 60px.
        const toolbarHeight = barRef.current?.offsetHeight || 57;
        const visibleTop = vv.offsetTop + 8;
        const visibleBottom = vv.offsetTop + vv.height - toolbarHeight - 8;
        // In a table cell the whole cell is the editing surface: a
        // wrapped cell whose caret line clears the toolbar can still
        // have its last line sliced off by it. Expand the target to
        // the cell rect when the cell fits the visible band.
        let targetTop = coords.top;
        let targetBottom = coords.bottom;
        let cell: HTMLElement | null = null;
        try {
          const dom = editor.view.domAtPos(editor.state.selection.from).node;
          const el = dom instanceof HTMLElement ? dom : dom.parentElement;
          cell = el?.closest<HTMLElement>("td, th") ?? null;
        } catch {
          cell = null;
        }
        if (cell) {
          const rect = cell.getBoundingClientRect();
          if (rect.height <= visibleBottom - visibleTop) {
            targetTop = Math.min(targetTop, rect.top);
            targetBottom = Math.max(targetBottom, rect.bottom);
          }
          // A wide table scrolls inside its wrapper: after adding a
          // column (or tapping a partly clipped cell) the caret cell
          // can sit outside the wrapper's visible band horizontally.
          const wrapper = cell.closest<HTMLElement>(".tableWrapper");
          if (wrapper && wrapper.scrollWidth > wrapper.clientWidth) {
            const wrapRect = wrapper.getBoundingClientRect();
            if (rect.right > wrapRect.right - 4) {
              wrapper.scrollLeft += rect.right - wrapRect.right + 4;
            } else if (rect.left < wrapRect.left + 4) {
              wrapper.scrollLeft -= wrapRect.left - rect.left + 4;
            }
          }
        }
        let delta = 0;
        if (targetBottom > visibleBottom) delta = targetBottom - visibleBottom;
        else if (targetTop < visibleTop) delta = targetTop - visibleTop;
        if (Math.abs(delta) < 4) return;
        let scroller: HTMLElement | null = editor.view.dom.parentElement;
        while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
          scroller = scroller.parentElement;
        }
        if (scroller) scroller.scrollTop += delta;
        else window.scrollBy(0, delta);
      });
    };
    scrollCaretRef.current = scrollCaretIntoView;
    // Bar positioning itself is useKeyboardBar's job (resize and
    // scroll); here a resize additionally means the keyboard
    // opened/closed or changed height, so re-check the caret.
    vv?.addEventListener("resize", scrollCaretIntoView);
    const onFocus = () => setFocused(editor.isFocused);
    const onBlur = () => {
      setFocused(false);
      // Focus left for real (tapped outside the editor): the panel
      // must not outlive the editing session, and inputMode must
      // not stay "none" for the next focus.
      closePanelRef.current(false);
    };
    const onTransaction = () => {
      setTick((v) => v + 1);
      scrollCaretIntoView();
    };
    // Tapping back into the text while a panel swapped the
    // keyboard away means "type here": restore the keyboard. The
    // tap itself places the caret; restoring inputMode first lets
    // the same gesture raise the keyboard.
    const onEditorPointerDown = () => {
      if (panelRef.current) closePanelRef.current(true);
    };
    // This toolbar can mount before EditorContent creates the view
    // (editor instance exists, view.dom throws until mount): bind
    // on the mount event in that case instead of crashing the tree.
    let editorDom: HTMLElement | null = null;
    const bindEditorDom = () => {
      if (editorDom) return;
      try {
        editorDom = editor.view.dom;
      } catch {
        return;
      }
      editorDom.addEventListener("pointerdown", onEditorPointerDown);
    };
    bindEditorDom();
    if (!editorDom) editor.on("mount", bindEditorDom);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    editor.on("transaction", onTransaction);
    editor.on("selectionUpdate", scrollCaretIntoView);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", scrollCaretIntoView);
      editor.off("mount", bindEditorDom);
      editorDom?.removeEventListener("pointerdown", onEditorPointerDown);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
      editor.off("transaction", onTransaction);
      editor.off("selectionUpdate", scrollCaretIntoView);
      // Never leave inputMode="none" behind on unmount.
      closePanelRef.current(false);
    };
  }, [editor]);
  const { from, to } = editor.state.selection;
  const selectionKey = `${from}:${to}`;
  const inTable = tableAt(editor) !== null;
  const mode = mobileBarMode(editor.state, inTable);
  const showInline = mode === "aa";
  useEffect(() => {
    // Link mode belongs to the selection it was opened for (same
    // rule as the desktop bubble): another selection, an empty
    // selection, or focus leaving both editor and toolbar closes it.
    if (!linkMode) return;
    const inToolbar = Boolean(
      document.activeElement?.closest?.(".mica-mobile-toolbar"),
    );
    if (
      !showInline ||
      (!focused && !inToolbar) ||
      linkSelectionRef.current !== selectionKey
    ) {
      setLinkMode(false);
      setLinkUrl("");
      linkSelectionRef.current = null;
    }
  }, [linkMode, selectionKey, showInline, focused]);
  // The link input takes focus from the editor; keep the bar (and
  // the input) mounted while link mode or a panel is open. With
  // inputMode="none" the editor stays focused through a panel, so
  // `focused` alone would suffice — the panel check is belt and
  // braces against a blur racing the swap.
  if (!focused && !linkMode && !panel) return null;
  const btn = (
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    active = false,
    disabled = false,
    key?: string,
  ) => (
    <TipButton
      key={key}
      label={label}
      side="top"
      disabled={disabled}
      aria-pressed={active || undefined}
      className={`size-11 shrink-0 transition-transform motion-safe:active:scale-90 ${active ? "bg-accent text-accent-foreground" : ""}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </TipButton>
  );
  // Table row/column actions carry a text label: no lucide glyph
  // distinguishes add-row from add-column at 16px, and on touch the
  // hover-only row/column handles and 10px add bars (the add-column
  // bar sits off-screen for a wide table, the add-row bar under this
  // toolbar for the last row) are unreachable, so this bar is the
  // only reliable entry point while editing a cell.
  const tableBtn = (
    label: string,
    text: string,
    onClick: () => void,
    disabled = false,
  ) => (
    <TipButton
      label={label}
      side="top"
      disabled={disabled}
      className="h-11 w-auto shrink-0 px-2.5 text-sm transition-transform motion-safe:active:scale-90"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {text}
    </TipButton>
  );
  const closeLink = (refocus: boolean) => {
    setLinkMode(false);
    setLinkUrl("");
    linkSelectionRef.current = null;
    if (refocus) editor.chain().focus().run();
  };
  const applyLink = () => {
    const href = normalizeLinkHref(linkUrl);
    if (href) {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
      closeLink(false);
    } else if (linkUrl.trim()) {
      ctx.onToast(tr(ctx.lang, "不支持的链接协议", "Unsupported link scheme"), "error");
    } else {
      closeLink(true);
    }
  };
  const hasAtom = showInline && selectionContainsAtom(editor);
  const inCode = editor.isActive("code");
  const wikiMatches = linkMode ? wikiLinkMatches(ctx, linkUrl) : [];
  const contextKind = mode === "context" ? selectionContextKind(editor.state) : null;

  const runPanelInsert = (entry: SlashEntry) => {
    // Restore the keyboard first (same gesture), then run the same
    // insertion the slash menu runs. From a non-empty block the
    // insert lands in a fresh paragraph below, exactly like the
    // old "+" → slash flow; inline entries (wiki link/tag/…) stay
    // at the caret.
    closePanel(false);
    const inlineIds = ["wikilink", "attachment", "tag"];
    const isInline = "item" in entry && inlineIds.includes(entry.item.id);
    const block = currentBlock(editor);
    const emptyParagraph =
      block?.node.type.name === "paragraph" && block.node.content.size === 0;
    if (!isInline && block && !emptyParagraph && !inTable) {
      insertParagraphAfter(editor, block);
    }
    const caret = editor.state.selection.from;
    runSlash(editor, { from: caret, to: caret }, entry, ctxRef);
    editor.view.focus();
  };
  const insertContext = slashContextAt(editor, from);
  const insertGroups: { id: string; heading: string; entries: SlashEntry[] }[] = [];
  if (panel === "insert") {
    for (const item of SLASH_ITEMS) {
      if (!slashAllowedInContext(item.id, insertContext)) continue;
      let group = insertGroups[insertGroups.length - 1];
      if (!group || group.id !== item.group) {
        group = { id: item.group, heading: slashGroupLabel(item.group, ctx.lang), entries: [] };
        insertGroups.push(group);
      }
      group.entries.push({ item });
    }
    const extras: SlashEntry[] = [
      { insert: "toc", zh: "目录 (TOC)", en: "Table of contents" },
      { insert: "toggle", zh: "Toggle 折叠标题", en: "Toggle heading" },
      { insert: "linkCard", zh: "链接卡片", en: "Link card" },
      { insert: "upload", zh: "上传附件", en: "Upload attachment" },
    ];
    for (const entry of extras) {
      if (!("insert" in entry) || !slashAllowedInContext(entry.insert, insertContext)) continue;
      let group = insertGroups.find((g) => g.id === "insert");
      if (!group) {
        group = { id: "insert", heading: slashGroupLabel("insert", ctx.lang), entries: [] };
        insertGroups.push(group);
      }
      group.entries.push(entry);
    }
  }
  const panelEntryLabel = (entry: SlashEntry) =>
    "item" in entry ? slashItemTitle(entry.item, ctx.lang) : tr(ctx.lang, entry.zh, entry.en);
  const panelEntryHint = (entry: SlashEntry) =>
    "item" in entry ? entry.item.md : "";
  const moreActions: { label: string; run: () => void; active?: boolean }[] = [
    { label: tr(ctx.lang, "标题", "Heading"), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(), active: editor.isActive("heading", { level: 2 }) },
    { label: tr(ctx.lang, "引用", "Quote"), run: () => editor.chain().focus().toggleBlockquote().run(), active: editor.isActive("blockquote") },
    { label: tr(ctx.lang, "无序列表", "Bulleted list"), run: () => editor.chain().focus().toggleBulletList().run(), active: editor.isActive("bulletList") },
    { label: tr(ctx.lang, "有序列表", "Numbered list"), run: () => editor.chain().focus().toggleOrderedList().run(), active: editor.isActive("orderedList") },
    { label: tr(ctx.lang, "待办", "To-do"), run: () => editor.chain().focus().toggleTaskList().run(), active: editor.isActive("taskList") },
    {
      label: tr(ctx.lang, "缩进", "Indent"),
      run: () => {
        const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
        // List sink first; a paragraph indents instead (Tab fallback).
        if (!editor.chain().focus().sinkListItem(item).run()) handleTabFallback(editor, 1);
      },
    },
    {
      label: tr(ctx.lang, "取消缩进", "Outdent"),
      run: () => {
        const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
        if (!editor.chain().focus().liftListItem(item).run()) handleTabFallback(editor, -1);
      },
    },
    { label: tr(ctx.lang, "撤销", "Undo"), run: () => editor.chain().focus().undo().run() },
    { label: tr(ctx.lang, "重做", "Redo"), run: () => editor.chain().focus().redo().run() },
    {
      label: tr(ctx.lang, "复制块", "Duplicate block"),
      run: () => {
        const block = currentBlock(editor);
        if (block) duplicateBlock(editor, block);
      },
    },
    {
      label: tr(ctx.lang, "删除块", "Delete block"),
      run: () => {
        const block = currentBlock(editor);
        if (block) deleteBlock(editor, block);
      },
    },
    {
      label: tr(ctx.lang, "源码", "Source"),
      run: () => window.dispatchEvent(new CustomEvent("mica:toggle-source")),
    },
  ];
  const turnBlock = panel === "turn" ? currentBlock(editor) : null;
  // A block-range selection turns as a batch from the same panel.
  const turnBlocks = panel === "turn" ? selectedBlocks(editor) : [];
  const batchTurn = turnBlocks.length > 1;

  return (
    <BodyPortal>
    <div
      ref={(element) => {
        barRef.current = element;
        positionKeyboardBarNow(element, 0);
      }}
      className="mica-mobile-toolbar"
      data-bar-mode={mode}
      data-panel={panel ?? undefined}
      // With the keyboard up (or a panel swapped in for it) the bar
      // covers the home-indicator area, so the safe-area padding
      // would only lift the buttons off the keyboard/panel; keep it
      // for the no-keyboard case. Positioning (transform) is
      // written by useKeyboardBar, not React state.
      style={panel ? { paddingBottom: 0 } : keyboardOpen ? { paddingBottom: 6 } : undefined}
      role="toolbar"
      aria-label={tr(ctx.lang, "编辑工具栏", "Editor toolbar")}
      // Pointerdown must not blur the editor: a blur drops the DOM
      // selection (and with it the Aa sub-bar) before the click
      // lands. Cancelling pointerdown keeps focus and selection;
      // the click still fires. The link input is the one element
      // here that needs real focus.
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("input, textarea")) return;
        event.preventDefault();
      }}
    >
      {linkMode && (
        <div className="mica-mobile-link-row">
          <Input
            autoFocus
            value={linkUrl}
            className="h-11 min-w-0 flex-1 text-base"
            placeholder={tr(ctx.lang, "链接 URL 或笔记名", "URL or note name")}
            aria-label={tr(ctx.lang, "链接", "Link")}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyLink();
              else if (event.key === "Escape") closeLink(true);
              else return;
              // See desktop bubble: Enter must not reach the editor
              // after applyLink refocuses it.
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={applyLink}
          >
            {tr(ctx.lang, "确定", "Apply")}
          </Button>
          {editor.isActive("link") && (
            <Button
              type="button"
              variant="ghost"
              className="h-11 shrink-0"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                closeLink(false);
              }}
            >
              {tr(ctx.lang, "移除链接", "Remove link")}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeLink(true)}
          >
            {tr(ctx.lang, "取消", "Cancel")}
          </Button>
        </div>
      )}
      {linkMode && wikiMatches.length > 0 && (
        <div className="mica-mobile-link-row overflow-x-auto">
          {wikiMatches.map(({ note, stem, target }) => (
            <Button
              key={note.path}
              type="button"
              variant="ghost"
              className="h-11 shrink-0 text-primary"
              title={note.path}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const sel = editor.state.selection;
                const label = editor.state.doc.textBetween(sel.from, sel.to);
                editor
                  .chain()
                  .focus()
                  .deleteRange({ from: sel.from, to: sel.to })
                  .insertContent({
                    type: "wikiLink",
                    attrs: { target, heading: null, alias: label && label !== stem ? label : null },
                  })
                  .run();
                closeLink(false);
              }}
            >
              [[{target}]]
            </Button>
          ))}
        </div>
      )}
      <div className="mica-mobile-toolbar-row">
        <div className="mica-mobile-toolbar-scroll">
        {inTable && (
          <>
            {tableBtn(
              tr(ctx.lang, "在下方插入行", "Insert row below"),
              tr(ctx.lang, "加行", "+Row"),
              () => editor.chain().focus().addRowAfter().run(),
              !editor.can().addRowAfter(),
            )}
            {tableBtn(
              tr(ctx.lang, "在右侧插入列", "Insert column right"),
              tr(ctx.lang, "加列", "+Col"),
              () => editor.chain().focus().addColumnAfter().run(),
              !editor.can().addColumnAfter(),
            )}
            {tableBtn(
              tr(ctx.lang, "删除行", "Delete row"),
              tr(ctx.lang, "删行", "−Row"),
              () => editor.chain().focus().deleteRow().run(),
              !editor.can().deleteRow(),
            )}
            {tableBtn(
              tr(ctx.lang, "删除列", "Delete column"),
              tr(ctx.lang, "删列", "−Col"),
              () => editor.chain().focus().deleteColumn().run(),
              !editor.can().deleteColumn(),
            )}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
          </>
        )}
        {mode === "aa" ? (
          <>
            <span className="mica-mobile-aa-chip" aria-hidden="true">Aa</span>
            {btn(
              tr(ctx.lang, "转换为", "Turn into"),
              () => openPanel("turn"),
              <Replace className="size-4" />,
              panel === "turn",
            )}
            {!inCode &&
              btn(tr(ctx.lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />, editor.isActive("bold"), hasAtom)}
            {!inCode &&
              btn(tr(ctx.lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />, editor.isActive("italic"), hasAtom)}
            {!inCode &&
              btn(tr(ctx.lang, "删除线", "Strikethrough"), () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />, editor.isActive("strike"), hasAtom)}
            {!inCode &&
              btn(tr(ctx.lang, "高亮", "Highlight"), () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />, editor.isActive("highlight"), hasAtom)}
            {btn(tr(ctx.lang, "行内代码", "Inline code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />, inCode, hasAtom)}
            {!inCode &&
              btn(
                tr(ctx.lang, "链接", "Link"),
                () => {
                  linkSelectionRef.current = selectionKey;
                  setLinkUrl(String(editor.getAttributes("link").href ?? ""));
                  setLinkMode(true);
                },
                <LinkIcon className="size-4" />,
                editor.isActive("link") || linkMode,
                hasAtom,
              )}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {MOBILE_SYMBOLS.map((symbol) =>
              btn(
                tr(ctx.lang, `插入 ${symbol}`, `Insert ${symbol}`),
                () => editor.chain().focus().insertContent(symbol).run(),
                <span className="mono text-sm">{symbol}</span>,
                false,
                false,
                symbol,
              ),
            )}
            {!inCode && (
              <>
                <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
                {btn(
                  tr(ctx.lang, "行内公式", "Inline math"),
                  () => {
                    const sel = editor.state.selection;
                    const latex = editor.state.doc.textBetween(sel.from, sel.to) || "x^2";
                    editor
                      .chain()
                      .focus()
                      .deleteRange({ from: sel.from, to: sel.to })
                      .insertContent({ type: "inlineMath", attrs: { latex } })
                      .run();
                  },
                  <Sigma className="size-4" />,
                  false,
                  hasAtom,
                )}
                {btn(
                  tr(ctx.lang, "清除格式", "Clear format"),
                  () => editor.chain().focus().unsetAllMarks().run(),
                  <Eraser className="size-4" />,
                  false,
                  hasAtom,
                )}
              </>
            )}
          </>
        ) : mode === "context" ? (
          // Code/math/cross-block selection: no inline format here
          // (§5.1), show the context's own tools instead of falling
          // back to the main bar's block transforms.
          <>
            <span className="mica-mobile-aa-chip" aria-hidden="true">
              {contextKind === "code"
                ? tr(ctx.lang, "代码", "Code")
                : contextKind === "math"
                  ? tr(ctx.lang, "公式", "Math")
                  : tr(ctx.lang, "选区", "Sel")}
            </span>
            {contextKind === "code" &&
              MOBILE_SYMBOLS.map((symbol) =>
                btn(
                  tr(ctx.lang, `插入 ${symbol}`, `Insert ${symbol}`),
                  () => editor.chain().focus().insertContent(symbol).run(),
                  <span className="mono text-sm">{symbol}</span>,
                  false,
                  false,
                  symbol,
                ),
              )}
            {contextKind === "code" && (
              <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            )}
            {btn(tr(ctx.lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(ctx.lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(ctx.lang, "复制块", "Duplicate block"), () => {
              const block = currentBlock(editor);
              if (block) duplicateBlock(editor, block);
            }, <Copy className="size-4" />)}
            {btn(tr(ctx.lang, "删除块", "Delete block"), () => {
              const block = currentBlock(editor);
              if (block) deleteBlock(editor, block);
            }, <Trash2 className="size-4" />)}
            {selectedBlocks(editor).length > 1 &&
              btn(
                tr(ctx.lang, "转换为", "Turn into"),
                () => openPanel("turn"),
                <Replace className="size-4" />,
                panel === "turn",
              )}
            {btn(tr(ctx.lang, "更多操作", "More actions"), () => openPanel("more"), <Ellipsis className="size-4" />, panel === "more")}
          </>
        ) : mode === "table" ? (
          // Block actions do not apply inside a cell (heading/quote/
          // list transforms are invalid there, duplicate/delete act
          // on the whole table); the table actions above plus
          // undo/redo/source are the cell-context bar. A cell
          // rectangle additionally gets TSV copy/cut/paste: touch has
          // no keyboard shortcut and no native handles for it.
          <>
            {cellSelectionInfo(editor.state) && (
              <>
                {tableBtn(tr(ctx.lang, "复制选中单元格", "Copy selected cells"), tr(ctx.lang, "复制", "Copy"), () => {
                  const tsv = cellSelectionTsv(editor);
                  if (tsv !== null) void copyText(tsv, ctx);
                })}
                {tableBtn(tr(ctx.lang, "剪切选中单元格", "Cut selected cells"), tr(ctx.lang, "剪切", "Cut"), () => {
                  const tsv = cellSelectionTsv(editor);
                  if (tsv === null) return;
                  const { from, to } = editor.state.selection;
                  void (async () => {
                    if (!(await copyText(tsv, ctx))) return;
                    const now = editor.state.selection;
                    if (now.from === from && now.to === to && cellSelectionTsv(editor) === tsv) {
                      clearCellSelection(editor);
                    }
                  })();
                })}
                {tableBtn(tr(ctx.lang, "粘贴到选中单元格", "Paste into selected cells"), tr(ctx.lang, "粘贴", "Paste"), () => {
                  if (!navigator.clipboard?.readText) {
                    ctx.onToast(
                      tr(ctx.lang, "无法读取剪贴板", "Clipboard read blocked"),
                      "error",
                    );
                    return;
                  }
                  const { from, to } = editor.state.selection;
                  const notePath = ctx.notePath;
                  void navigator.clipboard
                    .readText()
                    .then((text) => {
                      if (!text || editor.isDestroyed) return;
                      const now = editor.state.selection;
                      if (ctx.notePath !== notePath || now.from !== from || now.to !== to) {
                        ctx.onToast(
                          tr(ctx.lang, "选区已变化，粘贴已取消", "Selection changed; paste cancelled"),
                          "error",
                        );
                        return;
                      }
                      insertPaste(editor, text, undefined, { fromMenu: true });
                    })
                    .catch(() =>
                      ctx.onToast(
                        tr(ctx.lang, "无法读取剪贴板", "Clipboard read blocked"),
                        "error",
                      ),
                    );
                })}
                <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
              </>
            )}
            {btn(tr(ctx.lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(ctx.lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(ctx.lang, "源码", "Source"), () => {
              window.dispatchEvent(new CustomEvent("mica:toggle-source"));
            }, <FileCode2 className="size-4" />)}
          </>
        ) : (
          <>
            {btn(tr(ctx.lang, "插入块", "Insert block"), () => openPanel("insert"), <Plus className="size-4" />, panel === "insert")}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(ctx.lang, "标题", "Heading"), () => editor.chain().focus().toggleHeading({ level: 2 }).run(), <Type className="size-4" />, editor.isActive("heading", { level: 2 }))}
            {btn(tr(ctx.lang, "引用", "Quote"), () => editor.chain().focus().toggleBlockquote().run(), <Quote className="size-4" />, editor.isActive("blockquote"))}
            {btn(tr(ctx.lang, "无序列表", "Bulleted list"), () => editor.chain().focus().toggleBulletList().run(), <List className="size-4" />, editor.isActive("bulletList"))}
            {btn(tr(ctx.lang, "有序列表", "Numbered list"), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered className="size-4" />, editor.isActive("orderedList"))}
            {btn(tr(ctx.lang, "待办", "To-do"), () => editor.chain().focus().toggleTaskList().run(), <ListTodo className="size-4" />, editor.isActive("taskList"))}
            {btn(tr(ctx.lang, "缩进", "Indent"), () => {
              const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
              if (!editor.chain().focus().sinkListItem(item).run()) handleTabFallback(editor, 1);
            }, <IndentIncrease className="size-4" />)}
            {btn(tr(ctx.lang, "取消缩进", "Outdent"), () => {
              const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
              if (!editor.chain().focus().liftListItem(item).run()) handleTabFallback(editor, -1);
            }, <IndentDecrease className="size-4" />)}
            {btn(tr(ctx.lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(ctx.lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(ctx.lang, "复制块", "Duplicate block"), () => {
              const block = currentBlock(editor);
              if (block) duplicateBlock(editor, block);
            }, <Copy className="size-4" />)}
            {btn(tr(ctx.lang, "删除块", "Delete block"), () => {
              const block = currentBlock(editor);
              if (block) deleteBlock(editor, block);
            }, <Trash2 className="size-4" />)}
            {btn(tr(ctx.lang, "源码", "Source"), () => {
              window.dispatchEvent(new CustomEvent("mica:toggle-source"));
            }, <FileCode2 className="size-4" />)}
            {btn(tr(ctx.lang, "更多操作", "More actions"), () => openPanel("more"), <Ellipsis className="size-4" />, panel === "more")}
          </>
        )}
        </div>
        {/* Fixed at the row's right end (AFFiNE's keyboard toggle):
            panel open → back to the keyboard; otherwise swap the
            keyboard away for the more-actions panel. */}
        {btn(
          panel
            ? tr(ctx.lang, "显示键盘", "Show keyboard")
            : tr(ctx.lang, "收起键盘", "Hide keyboard"),
          () => (panel ? closePanel(true) : openPanel("more")),
          <Keyboard className="size-4" />,
          Boolean(panel),
        )}
      </div>
      {panel && (
        <div
          className="mica-mobile-panel"
          data-panel-kind={panel}
          style={{ height: panelHeight, marginTop: 4 }}
          role="group"
          aria-label={
            panel === "insert"
              ? tr(ctx.lang, "插入块", "Insert block")
              : panel === "turn"
                ? tr(ctx.lang, "转换为", "Turn into")
                : tr(ctx.lang, "更多操作", "More actions")
          }
        >
          {panel === "insert" &&
            insertGroups.map((group) => (
              <div key={group.id} className="mica-mobile-panel-group">
                <div className="mica-mobile-panel-heading">{group.heading}</div>
                <div className="mica-mobile-panel-grid">
                  {group.entries.map((entry) => (
                    <button
                      key={panelEntryLabel(entry)}
                      type="button"
                      className="mica-mobile-panel-item"
                      onClick={() => runPanelInsert(entry)}
                    >
                      <span>{panelEntryLabel(entry)}</span>
                      {panelEntryHint(entry) && (
                        <span className="mica-mobile-panel-hint mono">{panelEntryHint(entry)}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          {panel === "more" && (
            <div className="mica-mobile-panel-grid">
              {moreActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  className={`mica-mobile-panel-item${action.active ? " is-active" : ""}`}
                  aria-pressed={action.active || undefined}
                  onClick={() => {
                    closePanel(false);
                    action.run();
                    editor.view.focus();
                  }}
                >
                  <span>{action.label}</span>
                </button>
              ))}
            </div>
          )}
          {panel === "turn" && (
            <div className="mica-mobile-panel-grid">
              {TURN_INTO.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="mica-mobile-panel-item"
                  disabled={
                    batchTurn
                      ? !canTurnIntoBlocks(editor.schema, turnBlocks, entry.id)
                      : !turnBlock || !canTurnInto(editor.schema, turnBlock.node, entry.id)
                  }
                  onClick={() => {
                    const blocks = selectedBlocks(editor);
                    const block = currentBlock(editor);
                    closePanel(false);
                    if (blocks.length > 1) runTurnIntoBlocks(editor, blocks, entry.id, ctx);
                    else if (block) turnInto(editor, block, entry.id);
                    editor.view.focus();
                  }}
                >
                  <span>{tr(ctx.lang, entry.zh, entry.en)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
    </BodyPortal>
  );
}

// ---------------------------------------------------------- link hover
/**
 * Hover toolbar for external (Markdown) links: Open / Copy / Edit /
 * Remove, floating above the link as an overlay (no layout change).
 *
 * Click policy (see linkhover.ts): plain click only places the
 * caret — editing link text must never navigate away — while
 * Mod-click, middle click and the Open button open the target in a
 * new tab. AFFiNE opens on plain click; Mica trades that for a
 * click that cannot lose the editing position. Touch has no hover:
 * tapping a link places the caret and the mobile Aa bar edits it.
 */
export function LinkHoverToolbar({
  editor,
  ctx,
  wrapRef,
}: {
  editor: Editor;
  ctx: EditorCtx;
  wrapRef: { current: HTMLDivElement | null };
}) {
  const [target, setTarget] = useState<{
    range: LinkRange;
    top: number;
    left: number;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const hideTimer = useRef<number | null>(null);
  const editingRef = useRef(false);
  editingRef.current = editing;
  const targetRef = useRef(target);
  targetRef.current = target;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return;
    }
    const anchorOf = (event: Event): HTMLAnchorElement | null => {
      const el = event.target as HTMLElement | null;
      const anchor = el?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || !dom.contains(anchor)) return null;
      // Wiki links and card/image tools own their click behaviour.
      if (
        anchor.dataset.type === "wiki-link" ||
        anchor.classList.contains("wikilink") ||
        anchor.closest(".link-card, .mica-image-tools, .mica-link-card-tools")
      ) {
        return null;
      }
      return anchor;
    };
    const cancelHide = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    };
    const scheduleHide = () => {
      if (editingRef.current) return;
      cancelHide();
      hideTimer.current = window.setTimeout(() => setTarget(null), 280);
    };
    const showFor = (anchor: HTMLAnchorElement) => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      let range: LinkRange | null = null;
      try {
        const pos = editor.view.posAtDOM(anchor, 0);
        range =
          linkRangeAt(editor.state.doc, pos + 1) ??
          linkRangeAt(editor.state.doc, pos);
      } catch {
        range = null;
      }
      // Fall back to the DOM href when the mark cannot be located
      // (range stays empty; Edit then refuses rather than guessing).
      const href = range?.href ?? anchor.getAttribute("href") ?? "";
      if (!href) return;
      const wrapRect = wrap.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const top = rect.top - wrapRect.top - 40;
      const left = Math.max(
        0,
        Math.min(rect.left - wrapRect.left, Math.max(0, wrapRect.width - 320)),
      );
      cancelHide();
      setTarget({
        range: range ?? { from: -1, to: -1, href },
        top: top < -44 ? rect.bottom - wrapRect.top + 6 : top,
        left,
      });
    };
    const onMouseOver = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (anchor) showFor(anchor);
    };
    const onMouseOut = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor) return;
      const next = event.relatedTarget as HTMLElement | null;
      if (next && (anchor.contains(next) || next.closest?.(".mica-link-hover"))) {
        return;
      }
      scheduleHide();
    };
    const openHref = (href: string) => {
      if (!openLinkHref(href)) {
        ctxRef.current.onToast(
          tr(ctxRef.current.lang, "不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
          "error",
        );
      }
    };
    const onClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor) return;
      // The editor is contentEditable, but never let the anchor's
      // own navigation fire: plain click = caret, Mod-click = open.
      event.preventDefault();
      if (linkClickOpens(event)) {
        event.stopPropagation();
        openHref(anchor.getAttribute("href") ?? "");
      }
    };
    const onAuxClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor || event.button !== 1) return;
      event.preventDefault();
      openHref(anchor.getAttribute("href") ?? "");
    };
    const onScroll = () => {
      if (!editingRef.current) setTarget(null);
    };
    const onTransaction = () => {
      const current = targetRef.current;
      if (!current || current.range.from < 0) return;
      const range = linkRangeAt(editor.state.doc, current.range.from + 1);
      if (!range || range.href !== current.range.href) {
        if (!editingRef.current) setTarget(null);
      }
    };
    dom.addEventListener("mouseover", onMouseOver);
    dom.addEventListener("mouseout", onMouseOut);
    dom.addEventListener("click", onClick);
    dom.addEventListener("auxclick", onAuxClick);
    document.addEventListener("scroll", onScroll, true);
    editor.on("transaction", onTransaction);
    return () => {
      dom.removeEventListener("mouseover", onMouseOver);
      dom.removeEventListener("mouseout", onMouseOut);
      dom.removeEventListener("click", onClick);
      dom.removeEventListener("auxclick", onAuxClick);
      document.removeEventListener("scroll", onScroll, true);
      editor.off("transaction", onTransaction);
      cancelHide();
    };
  }, [editor, wrapRef]);

  if (!target) return null;
  const { range } = target;
  const close = () => {
    setEditing(false);
    setTarget(null);
  };
  const applyEdit = () => {
    const href = normalizeLinkHref(draft);
    if (!href) {
      if (draft.trim()) {
        ctx.onToast(
          tr(ctx.lang, "不支持的链接协议", "Unsupported link scheme"),
          "error",
        );
      }
      return;
    }
    // Re-validate the range still carries the same link.
    const now = range.from >= 0 ? linkRangeAt(editor.state.doc, range.from + 1) : null;
    if (!now || now.href !== range.href || now.from !== range.from || now.to !== range.to) {
      ctx.onToast(
        tr(ctx.lang, "链接已变化，未修改", "Link changed; not edited"),
        "error",
      );
      close();
      return;
    }
    const markType = editor.schema.marks.link;
    const trx = editor.state.tr
      .removeMark(now.from, now.to, markType)
      .addMark(now.from, now.to, markType.create({ href }));
    editor.view.dispatch(trx);
    editor.view.focus();
    close();
  };
  const removeLink = () => {
    const now = range.from >= 0 ? linkRangeAt(editor.state.doc, range.from + 1) : null;
    if (now && now.href === range.href) {
      editor.view.dispatch(
        editor.state.tr.removeMark(now.from, now.to, editor.schema.marks.link),
      );
      editor.view.focus();
    }
    close();
  };
  return (
    <div
      className="mica-link-hover"
      role="toolbar"
      aria-label={tr(ctx.lang, "链接操作", "Link actions")}
      style={{ top: target.top, left: target.left }}
      onMouseEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onMouseLeave={() => {
        if (!editing) setTarget(null);
      }}
      onMouseDown={(event) => {
        if (!(event.target as HTMLElement).closest("input")) {
          event.preventDefault();
        }
      }}
    >
      {editing ? (
        <>
          <Input
            autoFocus
            value={draft}
            className="h-8 w-56"
            placeholder={tr(ctx.lang, "链接 URL", "Link URL")}
            aria-label={tr(ctx.lang, "链接 URL", "Link URL")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyEdit();
              else if (event.key === "Escape") close();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <Button type="button" variant="ghost" size="xs" onClick={applyEdit}>
            {tr(ctx.lang, "确定", "Apply")}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={close}>
            {tr(ctx.lang, "取消", "Cancel")}
          </Button>
        </>
      ) : (
        <>
          <span className="mica-link-hover-href" title={range.href}>
            {range.href}
          </span>
          <TipButton
            label={tr(ctx.lang, "打开链接 (Cmd/Ctrl+点击)", "Open link (Cmd/Ctrl+click)")}
            className="size-8"
            disabled={!isSafeHref(range.href)}
            onClick={() => {
              if (!openLinkHref(range.href)) {
                ctx.onToast(
                  tr(ctx.lang, "不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
                  "error",
                );
              }
            }}
          >
            <ExternalLink className="size-4" />
          </TipButton>
          <TipButton
            label={tr(ctx.lang, "复制链接", "Copy link")}
            className="size-8"
            onClick={() => void copyText(range.href, ctx)}
          >
            <Copy className="size-4" />
          </TipButton>
          <TipButton
            label={tr(ctx.lang, "编辑链接", "Edit link")}
            className="size-8"
            disabled={range.from < 0}
            onClick={() => {
              setDraft(range.href);
              setEditing(true);
            }}
          >
            <Pencil className="size-4" />
          </TipButton>
          <TipButton
            label={tr(ctx.lang, "移除链接", "Remove link")}
            className="size-8"
            disabled={range.from < 0}
            onClick={removeLink}
          >
            <Unlink className="size-4" />
          </TipButton>
        </>
      )}
    </div>
  );
}
