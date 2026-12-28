// Marquee (box) block selection: the desktop blank-surface drag that
// selects top-level blocks. Extracted verbatim from TiptapEditor;
// the pure state machine and geometry live in ../dragselect.
import { useEffect } from "react";
import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import {
  MARQUEE_IDLE,
  intersectedBlockRange,
  isBlankPoint,
  marqueeRect,
  marqueeTransition,
  type MarqueePoint,
  type MarqueeRect,
  type MarqueeState,
} from "../dragselect";
import { clearBlockSelection, setBlockRangeSelection } from "../selection";
import { clearRenderedSelection, isMobileTapViewport } from "../tapmodel";
import { topLevelBlocks } from "../missing";

export type UseMarqueeSelectionOptions = {
  editor: Editor | null;
  wrapRef: { current: HTMLDivElement | null };
};

export function useMarqueeSelection(options: UseMarqueeSelectionOptions) {
  const { editor, wrapRef } = options;
  // Marquee block selection (./dragselect): a desktop mouse drag that
  // starts on blank surface — the gutters beside the column, gaps
  // between blocks, or below the last block — selects every top-level
  // block the rectangle passes over, as the same NodeRangeSelection
  // the grip/Escape entries produce, so Delete/copy/grip-drag and
  // the floating toolbar all work on it unchanged. A press on a
  // block never arms it, so text drags stay text selections; touch
  // never arms it (long-press owns touch), and neither does a phone
  // viewport with a mouse.
  //
  // An armed press swallows its mousedown (capture): a native
  // selection drag anchored in the gutter cannot be stopped by
  // preventDefault on mousemove, and its DOM selection would fight
  // the block range through ProseMirror's selectionchange sync.
  // The plain-click meanings are therefore replayed on release
  // when the drag never activated: clear a block/rendered
  // selection, place the caret for a click in the column's blank
  // (gap / tail), blur for a gutter click. Once active, capture
  // mousemove/mouseup are swallowed too, and the trailing click
  // is swallowed so it cannot clear the selection just made
  // (tapmodel's document click) or activate whatever sits under
  // the release point.
  useEffect(() => {
    if (!editor) return;
    interface MarqueeBlock {
      pos: number;
      end: number;
      rect: MarqueeRect | null;
    }
    interface MarqueeDrag {
      state: MarqueeState;
      pointerId: number;
      scroller: HTMLElement;
      blocks: MarqueeBlock[];
      startContent: MarqueePoint;
      startClient: MarqueePoint;
      columnLeft: number;
      columnRight: number;
      currentClient: MarqueePoint;
      priorSelection: typeof editor.state.selection;
      priorDoc: typeof editor.state.doc;
      priorFocused: boolean;
      rectEl: HTMLDivElement | null;
      scrollTimer: number | null;
      lastRangeKey: string;
    }
    let drag: MarqueeDrag | null = null;
    let suppressClickUntil = 0;

    const contentPoint = (scroller: HTMLElement, client: MarqueePoint): MarqueePoint => {
      const rect = scroller.getBoundingClientRect();
      return {
        x: client.x - rect.left + scroller.scrollLeft,
        y: client.y - rect.top + scroller.scrollTop,
      };
    };
    // Block rectangles in scroller-content coordinates, captured at
    // press time: the document does not change during a marquee
    // (selection transactions only), so they stay valid while edge
    // auto-scroll moves the viewport under the rectangle.
    const captureBlocks = (scroller: HTMLElement): MarqueeBlock[] => {
      const scrollerRect = scroller.getBoundingClientRect();
      return topLevelBlocks(editor.state.doc).map(({ pos, node }) => {
        const dom = editor.view.nodeDOM(pos);
        if (!(dom instanceof HTMLElement)) return { pos, end: pos + node.nodeSize, rect: null };
        const rect = dom.getBoundingClientRect();
        if (rect.height === 0) return { pos, end: pos + node.nodeSize, rect: null };
        return {
          pos,
          end: pos + node.nodeSize,
          rect: {
            left: rect.left - scrollerRect.left + scroller.scrollLeft,
            top: rect.top - scrollerRect.top + scroller.scrollTop,
            right: rect.right - scrollerRect.left + scroller.scrollLeft,
            bottom: rect.bottom - scrollerRect.top + scroller.scrollTop,
          },
        };
      });
    };
    const currentRect = (current: MarqueeDrag): MarqueeRect =>
      marqueeRect(current.startContent, contentPoint(current.scroller, current.currentClient));
    const paint = (current: MarqueeDrag) => {
      if (!current.rectEl) return;
      const rect = currentRect(current);
      const scrollerRect = current.scroller.getBoundingClientRect();
      current.rectEl.style.left = `${rect.left - current.scroller.scrollLeft + scrollerRect.left}px`;
      current.rectEl.style.top = `${rect.top - current.scroller.scrollTop + scrollerRect.top}px`;
      current.rectEl.style.width = `${rect.right - rect.left}px`;
      current.rectEl.style.height = `${rect.bottom - rect.top}px`;
    };
    // Derive the block range from the rectangle. No intersection
    // (dragged purely inside a gutter, or shrunk back off the
    // blocks) parks a caret by the nearest block without blurring,
    // so re-entering the column mid-drag re-selects seamlessly;
    // releasing in that state clears for real (see finish).
    const applySelection = (current: MarqueeDrag) => {
      // The captured block positions are only valid for the doc at
      // press time; a mid-drag edit (typing/Delete with the other
      // hand) aborts the marquee instead of selecting by stale pos.
      if (editor.state.doc !== current.priorDoc) return;
      const rect = currentRect(current);
      const range = intersectedBlockRange(
        current.blocks.map((block) => block.rect),
        rect,
      );
      const backwards =
        contentPoint(current.scroller, current.currentClient).y < current.startContent.y;
      const key = range ? `${range.first}:${range.last}:${backwards}` : "none";
      if (key === current.lastRangeKey) return;
      current.lastRangeKey = key;
      if (range) {
        setBlockRangeSelection(
          editor,
          current.blocks[range.first].pos,
          current.blocks[range.last].end,
          { backwards },
        );
      } else if (isNodeRangeSelection(editor.state.selection)) {
        const centreY = (rect.top + rect.bottom) / 2;
        let nearest = current.blocks[0];
        let nearestDistance = Number.POSITIVE_INFINITY;
        for (const block of current.blocks) {
          if (!block.rect) continue;
          const distance = Math.abs((block.rect.top + block.rect.bottom) / 2 - centreY);
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearest = block;
          }
        }
        if (nearest) {
          const caret = TextSelection.near(
            editor.state.doc.resolve(Math.min(nearest.pos + 1, editor.state.doc.content.size)),
          );
          editor.view.dispatch(editor.state.tr.setSelection(caret));
        }
      }
    };
    const teardown = (current: MarqueeDrag) => {
      if (current.scrollTimer) window.clearInterval(current.scrollTimer);
      current.rectEl?.remove();
      wrapRef.current?.classList.remove("mica-wrap-dragging");
      drag = null;
    };
    const finish = (current: MarqueeDrag, effect: "commit" | "cancel") => {
      if (effect === "commit") {
        applySelection(current);
        if (current.lastRangeKey === "none") {
          // Released over blank only: the marquee selected nothing,
          // which is a clear — caret parked, editor blurred.
          if (isNodeRangeSelection(editor.state.selection)) clearBlockSelection(editor);
          else editor.view.dom?.blur?.();
        }
      } else {
        // Escape / pointercancel / second pointer: abort the drag
        // and put back exactly what was selected before it.
        if (editor.state.doc === current.priorDoc) {
          editor.view.dispatch(editor.state.tr.setSelection(current.priorSelection));
        }
        if (current.priorFocused) editor.view.focus();
        else editor.view.dom?.blur?.();
      }
      suppressClickUntil = performance.now() + 500;
      teardown(current);
    };
    const startEdgeScroll = (current: MarqueeDrag) => {
      current.scrollTimer = window.setInterval(() => {
        if (drag !== current || current.state.phase !== "active") return;
        const rect = current.scroller.getBoundingClientRect();
        let delta = 0;
        if (current.currentClient.y < rect.top + 48) delta = -16;
        else if (current.currentClient.y > rect.bottom - 48) delta = 16;
        if (!delta) return;
        const before = current.scroller.scrollTop;
        current.scroller.scrollTop += delta;
        if (current.scroller.scrollTop === before) return;
        paint(current);
        applySelection(current);
      }, 50);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (drag) {
        // A second pointer while a marquee is live aborts it.
        if (event.pointerId !== drag.pointerId) {
          const { effect } = marqueeTransition(drag.state, {
            type: "down",
            pointerId: event.pointerId,
            x: 0,
            y: 0,
          });
          if (effect === "cancel") finish(drag, "cancel");
          else teardown(drag);
        }
        return;
      }
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
      if (!editor.isEditable || editor.isDestroyed || isMobileTapViewport()) return;
      const wrap = wrapRef.current;
      if (!wrap) return;
      const target = event.target as HTMLElement | null;
      if (!target?.closest) return;
      // Interactive and overlay surfaces keep their own gestures:
      // handle buttons, toolbars, menus, dialogs, node-view inputs.
      // The drag-handle container itself is not excluded: the left
      // gutter is mostly its lane, and a marquee starting on its
      // non-button area swallows the mousedown, so the handle's
      // HTML5 drag never starts; the grip/+ buttons stay excluded
      // via `button`.
      if (
        target.closest(
          "button, a, input, textarea, select, [role='button'], [role='menu'], [role='dialog'], [role='listbox'], [data-radix-popper-content-wrapper], .mica-block-selection-toolbar, .mica-sel-toolbar, .mica-table-overlay, .mica-mobile-toolbar",
        )
      ) {
        return;
      }
      const scroller =
        wrap.closest<HTMLElement>(".editor-scroll") ??
        (document.scrollingElement as HTMLElement | null);
      if (!scroller) return;
      const scrollerRect = scroller.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      // Region: the scroll viewport (scrollbar excluded) at or
      // below the editor wrap — the title/props area above the wrap
      // and everything outside the scroller never arms a marquee.
      const region: MarqueeRect = {
        left: scrollerRect.left,
        top: Math.max(scrollerRect.top, wrapRect.top),
        right: scrollerRect.left + scroller.clientWidth,
        bottom: scrollerRect.bottom,
      };
      const client = { x: event.clientX, y: event.clientY };
      if (
        client.x < region.left ||
        client.x > region.right ||
        client.y < region.top ||
        client.y > region.bottom
      ) {
        return;
      }
      const blocks = captureBlocks(scroller);
      if (!blocks.length) return;
      const startContent = contentPoint(scroller, client);
      const regionContent: MarqueeRect = {
        left: region.left - scrollerRect.left + scroller.scrollLeft,
        top: region.top - scrollerRect.top + scroller.scrollTop,
        right: region.right - scrollerRect.left + scroller.scrollLeft,
        bottom: region.bottom - scrollerRect.top + scroller.scrollTop,
      };
      if (
        !isBlankPoint(
          startContent,
          regionContent,
          blocks.map((block) => block.rect),
        )
      ) {
        return;
      }
      const { state } = marqueeTransition(MARQUEE_IDLE, {
        type: "down",
        pointerId: event.pointerId,
        x: startContent.x,
        y: startContent.y,
      });
      const docRect = editor.view.dom.getBoundingClientRect();
      drag = {
        state,
        pointerId: event.pointerId,
        scroller,
        blocks,
        startContent,
        startClient: client,
        columnLeft: docRect.left,
        columnRight: docRect.right,
        currentClient: client,
        // Snapshot before the native press side effects (toolbar
        // clear-on-outside-pointerdown, caret placement) run: this
        // listener is window-capture, theirs are later in the path.
        priorSelection: editor.state.selection,
        priorDoc: editor.state.doc,
        priorFocused: editor.isFocused,
        rectEl: null,
        scrollTimer: null,
        lastRangeKey: "",
      };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.currentClient = { x: event.clientX, y: event.clientY };
      const point = contentPoint(drag.scroller, drag.currentClient);
      const { state, effect } = marqueeTransition(drag.state, {
        type: "move",
        pointerId: event.pointerId,
        x: point.x,
        y: point.y,
      });
      drag.state = state;
      if (effect === "activate") {
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
        const rectEl = document.createElement("div");
        rectEl.className = "mica-marquee";
        rectEl.setAttribute("aria-hidden", "true");
        document.body.appendChild(rectEl);
        drag.rectEl = rectEl;
        wrapRef.current?.classList.add("mica-wrap-dragging");
        try {
          // Keep receiving move/up if the pointer leaves the window
          // mid-drag; window-capture listeners still see them first.
          drag.scroller.setPointerCapture(drag.pointerId);
        } catch {
          // Capture is best-effort; blur/second-pointer still cancel.
        }
        paint(drag);
        applySelection(drag);
        startEdgeScroll(drag);
      } else if (effect === "update") {
        event.preventDefault();
        paint(drag);
        applySelection(drag);
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.currentClient = { x: event.clientX, y: event.clientY };
      const { effect } = marqueeTransition(drag.state, {
        type: "up",
        pointerId: event.pointerId,
      });
      if (effect === "commit") {
        finish(drag, "commit");
        return;
      }
      // Plain click (never activated): replay what the swallowed
      // mousedown would have done. A block/rendered selection
      // clears (tapmodel blank-surface rule); a click in the
      // column's blank places the caret at the nearest position
      // (gap between blocks, tail below the last); a gutter click
      // blurs. The trailing click itself is left alone — tapmodel's
      // document click is a no-op once the selection is cleared.
      const current = drag;
      teardown(current);
      if (clearRenderedSelection(editor)) return;
      if (current.startClient.x >= current.columnLeft && current.startClient.x <= current.columnRight) {
        const found = editor.view.posAtCoords({
          left: current.startClient.x,
          top: current.startClient.y,
        });
        const pos = found?.pos ?? editor.state.doc.content.size;
        const caret = TextSelection.near(
          editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size)),
        );
        editor.view.dispatch(editor.state.tr.setSelection(caret));
        editor.view.focus();
      } else {
        editor.view.dom?.blur?.();
      }
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const { effect } = marqueeTransition(drag.state, {
        type: "cancel",
        pointerId: event.pointerId,
      });
      if (effect === "cancel") finish(drag, "cancel");
      else teardown(drag);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag) return;
      const { effect } = marqueeTransition(drag.state, { type: "escape" });
      if (effect === "cancel") {
        // The marquee owns this Escape; the block-selection Escape
        // in the keymap must not also fire on the restored state.
        event.preventDefault();
        event.stopPropagation();
        finish(drag, "cancel");
      } else {
        teardown(drag);
      }
    };
    // An armed press owns its mousedown (see the effect header):
    // no native selection anchor, no ProseMirror mouse tracking.
    // While active it owns mousemove/mouseup as well.
    const swallowMouseDown = (event: MouseEvent) => {
      if (!drag || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const swallowMouse = (event: MouseEvent) => {
      if (drag?.state.phase !== "active") return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onClick = (event: MouseEvent) => {
      if (performance.now() > suppressClickUntil) return;
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    };
    const onBlur = () => {
      if (!drag) return;
      if (drag.state.phase === "active") finish(drag, "cancel");
      else teardown(drag);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", swallowMouseDown, true);
    window.addEventListener("mousemove", swallowMouse, true);
    window.addEventListener("mouseup", swallowMouse, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", swallowMouseDown, true);
      window.removeEventListener("mousemove", swallowMouse, true);
      window.removeEventListener("mouseup", swallowMouse, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("blur", onBlur);
      if (drag) teardown(drag);
    };
  }, [editor]);
}
