// Block menu body shared by right-click, mobile long-press and the
// floating block toolbar's More dropdown (official shadcn
// Dropdown/Context primitives; overlay only, never changes block
// layout).
//
// AFFiNE grouping (interaction spec U6/6.8): the grip click only
// selects the block; operations live on the selection toolbar —
// Turn into first, everything else under More (Copy / Duplicate /
// Delete included). The context menu mirrors that shape instead of
// listing every action flat: Turn into / Turn into page (AFFiNE's
// Create Linked Doc) / Insert below on top, one submenu per block
// kind (Table / Code / Image / List), and a More submenu holding
// Copy / Cut / Paste / Copy as Markdown / Duplicate / Move /
// Move to… / Edit source / Delete. Cut and Paste stay reachable
// there (touch long-press has no ⌘X/⌘V) but leave the top level;
// on desktop the native shortcuts keep working on the block-range
// and cell selections via the clipboard handlers in selection.ts /
// tablesel.ts. No action is dropped — only regrouped.
import { type Editor } from "@tiptap/core";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, ClipboardPaste,
  Code2, Copy, CopyPlus, Download, Ellipsis, Eraser, FileCode2, FilePlus2,
  Image as ImageIcon, IndentDecrease, IndentIncrease, List, ListOrdered,
  ListPlus, Maximize2, MoveRight, Paintbrush, Plus, Repeat2, Rows3,
  Columns3, Scissors, SquarePen, Table2, Trash2, Type,
} from "lucide-react";

import type { EditorHost } from "../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { cellSelectionTsv, clearCellSelection } from "../tablesel";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../../ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../ui/dropdown-menu";
import {
  addListItemAfter,
  alignTableColumn,
  blockMarkdown,
  canTurnInto,
  canTurnIntoBlocks,
  clearTableColumn,
  clearTableRow,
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
  type BlockRef,
} from "../blockops";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectedBlocks,
} from "../selection";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { type Node as PMNode } from "@tiptap/pm/model";
import {
  TURN_INTO,
  copyBlocks,
  copyText,
  cutBlocks,
  pasteBlock,
  runTurnIntoBlocks,
} from "./shared";


export type BlockMenuActions = {
  onSourceEdit: (block: BlockRef) => void;
  onConvertToPage: (block: BlockRef) => void;
  onMoveTo: (block: BlockRef) => void;
  onOrderedStart: (block: BlockRef) => void;
  onImageCaption: (pos: number, kind: "image" | "wikiEmbed", current: string, node: PMNode) => void;
  onReplaceImage: (pos: number, kind: "image" | "wikiEmbed", node: PMNode) => void;
};

/**
 * Shared menu body; `variant` picks shadcn Dropdown vs Context
 * primitives, `surface` picks the AFFiNE shape:
 * - "context" (right-click / long-press): Turn into + primary
 *   actions on top, kind submenu, then a More submenu.
 * - "more" (floating toolbar's More dropdown): the More contents
 *   flat — the toolbar already carries Turn into as its own
 *   button, so it is not repeated here.
 * - "overflow" (desktop selection toolbar's More): only what the
 *   icon toolbar does not already carry — Cut / Paste / Copy as
 *   Markdown / Turn into page / Move to… / kind submenu (multi:
 *   Cut alone). Nothing on the toolbar repeats here.
 */
