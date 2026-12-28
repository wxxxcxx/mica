// Block menu body shared by the drag handle, right-click and
// mobile long-press (official shadcn Dropdown/Context primitives;
// overlay only, never changes block layout).
import { type Editor } from "@tiptap/core";
import type { EditorHost } from "../host";
import { loadCodeWrap, saveCodeWrap } from "@/lib/blockTools";
import { tr } from "@/lib/i18n";
import { cellSelectionTsv, clearCellSelection } from "../tablesel";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../../ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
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
  deleteCapturedBlocks,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectedBlocks,
} from "../selection";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { type Node as PMNode } from "@tiptap/pm/model";
import {
  TURN_INTO,
  copyText,
  pasteFromClipboard,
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

/** Shared menu body; `variant` picks shadcn Dropdown vs Context primitives. */
export function BlockMenuItems({
  editor,
  block,
  host,
  actions,
  variant,
  atPos,
}: {
  editor: Editor;
  block: BlockRef;
  host: EditorHost;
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
              if (!(await copyText(selectedText ?? "", host))) return;
              // Delete the captured blocks, not whatever selection is
              // active after the clipboard write resolves.
              if (!deleteCapturedBlocks(editor, captured)) {
                host.ui.toast(
                  tr(host.session.lang, "块已变化，未删除（已复制）", "Blocks changed; not deleted (copied)"),
                  "error",
                );
              }
            })();
          }}
        >
          {tr(host.session.lang, `剪切 ${rangeBlocks.length} 个块`, `Cut ${rangeBlocks.length} blocks`)}
        </Item>
        <Item onSelect={() => void copyText(selectedText ?? "", host)}>
          {tr(host.session.lang, `复制 ${rangeBlocks.length} 个块`, `Copy ${rangeBlocks.length} blocks`)}
        </Item>
        <Item onSelect={() => duplicateSelectedBlocks(editor)}>
          {tr(host.session.lang, "复制块", "Duplicate")}
        </Item>
        <Item onSelect={() => moveSelectedBlocks(editor, -1)}>
          {tr(host.session.lang, "上移块", "Move up")}
        </Item>
        <Item onSelect={() => moveSelectedBlocks(editor, 1)}>
          {tr(host.session.lang, "下移块", "Move down")}
        </Item>
        <Sep />
        <Sub>
          <SubTrigger>
            {tr(host.session.lang, `转换为（${rangeBlocks.length} 个块）`, `Turn into (${rangeBlocks.length} blocks)`)}
          </SubTrigger>
          <SubContent>
            {TURN_INTO.map((entry) => (
              <Item
                key={entry.id}
                disabled={!canTurnIntoBlocks(editor.schema, rangeBlocks, entry.id)}
                onSelect={() => runTurnIntoBlocks({ editor, blocks: rangeBlocks, id: entry.id, host })}
              >
                {tr(host.session.lang, entry.zh, entry.en)}
              </Item>
            ))}
          </SubContent>
        </Sub>
        <Item className="text-destructive" onSelect={() => deleteSelectedBlocks(editor)}>
          {tr(host.session.lang, "删除选中块", "Delete selected blocks")}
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
              if (!(await copyText(selectedText, host))) return;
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
            } else if (await copyText(blockMarkdown(editor, block), host)) {
              // deleteBlock revalidates the captured pos internally.
              deleteBlock(editor, block);
            }
          })();
        }}
      >
        {tr(host.session.lang, "剪切", "Cut")}
      </Item>
      <Item
        onSelect={() =>
          void copyText(selectedText ?? blockMarkdown(editor, block), host)
        }
      >
        {tr(host.session.lang, "复制", "Copy")}
      </Item>
      <Item
        onSelect={() =>
          pasteFromClipboard({
            editor,
            host,
            messages: {
              readBlocked: [
                "无法读取剪贴板，请用 Cmd/Ctrl+V",
                "Clipboard read blocked; use Cmd/Ctrl+V",
              ],
              selectionMoved: ["光标已移动，粘贴已取消", "Cursor moved; paste cancelled"],
            },
          })
        }
      >
        {tr(host.session.lang, "粘贴", "Paste")}
      </Item>
      <Sep />
      <Sub>
        <SubTrigger>{tr(host.session.lang, "转换为", "Turn into")}</SubTrigger>
        <SubContent>
          {TURN_INTO.map((entry) => (
            <Item
              key={entry.id}
              disabled={!canTurnInto(editor.schema, block.node, entry.id)}
              onSelect={() => turnInto(editor, block, entry.id)}
            >
              {tr(host.session.lang, entry.zh, entry.en)}
            </Item>
          ))}
        </SubContent>
      </Sub>
      <Item onSelect={() => actions.onConvertToPage(block)}>
        {tr(host.session.lang, "转换为页面", "Turn into page")}
      </Item>
      <Item onSelect={() => actions.onMoveTo(block)}>
        {tr(host.session.lang, "移动到…", "Move to…")}
      </Item>
      <Sep />
      <Item onSelect={() => insertParagraphAfter(editor, block)}>
        {tr(host.session.lang, "在下方插入块", "Insert block below")}
      </Item>
      <Item onSelect={() => moveBlock(editor, block, -1)}>{tr(host.session.lang, "上移块", "Move up")}</Item>
      <Item onSelect={() => moveBlock(editor, block, 1)}>{tr(host.session.lang, "下移块", "Move down")}</Item>
      <Item onSelect={() => duplicateBlock(editor, block)}>{tr(host.session.lang, "复制块", "Duplicate")}</Item>
      <Item onSelect={() => void copyText(blockMarkdown(editor, block), host)}>
        {tr(host.session.lang, "复制为 Markdown", "Copy as Markdown")}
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
              {tr(host.session.lang, "表格：在下方插入行", "Table: insert row below")}
            </Item>
            <Item onSelect={() => { selectCell(row, col); editor.chain().focus().addColumnAfter().run(); }}>
              {tr(host.session.lang, "表格：在右侧插入列", "Table: insert column right")}
            </Item>
            <Item onSelect={() => duplicateTableRow(editor, tableRef, row)}>{tr(host.session.lang, "表格：复制行", "Table: duplicate row")}</Item>
            <Item onSelect={() => duplicateTableColumn(editor, tableRef, col)}>{tr(host.session.lang, "表格：复制列", "Table: duplicate column")}</Item>
            <Item onSelect={() => clearTableRow(editor, tableRef, row)}>{tr(host.session.lang, "表格：清空行", "Table: clear row")}</Item>
            <Item onSelect={() => clearTableColumn(editor, tableRef, col)}>{tr(host.session.lang, "表格：清空列", "Table: clear column")}</Item>
            <Sub>
              <SubTrigger>{tr(host.session.lang, "表格：列对齐", "Table: column alignment")}</SubTrigger>
              <SubContent>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "left")}>{tr(host.session.lang, "左对齐", "Align left")}</Item>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "center")}>{tr(host.session.lang, "居中", "Align center")}</Item>
                <Item onSelect={() => alignTableColumn(editor, tableRef, col, "right")}>{tr(host.session.lang, "右对齐", "Align right")}</Item>
              </SubContent>
            </Sub>
            <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteRow().run(); }}>
              {tr(host.session.lang, "表格：删除行", "Table: delete row")}
            </Item>
            <Item className="text-destructive" onSelect={() => { selectCell(row, col); editor.chain().focus().deleteColumn().run(); }}>
              {tr(host.session.lang, "表格：删除列", "Table: delete column")}
            </Item>
          </>
        );
      })()}
      {block.node.type.name === "codeBlock" && (
        <>
          <Sep />
          <Item onSelect={() => void copyText(block.node.textContent, host)}>
            {tr(host.session.lang, "代码：复制代码", "Code: copy code")}
          </Item>
          <Item onSelect={() => { saveCodeWrap(!loadCodeWrap()); host.ui.toast(tr(host.session.lang, "换行偏好已切换（重新打开生效）", "Wrap preference toggled (applies on reopen)")); }}>
            {tr(host.session.lang, "代码：切换自动换行", "Code: toggle wrap")}
          </Item>
          <Sub>
            <SubTrigger>{tr(host.session.lang, "代码：语言", "Code: language")}</SubTrigger>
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
              {tr(host.session.lang, "图片：图注", "Image: caption")}
            </Item>
            <Item onSelect={() => actions.onReplaceImage(image.pos, image.kind, image.node)}>
              {tr(host.session.lang, "图片：替换", "Image: replace")}
            </Item>
            <Item onSelect={() => {
              const a = document.createElement("a");
              a.href = host.vault.resolveAssetUrl(src); a.download = ""; a.click();
            }}>
              {tr(host.session.lang, "图片：下载", "Image: download")}
            </Item>
            <Item onSelect={() => window.open(host.vault.resolveAssetUrl(src), "_blank", "noopener,noreferrer")}>
              {tr(host.session.lang, "图片：全屏", "Image: full screen")}
            </Item>
            <Item onSelect={() =>
              editor.view.dispatch(
                editor.state.tr.setNodeMarkup(image.pos, undefined, { ...image.node.attrs, width: null, height: null }),
              )
            }>
              {tr(host.session.lang, "图片：恢复原始宽度", "Image: reset width")}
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
              {tr(host.session.lang, "添加列表项", "Add list item")}
            </Item>
            <Item
              className="text-destructive"
              onSelect={() => { if (item) deleteListItem(editor, item); }}
            >
              {tr(host.session.lang, "删除当前列表项", "Delete current list item")}
            </Item>
            {block.node.type.name === "orderedList" && (
              <Item onSelect={() => actions.onOrderedStart(block)}>
                {tr(host.session.lang, "有序列表起始编号…", "Ordered list start number…")}
              </Item>
            )}
            <Item onSelect={() => { focusItem(); editor.chain().focus().sinkListItem(itemType).run(); }}>
              {tr(host.session.lang, "缩进列表项", "Indent item")}
            </Item>
            <Item onSelect={() => { focusItem(); editor.chain().focus().liftListItem(itemType).run(); }}>
              {tr(host.session.lang, "取消缩进", "Outdent item")}
            </Item>
          </>
        );
      })()}
      <Sep />
      <Item onSelect={() => actions.onSourceEdit(block)}>
        {tr(host.session.lang, "源码编辑此块", "Edit block source")}
      </Item>
      <Item
        className="text-destructive"
        onSelect={() => deleteBlock(editor, block)}
      >
        {tr(host.session.lang, "删除", "Delete")}
      </Item>
    </>
  );
}
