// Table row/column handles + add-row/add-column bars (replication doc §8).
// Everything is absolutely positioned over the table; nothing here takes
// layout space, so the table never shifts when handles appear.
//
// Row/column menus follow AFFiNE's core set (affine-interaction-spec
// T8/T10): Insert / Duplicate / Clear contents / Delete. AFFiNE's
// Background color + Clear style are omitted (Mica cells have no
// background color) and Move Up/Down/Left/Right is omitted because
// dragging the handle reorders (AFFiNE T11). Column alignment is a
// Mica-only extra (Markdown column alignment), so it folds into a
// submenu instead of taking three top-level slots.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, CopyPlus, Eraser, GripHorizontal, GripVertical, Maximize2, Plus, Trash2, X } from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  alignTableColumn,
  clearTableColumn,
  clearTableRow,
  duplicateTableColumn,
  duplicateTableRow,
  moveTableColumn,
  moveTableRow,
  resizeTable,
  tableAt,
  tableAtPos,
  type TableRef,
} from "./blockops";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { BodyPortal } from "../ui";

type Geometry = {
  table: TableRef;
  left: number;
  top: number;
  width: number;
  height: number;
  rows: { top: number; height: number }[];
  cols: { left: number; width: number }[];
};

type GeometryCache = {
  pos: number;
  node: TableRef["node"];
  wrapWidth: number;
  left: number;
  top: number;
  width: number;
  height: number;
  rows: Geometry["rows"];
  cols: Geometry["cols"];
};

function measure(
  editor: Editor,
  wrap: HTMLElement,
  hoverPos: number | null,
  cache?: { current: GeometryCache | null },
): Geometry | null {
  // Hover wins over cursor position (Notion shows the controls for
  // the table under the pointer); the cursor's table is the fallback
  // so keyboard-only editing still gets handles.
  const table =
    (hoverPos !== null ? tableAtPos(editor, hoverPos) : null) ?? tableAt(editor);
  if (!table) return null;
  const dom = editor.view.nodeDOM(table.pos) as HTMLElement | null;
  const tableEl = dom?.tagName === "TABLE" ? dom : dom?.querySelector("table");
  if (!tableEl) return null;
  const wrapRect = wrap.getBoundingClientRect();
  const rect = tableEl.getBoundingClientRect();
  const left = rect.left - wrapRect.left;
  const top = rect.top - wrapRect.top;
  // Selection moves inside the same table re-render the overlay;
  // row/column geometry only changes with the table node, its
  // position/size, or the wrap width, so reuse it then instead of
  // measuring every row and cell per keystroke.
  const hit = cache?.current;
  if (
    hit &&
    hit.pos === table.pos &&
    hit.node.eq(table.node) &&
    hit.wrapWidth === wrapRect.width &&
    hit.left === left &&
    hit.top === top &&
    hit.width === rect.width &&
    hit.height === rect.height
  ) {
    return { table, left, top, width: rect.width, height: rect.height, rows: hit.rows, cols: hit.cols };
  }
  const rows = [...tableEl.querySelectorAll("tr")].map((row) => {
    const r = row.getBoundingClientRect();
    return { top: r.top - wrapRect.top, height: r.height };
  });
  const firstRow = tableEl.querySelector("tr");
  const cols = firstRow
    ? [...firstRow.children].map((cell) => {
        const r = cell.getBoundingClientRect();
        return { left: r.left - wrapRect.left, width: r.width };
      })
    : [];
  if (cache) {
    cache.current = {
      pos: table.pos,
      node: table.node,
      wrapWidth: wrapRect.width,
      left,
      top,
      width: rect.width,
      height: rect.height,
      rows,
      cols,
    };
  }
  return { table, left, top, width: rect.width, height: rect.height, rows, cols };
}

