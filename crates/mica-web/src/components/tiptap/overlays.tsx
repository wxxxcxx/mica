// Overlay tools that must never take layout space: fold triangles for
// nested list items (localStorage view state, doc §6-7) and the
// drag/add/delete tools for the hovered or caret list item (doc §7).
// Dragging only measures geometry and paints a drop indicator; the
// reorder itself is one document transaction on drop (data-driven,
// docs/design/extension-points.md).
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { ChevronDown, ChevronRight, GripVertical, Plus, Trash2 } from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { TextSelection } from "@tiptap/pm/state";
import {
  foldPluginKey,
  foldablesIn,
  foldedRanges,
  loadFolded,
  saveFolded,
} from "./missing";
import {
  addListItemAfter,
  currentListItem,
  deleteListItem,
  listItemDropBoundary,
  moveListItem,
  moveListItemToBoundary,
  revalidateListItem,
  type ListItemRef,
} from "./blockops";
import type { EditorHost } from "./host";

/**
 * Re-render triggers for overlays, kept as narrow as each overlay
 * allows: fold triangles only move when the document, viewport, or
 * scroll position changes (selection moves used to re-measure every
 * foldable on every keystroke/click in long notes); list-item tools
 * only exist while the selection is in a list item.
 */
function useEditorTick(editor: Editor, mode: "fold" | "list") {
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    let wasActive = false;
    const update = () => setTick((value) => value + 1);
    const throttled = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        update();
      });
    };
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (mode === "fold") {
        if (transaction.docChanged) update();
        return;
      }
      const active = currentListItem(editor) !== null;
      if (active || wasActive) update();
      wasActive = active;
    };
    editor.on("transaction", onTransaction);
    window.addEventListener("resize", throttled);
    if (mode === "fold") window.addEventListener("scroll", throttled, true);
    return () => {
      editor.off("transaction", onTransaction);
      window.removeEventListener("resize", throttled);
      window.removeEventListener("scroll", throttled, true);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [editor, mode]);
}