export function BlockMenuItems({
  editor,
  block,
  host,
  actions,
  variant,
  surface = "context",
  atPos,
}: {
  editor: Editor;
  block: BlockRef;
  host: EditorHost;
  actions: BlockMenuActions;
  variant: "dropdown" | "context";
  surface?: "context" | "more" | "overflow";
  /** Doc pos the menu was opened at (right-click / long-press): table
   * row/col and list item derive from here, not the stale caret. */
  atPos?: number;
}) {
  const { lang } = useTranslation();
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const Sub = variant === "dropdown" ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = variant === "dropdown" ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const SubContent = variant === "dropdown" ? DropdownMenuSubContent : ContextMenuSubContent;
  const Shortcut = variant === "dropdown" ? DropdownMenuShortcut : ContextMenuShortcut;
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
    // AFFiNE More contents for a range: Copy / Duplicate / Delete,
    // with Cut and Move kept alongside (drag + ⌘⇧↑↓ also move).
    const cutItem = (
      <Item onSelect={() => cutBlocks(editor, rangeBlocks)}>
        <Scissors />{tr(lang, `剪切 ${rangeBlocks.length} 个块`, `Cut ${rangeBlocks.length} blocks`)}<Shortcut>⌘X</Shortcut>
      </Item>
    );
    if (surface === "overflow") return cutItem;
    const moreItems = (
      <>
        <Item onSelect={() => copyBlocks(editor, rangeBlocks)}>
          <Copy />{tr(lang, `复制 ${rangeBlocks.length} 个块`, `Copy ${rangeBlocks.length} blocks`)}<Shortcut>⌘C</Shortcut>
        </Item>
        {cutItem}
        <Item onSelect={() => duplicateSelectedBlocks(editor)}>
          <CopyPlus />{tr(lang, "复制块", "Duplicate")}<Shortcut>⌘D</Shortcut>
        </Item>
        <Sep />
        <Item onSelect={() => moveSelectedBlocks(editor, -1)}>
          <ArrowUp />{tr(lang, "上移块", "Move up")}<Shortcut>⌘⇧↑</Shortcut>
        </Item>
        <Item onSelect={() => moveSelectedBlocks(editor, 1)}>
          <ArrowDown />{tr(lang, "下移块", "Move down")}<Shortcut>⌘⇧↓</Shortcut>
        </Item>
        <Sep />
        <Item className="text-destructive" onSelect={() => deleteSelectedBlocks(editor)}>
          <Trash2 />{tr(lang, "删除选中块", "Delete selected blocks")}<Shortcut>⌫</Shortcut>
        </Item>
      </>
    );
    if (surface === "more") return moreItems;
    return (
      <>
        <Sub>
          <SubTrigger>
            <Repeat2 />{tr(lang, `转换为（${rangeBlocks.length} 个块）`, `Turn into (${rangeBlocks.length} blocks)`)}
          </SubTrigger>
          <SubContent>
            {TURN_INTO.map((entry) => (
              <Item
                key={entry.id}
                disabled={!canTurnIntoBlocks(editor.schema, rangeBlocks, entry.id)}
                onSelect={() => runTurnIntoBlocks({ editor, blocks: rangeBlocks, id: entry.id })}
              >
                <entry.icon />{tr(lang, entry.zh, entry.en)}
              </Item>
            ))}
          </SubContent>
        </Sub>
        <Sep />
        <Sub>
          <SubTrigger><Ellipsis />{tr(lang, "更多", "More")}</SubTrigger>
          <SubContent>{moreItems}</SubContent>
        </Sub>
      </>
    );
  }

  // One submenu per block kind, instead of up to nine flat
  // "Table: …" rows. Computed up front so the context surface can
  // decide whether the kind group (and its separator) exists.
  const image = imageInBlock(block);
  const showImage =
    image !== null &&
    !(
      image.kind === "wikiEmbed" &&
      !/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(String(image.node.attrs.target ?? ""))
    );
  const hasKindMenu =
    block.node.type.name === "table" ||
    block.node.type.name === "codeBlock" ||
    showImage ||
    isList;

  const kindSubmenus = (
    <>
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
          <Sub>
            <SubTrigger><Table2 />{tr(lang, "表格", "Table")}</SubTrigger>
            <SubContent>
              <Item onSelect={() => { selectCell(row, col); editor.chain().focus().addRowAfter().run(); }}>
                <Rows3 />{tr(lang, "在下方插入行", "Insert row below")}
              </Item>
              <Item onSelect={() => { selectCell(row, col); editor.chain().focus().addColumnAfter().run(); }}>
                <Columns3 />{tr(lang, "在右侧插入列", "Insert column right")}
              </Item>
              <Sep />
              <Item onSelect={() => duplicateTableRow(editor, tableRef, row)}><CopyPlus />{tr(lang, "复制行", "Duplicate row")}</Item>
              <Item onSelect={() => duplicateTableColumn(editor, tableRef, col)}><CopyPlus />{tr(lang, "复制列", "Duplicate column")}</Item>
              <Item onSelect={() => clearTableRow(editor, tableRef, row)}><Eraser />{tr(lang, "清空行", "Clear row")}</Item>
              <Item onSelect={() => clearTableColumn(editor, tableRef, col)}><Eraser />{tr(lang, "清空列", "Clear column")}</Item>
              <Sub>
                <SubTrigger><AlignLeft />{tr(lang, "列对齐", "Column alignment")}</SubTrigger>
                <SubContent>
                  <Item onSelect={() => alignTableColumn(editor, tableRef, col, "left")}><AlignLeft />{tr(lang, "左对齐", "Align left")}</Item>
                  <Item onSelect={() => alignTableColumn(editor, tableRef, col, "center")}><AlignCenter />{tr(lang, "居中", "Align center")}</Item>
                  <Item onSelect={() => alignTableColumn(editor, tableRef, col, "right")}><AlignRight />{tr(lang, "右对齐", "Align right")}</Item>
                </SubContent>
              </Sub>
              <Sep />
              <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteRow().run(); }}>
                <Trash2 />{tr(lang, "删除行", "Delete row")}
              </Item>
              <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteColumn().run(); }}>
                <Trash2 />{tr(lang, "删除列", "Delete column")}
              </Item>
            </SubContent>
          </Sub>
        );
      })()}
      {block.node.type.name === "codeBlock" && (
        <Sub>
          <SubTrigger><Code2 />{tr(lang, "代码", "Code")}</SubTrigger>
          <SubContent>
            <Item onSelect={() => void copyText(block.node.textContent)}>
              <Copy />{tr(lang, "复制代码", "Copy code")}
            </Item>
            <Sub>
              <SubTrigger><Code2 />{tr(lang, "语言", "Language")}</SubTrigger>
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
          </SubContent>
        </Sub>
      )}
      {showImage && image && (() => {
        const src = String(image.kind === "image" ? image.node.attrs.src ?? "" : image.node.attrs.target ?? "");
        const caption = String(image.kind === "image" ? image.node.attrs.alt ?? "" : image.node.attrs.caption ?? "");
        return (
          <Sub>
            <SubTrigger><ImageIcon />{tr(lang, "图片", "Image")}</SubTrigger>
            <SubContent>
              <Item onSelect={() => actions.onImageCaption(image.pos, image.kind, caption, image.node)}>
                <Type />{tr(lang, "图注", "Caption")}
              </Item>
              <Item onSelect={() => actions.onReplaceImage(image.pos, image.kind, image.node)}>
                <ImageIcon />{tr(lang, "替换", "Replace")}
              </Item>
              <Item onSelect={() => {
                const a = document.createElement("a");
                a.href = host.vault.resolveAssetUrl(src); a.download = ""; a.click();
              }}>
                <Download />{tr(lang, "下载", "Download")}
              </Item>
              <Item onSelect={() => window.open(host.vault.resolveAssetUrl(src), "_blank", "noopener,noreferrer")}>
                <Maximize2 />{tr(lang, "全屏", "Full screen")}
              </Item>
              <Item onSelect={() =>
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(image.pos, undefined, { ...image.node.attrs, width: null, height: null }),
                )
              }>
                <Paintbrush />{tr(lang, "恢复原始宽度", "Reset width")}
              </Item>
            </SubContent>
          </Sub>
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
          <Sub>
            <SubTrigger><List />{tr(lang, "列表", "List")}</SubTrigger>
            <SubContent>
              <Item onSelect={() => { if (item) addListItemAfter(editor, item); }}>
                <ListPlus />{tr(lang, "添加列表项", "Add list item")}
              </Item>
              {block.node.type.name === "orderedList" && (
                <Item onSelect={() => actions.onOrderedStart(block)}>
                  <ListOrdered />{tr(lang, "有序列表起始编号…", "Ordered list start number…")}
                </Item>
              )}
              <Item onSelect={() => { focusItem(); editor.chain().focus().sinkListItem(itemType).run(); }}>
                <IndentIncrease />{tr(lang, "缩进列表项", "Indent item")}<Shortcut>Tab</Shortcut>
              </Item>
              <Item onSelect={() => { focusItem(); editor.chain().focus().liftListItem(itemType).run(); }}>
                <IndentDecrease />{tr(lang, "取消缩进", "Outdent item")}<Shortcut>⇧Tab</Shortcut>
              </Item>
              <Sep />
              <Item
                className="text-destructive"
                onSelect={() => { if (item) deleteListItem(editor, item); }}
              >
                <Trash2 />{tr(lang, "删除当前列表项", "Delete current list item")}
              </Item>
            </SubContent>
          </Sub>
        );
      })()}
    </>
  );

  // AFFiNE More contents. On the "more" surface the primary actions
  // and kind submenus fold in here too (the toolbar has no other
  // place for them); in the context menu they already sit on top,
  // so the More submenu omits them instead of duplicating.
  const moreItems = (
    <>
      <Item
        onSelect={() =>
          void copyText(selectedText ?? blockMarkdown(editor, block))
        }
      >
        <Copy />{tr(lang, "复制", "Copy")}<Shortcut>⌘C</Shortcut>
      </Item>
      <Item
        onSelect={() => {
          // Cut must not delete before the copy is known to have
          // succeeded — a blocked clipboard would lose the content.
          void (async () => {
            if (selectedText !== null) {
              const { from, to } = selection;
              if (!(await copyText(selectedText))) return;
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
            } else if (await copyText(blockMarkdown(editor, block))) {
              // deleteBlock revalidates the captured pos internally.
              deleteBlock(editor, block);
            }
          })();
        }}
      >
        <Scissors />{tr(lang, "剪切", "Cut")}<Shortcut>⌘X</Shortcut>
      </Item>
      <Item onSelect={() => pasteBlock(editor, host)}>
        <ClipboardPaste />{tr(lang, "粘贴", "Paste")}<Shortcut>⌘V</Shortcut>
      </Item>
      <Item onSelect={() => void copyText(blockMarkdown(editor, block))}>
        <FileCode2 />{tr(lang, "复制为 Markdown", "Copy as Markdown")}
      </Item>
      <Item onSelect={() => duplicateBlock(editor, block)}><CopyPlus />{tr(lang, "复制块", "Duplicate")}<Shortcut>⌘D</Shortcut></Item>
      <Sep />
      {surface === "more" && (
        <>
          <Item onSelect={() => actions.onConvertToPage(block)}>
            <FilePlus2 />{tr(lang, "转换为页面", "Turn into page")}
          </Item>
          <Item onSelect={() => insertParagraphAfter(editor, block)}>
            <Plus />{tr(lang, "在下方插入块", "Insert block below")}
          </Item>
        </>
      )}
      <Item onSelect={() => moveBlock(editor, block, -1)}><ArrowUp />{tr(lang, "上移块", "Move up")}<Shortcut>⌘⇧↑</Shortcut></Item>
      <Item onSelect={() => moveBlock(editor, block, 1)}><ArrowDown />{tr(lang, "下移块", "Move down")}<Shortcut>⌘⇧↓</Shortcut></Item>
      <Item onSelect={() => actions.onMoveTo(block)}>
        <MoveRight />{tr(lang, "移动到…", "Move to…")}
      </Item>
      {surface === "more" && hasKindMenu && (
        <>
          <Sep />
          {kindSubmenus}
        </>
      )}
      <Sep />
      <Item onSelect={() => actions.onSourceEdit(block)}>
        <SquarePen />{tr(lang, "源码编辑此块", "Edit block source")}
      </Item>
      <Sep />
      <Item
        className="text-destructive"
        onSelect={() => deleteBlock(editor, block)}
      >
        <Trash2 />{tr(lang, "删除", "Delete")}<Shortcut>⌫</Shortcut>
      </Item>
    </>
  );

  if (surface === "more") return moreItems;
  if (surface === "overflow") {
    // The icon toolbar already carries Copy / Duplicate / Move up /
    // Move down / Insert below / Source / Delete; More holds only
    // the rest, in the same relative order as moreItems.
    return (
      <>
        <Item
          onSelect={() => {
            // Same cut as moreItems: with a block-range selection
            // selectedText is null and the whole block is cut.
            if (selectedText !== null) {
              void (async () => {
                const { from, to } = selection;
                if (!(await copyText(selectedText))) return;
                const now = editor.state.selection;
                if (now.from === from && now.to === to) {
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
              })();
            } else {
              cutBlocks(editor, [block]);
            }
          }}
        >
          <Scissors />{tr(lang, "剪切", "Cut")}<Shortcut>⌘X</Shortcut>
        </Item>
        <Item onSelect={() => pasteBlock(editor, host)}>
          <ClipboardPaste />{tr(lang, "粘贴", "Paste")}<Shortcut>⌘V</Shortcut>
        </Item>
        <Item onSelect={() => void copyText(blockMarkdown(editor, block))}>
          <FileCode2 />{tr(lang, "复制为 Markdown", "Copy as Markdown")}
        </Item>
        <Item onSelect={() => actions.onConvertToPage(block)}>
          <FilePlus2 />{tr(lang, "转换为页面", "Turn into page")}
        </Item>
        <Item onSelect={() => actions.onMoveTo(block)}>
          <MoveRight />{tr(lang, "移动到…", "Move to…")}
        </Item>
        {hasKindMenu && (
          <>
            <Sep />
            {kindSubmenus}
          </>
        )}
      </>
    );
  }

  return (
    <>
      <Sub>
        <SubTrigger><Repeat2 />{tr(lang, "转换为", "Turn into")}</SubTrigger>
        <SubContent>
          {TURN_INTO.map((entry) => (
            <Item
              key={entry.id}
              disabled={!canTurnInto(editor.schema, block.node, entry.id)}
              onSelect={() => turnInto(editor, block, entry.id)}
            >
              <entry.icon />{tr(lang, entry.zh, entry.en)}
            </Item>
          ))}
        </SubContent>
      </Sub>
      <Item onSelect={() => actions.onConvertToPage(block)}>
        <FilePlus2 />{tr(lang, "转换为页面", "Turn into page")}
      </Item>
      <Item onSelect={() => insertParagraphAfter(editor, block)}>
        <Plus />{tr(lang, "在下方插入块", "Insert block below")}
      </Item>
      {hasKindMenu && (
        <>
          <Sep />
          {kindSubmenus}
        </>
      )}
      <Sep />
      <Sub>
        <SubTrigger><Ellipsis />{tr(lang, "更多", "More")}</SubTrigger>
        <SubContent>{moreItems}</SubContent>
      </Sub>
    </>
  );
}