export function TableOverlay({
  editor,
  wrapRef,
}: {
  editor: Editor;
  wrapRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { lang } = useTranslation();
  const [tick, setTick] = useState(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [hoverPos, setHoverPos] = useState<number | null>(null);
  const hoverPosRef = useRef<number | null>(null);
  const geometryCacheRef = useRef<GeometryCache | null>(null);
  const [openHandle, setOpenHandle] = useState<string | null>(null);
  const dragMovedRef = useRef(false);
  const [cornerDrag, setCornerDrag] = useState<{ rows: number; cols: number } | null>(null);

  // A drag in flight when the note switches (editor recreated) or the
  // overlay unmounts must not leak window listeners that later act on
  // a destroyed editor.
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [editor],
  );
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenHostRef = useRef<HTMLDivElement>(null);

  // Esc closes the fullscreen table view.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  // Mirror the live table into the fullscreen overlay. Re-cloned on every
  // editor transaction (tick) so edits made before toggling stay cached.
  useEffect(() => {
    if (!fullscreen) return;
    const fullscreenHost = fullscreenHostRef.current;
    if (!fullscreenHost) return;
    const table = tableAt(editor);
    if (!table) return;
    const dom = editor.view.nodeDOM(table.pos) as HTMLElement | null;
    const tableEl = dom?.tagName === "TABLE" ? dom : dom?.querySelector("table");
    if (!tableEl) return;
    const clone = tableEl.cloneNode(true) as HTMLElement;
    clone.removeAttribute("style");
    clone.className = "mica-table-fullscreen-table";
    fullscreenHost.replaceChildren(clone);
  }, [fullscreen, editor, tick]);
  // Only the handle for the row and column under the pointer is shown
  // (Notion-style); the pointer near the border lines counts as hover
  // so the handle can be reached once it appears.
  const [hoverHandle, setHoverHandle] = useState<{ row: number | null; col: number | null }>({
    row: null,
    col: null,
  });
  const hoverHandleRef = useRef(hoverHandle);
  useEffect(() => {
    // Only re-render (and thus measure) while a table is hovered,
    // contains the selection, or is fullscreen; typing elsewhere in
    // a long note must not pay table geometry per keystroke.
    let wasActive = false;
    const update = () => {
      const active =
        hoverPosRef.current !== null || tableAt(editor) !== null;
      if (active || wasActive) setTick((value) => value + 1);
      wasActive = active;
    };
    const onResize = () => {
      if (hoverPosRef.current !== null || tableAt(editor) !== null) {
        setTick((value) => value + 1);
      }
    };
    editor.on("selectionUpdate", update);
    editor.on("transaction", update);
    window.addEventListener("resize", onResize);
    // A wide table scrolls inside its wrapper; the overlay geometry is
    // measured from cell rects, so re-measure on scroll (capture catches
    // the wrapper and any ancestor scroller) or handles drift off-cell.
    const wrap = wrapRef.current;
    wrap?.addEventListener("scroll", onResize, true);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("transaction", update);
      window.removeEventListener("resize", onResize);
      wrap?.removeEventListener("scroll", onResize, true);
    };
  }, [editor]);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const HANDLE_TOLERANCE = 12;
    const apply = (next: { row: number | null; col: number | null }) => {
      const prev = hoverHandleRef.current;
      if (prev.row === next.row && prev.col === next.col) return;
      hoverHandleRef.current = next;
      setHoverHandle(next);
    };
    const onMove = (event: PointerEvent) => {
      // Which table is under the pointer (if any)? Resolve through
      // the DOM so hover works before the cursor ever enters it.
      const target = event.target as HTMLElement | null;
      // Pointer over the overlay controls themselves (handles/bars
      // sit outside the table element) keeps the current hover table.
      if (target?.closest?.(".mica-table-overlay")) {
        const geo = measure(editor, wrap, hoverPosRef.current, geometryCacheRef);
        if (geo) {
          const rect = wrap.getBoundingClientRect();
          const x = event.clientX - rect.left;
          const y = event.clientY - rect.top;
          const row = geo.rows.findIndex((r) => y >= r.top && y <= r.top + r.height);
          const col = geo.cols.findIndex((c) => x >= c.left && x <= c.left + c.width);
          apply({ row: row >= 0 ? row : null, col: col >= 0 ? col : null });
        }
        return;
      }
      const tableEl = target?.closest?.("table");
      let nextHover: number | null = null;
      if (tableEl && editor.view.dom.contains(tableEl)) {
        try {
          const inside = editor.view.posAtDOM(tableEl, 0);
          const $pos = editor.state.doc.resolve(inside);
          for (let depth = $pos.depth; depth > 0; depth -= 1) {
            if ($pos.node(depth).type.name === "table") {
              nextHover = $pos.before(depth);
              break;
            }
          }
        } catch {
          nextHover = null;
        }
      }
      if (nextHover !== hoverPosRef.current) {
        hoverPosRef.current = nextHover;
        setHoverPos(nextHover);
      }
      if (nextHover === null && hoverPosRef.current === null) {
        apply({ row: null, col: null });
        return;
      }
      const geo = measure(editor, wrap, nextHover ?? hoverPosRef.current, geometryCacheRef);
      if (!geo) {
        apply({ row: null, col: null });
        return;
      }
      const rect = wrap.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const inX = x >= geo.left - HANDLE_TOLERANCE && x <= geo.left + geo.width + HANDLE_TOLERANCE;
      const inY = y >= geo.top - HANDLE_TOLERANCE && y <= geo.top + geo.height + HANDLE_TOLERANCE;
      const row = inX ? geo.rows.findIndex((r) => y >= r.top && y <= r.top + r.height) : -1;
      const col = inY ? geo.cols.findIndex((c) => x >= c.left && x <= c.left + c.width) : -1;
      apply({ row: row >= 0 ? row : null, col: col >= 0 ? col : null });
    };
    const onLeave = () => {
      apply({ row: null, col: null });
      hoverPosRef.current = null;
      setHoverPos(null);
    };
    wrap.addEventListener("pointermove", onMove);
    wrap.addEventListener("pointerleave", onLeave);
    return () => {
      wrap.removeEventListener("pointermove", onMove);
      wrap.removeEventListener("pointerleave", onLeave);
    };
  }, [editor, wrapRef]);

  const wrap = wrapRef.current;
  if (!wrap) return null;
  const geo = measure(editor, wrap, hoverPos, geometryCacheRef);
  if (!geo) return null;
  const { table } = geo;

  const dragReorder = (kind: "row" | "col", from: number) => (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    // The Radix menu trigger toggles on pointerdown, which fought
    // drag-reorder (menu opened, then the drag moved rows under it).
    // Cancelling pointerdown suppresses the trigger; the menu opens
    // from the click handler when the press was not a drag.
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    dragMovedRef.current = false;
    const move = (moveEvent: PointerEvent) => {
      if (Math.abs(moveEvent.clientX - startX) + Math.abs(moveEvent.clientY - startY) > 6) {
        moved = true;
        dragMovedRef.current = true;
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    const cancel = () => cleanup();
    const up = (upEvent: PointerEvent) => {
      cleanup();
      if (!moved) return;
      const wrapRect = wrap.getBoundingClientRect();
      if (kind === "row") {
        const y = upEvent.clientY - wrapRect.top;
        const to = geo.rows.findIndex((row) => y >= row.top && y <= row.top + row.height);
        if (to >= 0) moveTableRow(editor, table, from, to);
      } else {
        const x = upEvent.clientX - wrapRect.left;
        const to = geo.cols.findIndex((col) => x >= col.left && x <= col.left + col.width);
        if (to >= 0) moveTableColumn(editor, table, from, to);
      }
    };
    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  const selectCell = (row: number, col: number) => {
    // Position the cursor in the target cell so stock table commands apply.
    let pos = table.pos + 1;
    table.node.forEach((rowNode, rowOffset, rowIndex) => {
      if (rowIndex !== row) return;
      rowNode.forEach((cell, cellOffset, colIndex) => {
        if (colIndex === col) pos = table.pos + 1 + rowOffset + 1 + cellOffset + 2;
        void cell;
      });
    });
    editor.chain().focus().setTextSelection(pos).run();
  };

  return (
    <div className="mica-table-overlay" aria-hidden={false}>
      {/* add column (right) / add row (bottom) bars: sit in the table's
          own margin (10px) instead of projecting over the next block.
          The corner button sits exactly at their intersection, sized
          like the bars so all three line up. */}
      <button
        type="button"
        className="mica-table-corner"
        style={{ left: geo.left + geo.width, top: geo.top + geo.height }}
        title={tr(
          lang,
          "拖拽增删行列，点击全屏查看",
          "Drag to add/remove rows and columns, click for full screen",
        )}
        aria-label={tr(
          lang,
          "拖拽增删行列，点击全屏查看表格",
          "Drag to resize table, click to view full screen",
        )}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          const startX = event.clientX;
          const startY = event.clientY;
          const rowHeight = geo.height / Math.max(1, geo.rows.length);
          const colWidth = geo.width / Math.max(1, geo.cols.length);
          let target = { rows: geo.rows.length, cols: geo.cols.length };
          dragMovedRef.current = false;
          const move = (moveEvent: PointerEvent) => {
            const dx = moveEvent.clientX - startX;
            const dy = moveEvent.clientY - startY;
            if (Math.abs(dx) + Math.abs(dy) > 6) dragMovedRef.current = true;
            if (!dragMovedRef.current) return;
            target = {
              rows: Math.max(1, geo.rows.length + Math.round(dy / rowHeight)),
              cols: Math.max(1, geo.cols.length + Math.round(dx / colWidth)),
            };
            setCornerDrag(target);
          };
          const cleanup = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", cancel);
            if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
            setCornerDrag(null);
          };
          const cancel = () => cleanup();
          const up = () => {
            const wasDrag = dragMovedRef.current;
            cleanup();
            if (wasDrag) resizeTable(editor, table, target.rows, target.cols);
          };
          dragCleanupRef.current?.();
          dragCleanupRef.current = cleanup;
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
          window.addEventListener("pointercancel", cancel);
        }}
        onClick={() => {
          if (dragMovedRef.current) {
            dragMovedRef.current = false;
            return;
          }
          setFullscreen(true);
        }}
      >
        <Maximize2 className="size-2" />
      </button>
      {cornerDrag && (
        <span
          className="mica-table-corner-preview"
          style={{ left: geo.left + geo.width + 14, top: geo.top + geo.height }}
          aria-hidden="true"
        >
          {cornerDrag.rows} × {cornerDrag.cols}
        </span>
      )}
      {fullscreen && (
        <BodyPortal>
          <div
            className="mica-table-fullscreen"
            role="dialog"
            aria-modal="true"
            aria-label={tr(lang, "全屏表格", "Table full screen")}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setFullscreen(false);
            }}
          >
            <button
              type="button"
              className="mica-table-fullscreen-close"
              aria-label={tr(lang, "关闭全屏", "Close full screen")}
              title={tr(lang, "关闭全屏", "Close full screen")}
              onClick={() => setFullscreen(false)}
            >
              <X className="size-4" />
            </button>
            <div className="mica-table-fullscreen-inner" ref={fullscreenHostRef} />
          </div>
        </BodyPortal>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        className="mica-table-add col transition-[opacity,background-color,color,transform] motion-safe:active:scale-95"
        style={{ left: geo.left + geo.width, top: geo.top, height: geo.height }}
        aria-label={tr(lang, "添加列", "Add column")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          selectCell(0, geo.cols.length - 1);
          editor.chain().focus().addColumnAfter().run();
        }}
      >
        <Plus className="size-2.5" />
      </Button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>
          {tr(lang, "添加列", "Add column")}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        className="mica-table-add row transition-[opacity,background-color,color,transform] motion-safe:active:scale-95"
        style={{ left: geo.left, top: geo.top + geo.height, width: geo.width }}
        aria-label={tr(lang, "添加行", "Add row")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          selectCell(geo.rows.length - 1, 0);
          editor.chain().focus().addRowAfter().run();
        }}
      >
        <Plus className="size-2.5" />
      </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {tr(lang, "添加行", "Add row")}
        </TooltipContent>
      </Tooltip>

      {geo.rows.map((row, rowIndex) => (
        <DropdownMenu
          key={`row-${rowIndex}`}
          open={openHandle === `row-${rowIndex}`}
          onOpenChange={(open) => setOpenHandle(open ? `row-${rowIndex}` : null)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={`mica-table-handle row size-[22px] motion-safe:active:scale-90 ${hoverHandle.row === rowIndex ? "is-visible" : ""}`}
              style={{ left: geo.left - 11, top: row.top + row.height / 2 - 11 }}
              aria-label={tr(lang, `第 ${rowIndex + 1} 行操作`, `Row ${rowIndex + 1} actions`)}
              onPointerDown={dragReorder("row", rowIndex)}
              onClick={() => {
                if (dragMovedRef.current) {
                  dragMovedRef.current = false;
                  return;
                }
                selectCell(rowIndex, Math.min(table.col, geo.cols.length - 1));
                setOpenHandle(`row-${rowIndex}`);
              }}
            >
              <GripVertical className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={6}>
              {tr(lang, "行操作（拖拽重排）", "Row actions (drag to reorder)")}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => { selectCell(rowIndex, 0); editor.chain().focus().addRowBefore().run(); }}>
              <ArrowUpToLine />{tr(lang, "在上方插入行", "Insert row above")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { selectCell(rowIndex, 0); editor.chain().focus().addRowAfter().run(); }}>
              <ArrowDownToLine />{tr(lang, "在下方插入行", "Insert row below")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => duplicateTableRow(editor, table, rowIndex)}>
              <CopyPlus />{tr(lang, "复制行", "Duplicate row")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => clearTableRow(editor, table, rowIndex)}>
              <Eraser />{tr(lang, "清空行", "Clear row")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => { selectCell(rowIndex, 0); editor.chain().focus().deleteRow().run(); }}
            >
              <Trash2 />{tr(lang, "删除行", "Delete row")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ))}

      {geo.cols.map((col, colIndex) => (
        <DropdownMenu
          key={`col-${colIndex}`}
          open={openHandle === `col-${colIndex}`}
          onOpenChange={(open) => setOpenHandle(open ? `col-${colIndex}` : null)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={`mica-table-handle col size-[22px] motion-safe:active:scale-90 ${hoverHandle.col === colIndex ? "is-visible" : ""}`}
              style={{ left: col.left + col.width / 2 - 11, top: geo.top - 11 }}
              aria-label={tr(lang, `第 ${colIndex + 1} 列操作`, `Column ${colIndex + 1} actions`)}
              onPointerDown={dragReorder("col", colIndex)}
              onClick={() => {
                if (dragMovedRef.current) {
                  dragMovedRef.current = false;
                  return;
                }
                selectCell(Math.min(table.row, geo.rows.length - 1), colIndex);
                setOpenHandle(`col-${colIndex}`);
              }}
            >
              <GripHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {tr(lang, "列操作（拖拽重排）", "Column actions (drag to reorder)")}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={() => { selectCell(0, colIndex); editor.chain().focus().addColumnBefore().run(); }}>
              <ArrowLeftToLine />{tr(lang, "在左侧插入列", "Insert column left")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { selectCell(0, colIndex); editor.chain().focus().addColumnAfter().run(); }}>
              <ArrowRightToLine />{tr(lang, "在右侧插入列", "Insert column right")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => duplicateTableColumn(editor, table, colIndex)}>
              <CopyPlus />{tr(lang, "复制列", "Duplicate column")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => clearTableColumn(editor, table, colIndex)}>
              <Eraser />{tr(lang, "清空列", "Clear column")}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <AlignCenter />{tr(lang, "列对齐", "Column alignment")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onSelect={() => alignTableColumn(editor, table, colIndex, "left")}>
                  <AlignLeft />{tr(lang, "左对齐", "Align left")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => alignTableColumn(editor, table, colIndex, "center")}>
                  <AlignCenter />{tr(lang, "居中", "Align center")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => alignTableColumn(editor, table, colIndex, "right")}>
                  <AlignRight />{tr(lang, "右对齐", "Align right")}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onSelect={() => { selectCell(0, colIndex); editor.chain().focus().deleteColumn().run(); }}
            >
              <Trash2 />{tr(lang, "删除列", "Delete column")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </div>
  );
}