export function FoldOverlay({
  editor,
  host,
  wrapRef,
}: {
  editor: Editor;
  host: EditorHost;
  wrapRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { lang } = useTranslation();
  useEditorTick(editor, "fold");
  const [folded, setFolded] = useState<Set<string>>(() => loadFolded(host.session.notePath));
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  const foldablesCacheRef = useRef<{
    doc: Editor["state"]["doc"];
    items: ReturnType<typeof foldablesIn>;
  } | null>(null);

  // Push view state into the decoration plugin (meta-only transaction:
  // no doc change, so opening a note never rewrites it).
  useEffect(() => {
    if (editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(foldPluginKey, folded));
  }, [editor, folded]);

  // The plugin auto-expands a fold when the cursor enters its hidden
  // range (no blind typing); adopt that state back so the triangle and
  // localStorage agree with what is on screen.
  useEffect(() => {
    const sync = () => {
      const pluginFolded = foldPluginKey.getState(editor.state);
      if (!pluginFolded) return;
      const current = foldedRef.current;
      if (
        pluginFolded.size === current.size &&
        [...pluginFolded].every((key) => current.has(key))
      ) {
        return;
      }
      saveFolded(host.session.notePath, pluginFolded);
      setFolded(new Set(pluginFolded));
    };
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor, host.session.notePath]);

  const wrap = wrapRef.current;
  if (!wrap) return null;
  const wrapRect = wrap.getBoundingClientRect();
  const hidden = foldedRanges(editor.state.doc, folded);
  // foldablesIn walks the whole document; cache it per doc identity
  // so scroll/resize re-renders only re-measure, never rescan.
  if (foldablesCacheRef.current?.doc !== editor.state.doc) {
    foldablesCacheRef.current = {
      doc: editor.state.doc,
      items: foldablesIn(editor.state.doc),
    };
  }
  const items = foldablesCacheRef.current.items
    // A foldable inside another fold's hidden range has no visible row
    // to anchor its triangle to.
    .filter(
      (item) =>
        !hidden.some((range) => item.pos >= range.from && item.pos < range.to),
    )
    .map((item) => {
      const dom = editor.view.nodeDOM(item.pos) as HTMLElement | null;
      if (!dom) return null;
      const rect = dom.getBoundingClientRect();
      // Only measure/render near the viewport; off-screen triangles
      // in a long note are pure layout cost.
      if (rect.bottom < -400 || rect.top > window.innerHeight + 400) return null;
      // Centre the 18x22 button on the first line's glyphs (same
      // measurement as the drag handle) and keep it in the 22px lane
      // between handle tools and text so the two never overlap.
      let centre = rect.top + 11;
      const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode();
      if (textNode) {
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const textRect = range.getClientRects()[0];
        if (textRect) centre = textRect.top + textRect.height / 2;
      }
      const laneLeft = rect.left - wrapRect.left - 22;
      return {
        item,
        left: Math.max(0, laneLeft),
        // Headings at the column edge have no 22px lane inside the
        // mobile page padding; the clamped class shifts the button
        // into the gutter on small screens so it never covers the
        // title's first character (tiptap.css).
        clamped: laneLeft < 0,
        top: centre - wrapRect.top - 11,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  return (
    <div className="mica-fold-overlay">
      {items.map(({ item, left, top, clamped }) => {
        const isFolded = folded.has(item.key);
        return (
          <button
            key={item.key}
            type="button"
            className={clamped ? "mica-fold-btn mica-fold-btn--clamped" : "mica-fold-btn"}
            style={{ left, top }}
            aria-expanded={!isFolded}
            title={
              isFolded
                ? tr(lang, "展开", "Expand")
                : tr(lang, "折叠", "Collapse")
            }
            aria-label={
              isFolded
                ? tr(lang, "展开", "Expand")
                : tr(lang, "折叠", "Collapse")
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const next = new Set(foldedRef.current);
              if (next.has(item.key)) {
                next.delete(item.key);
              } else {
                next.add(item.key);
                // Folding with the cursor inside the section would
                // strand it in hidden content; park it on the title.
                const cursor = editor.state.selection.from;
                if (
                  item.ranges.some((range) => cursor > range.from && cursor < range.to)
                ) {
                  const at = Math.min(item.pos + 1, editor.state.doc.content.size);
                  editor.view.dispatch(
                    editor.state.tr.setSelection(
                      TextSelection.near(editor.state.doc.resolve(at)),
                    ),
                  );
                }
              }
              saveFolded(host.session.notePath, next);
              setFolded(next);
            }}
          >
            {isFolded ? (
              <ChevronRight className="size-3.5" />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function ListItemOverlay({
  editor,
  wrapRef,
}: {
  editor: Editor;
  wrapRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { lang } = useTranslation();
  useEditorTick(editor, "list");
  // Hover item (mouse/pen): the tools follow the item under the
  // pointer, falling back to the caret's item. Stored as a ref and
  // revalidated against the document on every render, so a stale
  // hover after an edit simply disappears instead of acting on
  // whatever item now sits at the old pos.
  const [hoverItem, setHoverItem] = useState<ListItemRef | null>(null);
  const [dropLine, setDropLine] = useState<{
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    item: ListItemRef;
    startY: number;
    active: boolean;
    boundary: number;
  } | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    let raf = 0;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch" || dragRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(".mica-list-item-tools")) return;
      if (!target?.closest?.("li") || !editor.view.dom.contains(target)) {
        setHoverItem((current) => (current === null ? current : null));
        return;
      }
      if (raf) return;
      const { clientX, clientY } = event;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const found = editor.view.posAtCoords({ left: clientX, top: clientY });
        const item = found ? currentListItem(editor, found.pos) : null;
        setHoverItem((current) =>
          current?.pos === item?.pos && current?.node === item?.node ? current : item,
        );
      });
    };
    const onLeave = () => setHoverItem(null);
    // Escape cancels an in-flight item drag without committing,
    // matching the block drag; the document was never touched.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dragRef.current) return;
      dragRef.current = null;
      setDropLine(null);
    };
    wrap.addEventListener("pointermove", onMove);
    wrap.addEventListener("pointerleave", onLeave);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      wrap.removeEventListener("pointermove", onMove);
      wrap.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("keydown", onKeyDown, true);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [editor, wrapRef]);

  const wrap = wrapRef.current;
  if (!wrap) return null;
  const item =
    (hoverItem ? revalidateListItem(editor, hoverItem) : null) ??
    currentListItem(editor);
  if (!item) return null;
  const dom = editor.view.nodeDOM(item.pos) as HTMLElement | null;
  if (!dom) return null;
  const wrapRect = wrap.getBoundingClientRect();
  const rect = dom.getBoundingClientRect();
  const firstLine = dom.querySelector("p")?.getBoundingClientRect() ?? rect;

  // Drag reorder, data-driven: pointer movement only measures
  // sibling geometry (read-only) and paints the drop indicator
  // overlay; the document is untouched until pointerup, where the
  // computed boundary is dispatched as ONE transaction
  // (moveListItemToBoundary) and the list re-renders from the new
  // document. No DOM node is ever moved, cloned, or restyled.
  const siblingGeometry = (dragItem: ListItemRef) => {
    const midpoints: number[] = [];
    const edges: number[] = [];
    let pos = dragItem.listPos + 1;
    let left = rect.left;
    let width = rect.width;
    dragItem.listNode.forEach((child) => {
      const childDom = editor.view.nodeDOM(pos) as HTMLElement | null;
      if (childDom) {
        const childRect = childDom.getBoundingClientRect();
        midpoints.push(childRect.top + childRect.height / 2);
        edges.push(childRect.top);
        left = Math.min(left, childRect.left);
        width = Math.max(width, childRect.width);
        if (edges.length === dragItem.listNode.childCount) {
          edges.push(childRect.bottom);
        }
      }
      pos += child.nodeSize;
    });
    return { midpoints, edges, left, width };
  };
  const endDrag = (commit: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDropLine(null);
    if (commit && drag?.active) {
      moveListItemToBoundary(editor, drag.item, drag.boundary);
    }
  };

  return (
    <>
      {dropLine && (
        <div
          className="mica-list-drop-indicator"
          style={{ left: dropLine.left, top: dropLine.top, width: dropLine.width }}
          aria-hidden="true"
        />
      )}
      <div
        className="mica-list-item-tools"
        style={{
          left: Math.min(rect.right - wrapRect.left + 4, wrapRect.width - 74),
          top: firstLine.top - wrapRect.top,
        }}
      >
        <button
          type="button"
          className="mica-list-item-grip"
          title={tr(lang, "拖拽排序列表项（↑↓ 移动）", "Drag to reorder item (↑↓ to move)")}
          aria-label={tr(lang, "拖拽排序列表项", "Drag to reorder list item")}
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            dragRef.current = {
              pointerId: event.pointerId,
              item,
              startY: event.clientY,
              active: false,
              boundary: item.index,
            };
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // Capture is best-effort; move/up still fire on the
              // grip while the pointer stays over it.
            }
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            if (!drag.active && Math.abs(event.clientY - drag.startY) <= 4) return;
            drag.active = true;
            const geo = siblingGeometry(drag.item);
            drag.boundary = listItemDropBoundary(geo.midpoints, event.clientY);
            const edge = geo.edges[drag.boundary];
            if (edge === undefined) return;
            const currentWrapRect = wrap.getBoundingClientRect();
            setDropLine({
              left: geo.left - currentWrapRect.left,
              top: edge - currentWrapRect.top - 1,
              width: geo.width,
            });
          }}
          onPointerUp={(event) => {
            if (dragRef.current?.pointerId === event.pointerId) endDrag(true);
          }}
          onPointerCancel={(event) => {
            if (dragRef.current?.pointerId === event.pointerId) endDrag(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              moveListItem(editor, item, event.key === "ArrowUp" ? -1 : 1);
            }
          }}
        >
          <GripVertical className="size-3.5" />
        </button>
        <button
          type="button"
          title={tr(lang, "在下方添加列表项", "Add item below")}
          aria-label={tr(lang, "添加列表项", "Add list item")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => addListItemAfter(editor, item)}
        >
          <Plus className="size-3.5" />
        </button>
        <button
          type="button"
          title={tr(lang, "删除此列表项（含子项，可撤销）", "Delete item (with children, undoable)")}
          aria-label={tr(lang, "删除列表项", "Delete list item")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => deleteListItem(editor, item)}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </>
  );
}
