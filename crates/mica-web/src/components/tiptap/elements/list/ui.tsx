// List UI: the task-item NodeView (official checkbox) and the list-item
// drag/add/delete overlay tools. Both only dispatch document transactions.
import { Checkbox } from "../../../ui/checkbox";
import { useReadOnlyTick } from "../../readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import {
  addListItemAfter,
  currentListItem,
  deleteListItem,
  listItemDropBoundary,
  moveListItem,
  moveListItemToBoundary,
  revalidateListItem,
  type ListItemRef,
} from "../../blockops";
import { useEditorTick } from "../shared/ui";

/** Official shadcn Checkbox in a NodeView; checked text gets a
 *  strikethrough + muted colour (transition only, layout unchanged). */
function TaskItemView({ node, updateAttributes, hostRef, editor }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const { lang } = useTranslation();
  const checked = Boolean(node.attrs.checked);
  return (
    <NodeViewWrapper
      as="li"
      data-type="taskItem"
      data-checked={checked}
      className="mica-task-item"
    >
      <span className="mica-task-check" contentEditable={false}>
        <Checkbox
          checked={checked}
          disabled={hostRef.current.session.readOnly}
          aria-label={tr(lang, checked ? "标记为未完成" : "标记为已完成", checked ? "Mark as not done" : "Mark as done")}
          className="transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onCheckedChange={(value) => updateAttributes({ checked: value === true })}
        />
      </span>
      <NodeViewContent
        as="div"
        className="mica-task-content"
        data-checked={checked || undefined}
      />
    </NodeViewWrapper>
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

export function makeTaskItemView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <TaskItemView {...props} hostRef={hostRef} />;
}
