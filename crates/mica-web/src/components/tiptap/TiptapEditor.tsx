// Tiptap (ProseMirror) block editor — ADR 0019.
//
// Contract with EditorView: `value` is the note body Markdown (frontmatter
// already split off outside the editor). The editor only calls onChange
// after an actual document edit, so opening a note never rewrites it;
// saving stays on EditorView's existing PATCH + expected_hash CAS path.
// Whole-document canonicalisation on save is the accepted ADR 0019 trade-off.
//
// UI (batch 3): drag handle + block menu, right-click menu,
// mobile long-press drag (stationary release opens the block menu)
// (same definition), selection bubble menu (§5.1 scope), slash menu, table
// handles, code/image/Mermaid/math NodeViews, mobile keyboard toolbar.
// Every tool is an overlay; block layout never changes on hover/selection.
//
// This file is the React shell only: extension assembly lives in ./build,
// the block keyboard layer in ./keymap, the highlight.js grammar set in
// ./languages, and the five block dialogs in ./dialogs/*.
import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { BubbleMenu, FloatingMenu } from "@tiptap/react/menus";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { GripVertical, Plus } from "lucide-react";
import "katex/dist/katex.min.css";
import "./tiptap.scss";
import { tr } from "@/lib/i18n";
import { apiClient } from "@/lib/api";
import { stripFrontmatter } from "@/lib/markdown";
import { createDebounced } from "@/lib/debounce";
import { EXTERNAL_RELOAD_META, READONLY_TOGGLE_META, type EditorCtx } from "./extensions";
import { clampSelection, readingLinkAction } from "@/lib/readingMode";
import { buildExtensions, type TiptapEditorProps } from "./build";
import {
  BlockMenuItems,
  BlockSelectionToolbar,
  LinkHoverToolbar,
  MobileToolbar,
  SelectionToolbar,
  selectionContainsAtom,
  selectionMenuShouldShow,
  type BlockMenuActions,
} from "./menus";
import { insertPaste } from "./paste";
import {
  IDLE as LONG_PRESS_IDLE,
  LONG_PRESS_MS,
  longPressTransition,
  type LongPressState,
} from "./longpress";
import { TableOverlay } from "./tableui";
import { FoldOverlay, ListItemOverlay } from "./overlays";
import {
  blockAt,
  blockMarkdown,
  currentBlock,
  dropBoundary,
  ensureMenuSelection,
  insertBlocksCopy,
  insertParagraphAfter,
  insertSlashBlock,
  moveBlockToBoundary,
  revalidateBlock,
  revalidateNode,
  type BlockRef,
} from "./blockops";
import type { Node as PMNode } from "@tiptap/pm/model";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "../ui/context-menu";
import {
  clearBlockSelection,
  selectBlockRange,
  setBlockRangeSelection,
} from "./selection";
import {
  MARQUEE_IDLE,
  intersectedBlockRange,
  isBlankPoint,
  marqueeRect,
  marqueeTransition,
  type MarqueePoint,
  type MarqueeRect,
  type MarqueeState,
} from "./dragselect";
import { clearRenderedSelection, isMobileTapViewport } from "./tapmodel";
import { topLevelBlocks } from "./missing";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { CaptionDialog } from "./dialogs/CaptionDialog";
import { LinkDialog } from "./dialogs/LinkDialog";
import { MoveBlockDialog } from "./dialogs/MoveBlockDialog";
import { OrderedStartDialog } from "./dialogs/OrderedStartDialog";
import { SourceEditDialog } from "./dialogs/SourceEditDialog";

export { buildExtensions, type TiptapEditorProps } from "./build";

/**
 * Vertical offset that centres the 24px drag handle on the first line's
 * glyphs. Measured from the live text range (not estimated from
 * line-height/baseline ratios, which sat ~5px too low); empty blocks
 * fall back to padding + half line-height. Overlay-only.
 */
function firstLineBaselineOffset(editor: Editor, pos: number): number {
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return 0;
  const domTop = dom.getBoundingClientRect().top;
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
  let textNode = walker.nextNode();
  while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode();
  if (textNode) {
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const rect = range.getClientRects()[0];
    if (rect) {
      const centre = rect.top + rect.height / 2 - domTop;
      return Math.max(0, Math.min(56, Math.round(centre - 12)));
    }
  }
  const el = dom.matches("p, h1, h2, h3, h4, h5, h6, li, blockquote")
    ? dom
    : dom.querySelector<HTMLElement>("p, h1, h2, h3, h4, h5, h6, pre, li, td, th");
  if (!el) return 0;
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.72;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const centre =
    el.getBoundingClientRect().top - domTop + paddingTop + lineHeight / 2;
  return Math.max(0, Math.min(56, Math.round(centre - 12)));
}

export function TiptapEditor(props: TiptapEditorProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoverBlock, setHoverBlock] = useState<BlockRef | null>(null);
  const [handleOffset, setHandleOffset] = useState(0);
  const [contextBlock, setContextBlock] = useState<BlockRef | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextPos, setContextPos] = useState<number | null>(null);
  const [sourceEdit, setSourceEdit] = useState<BlockRef | null>(null);
  const [moveTo, setMoveTo] = useState<BlockRef | null>(null);
  const [templates, setTemplates] = useState<{ name: string; description?: string }[]>([]);
  const [orderedStart, setOrderedStartState] = useState<BlockRef | null>(null);
  const [captionEdit, setCaptionEdit] = useState<{
    pos: number;
    kind: "image" | "wikiEmbed";
    value: string;
    node: PMNode;
  } | null>(null);
  const [linkEditOpen, setLinkEditOpen] = useState(false);
  const replaceImageRef = useRef<{
    pos: number;
    kind: "image" | "wikiEmbed";
    node: PMNode;
    notePath: string;
  } | null>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  // True only while a drag that started on the grip is in flight:
  // Alt+drag copy must not trigger for text-selection drags.
  const gripDragRef = useRef(false);
  const gripPressRef = useRef<{ x: number; y: number; pointerType: string } | null>(null);
  const convertBusyRef = useRef(false);
  // Long-press drag gesture (mobile): state machine in ./longpress,
  // block captured at press time so the lift targets the pressed
  // block even if the caret/selection moves during the hold.
  const gestureRef = useRef<{
    state: LongPressState;
    timer: number | null;
    block: BlockRef | null;
    x: number;
    y: number;
  }>({ state: LONG_PRESS_IDLE, timer: null, block: null, x: 0, y: 0 });
  // When a lifted gesture last ended: the trailing native touchend /
  // contextmenu must not focus the editor or pop the browser menu.
  const lastLiftEndRef = useRef(0);
  // The live editor instance. useEditor options are captured when the
  // editor is created, so callbacks inside them must reach the current
  // editor through this ref — closing over the render-scope `editor`
  // variable pinned the first note's (destroyed) editor and paste
  // after a note switch silently went nowhere.
  const editorRef = useRef<Editor | null>(null);
  const selectionRef = useRef<{ notePath: string; from: number; to: number } | null>(null);
  // Set when a long-press opens the block menu: the click generated by
  // lifting the finger must not also activate the wikilink/checkbox
  // under it.
  const suppressClickRef = useRef(false);
  // True from an Escape-cancelled press until the finger lifts:
  // Radix's own 700ms touch long-press timer would otherwise open
  // the block menu for a press the user already cancelled (the
  // gesture is idle by then, so the lifted-veto no longer applies).
  const escapeCancelledPressRef = useRef(false);
  // True only during the synthetic contextmenu dispatch from the
  // long-press timer, so the selection guard below can tell it apart
  // from a native contextmenu (double-tap / long-press word select).
  const syntheticContextRef = useRef(false);
  // Touch drag (HTML5 drag never fires for touch): long-press lift on
  // mobile, grip drag where the handle still shows (wide touch
  // screens). Pointer capture + insertion-boundary tracking, drop
  // indicator rendered as an overlay in the wrap; the long-press
  // variant also floats the block DOM under the finger (transform
  // only, layout never changes).
  const touchDragRef = useRef<{
    pointerId: number;
    block: BlockRef;
    startY: number;
    lastY: number;
    active: boolean;
    boundary: number | null;
    scrollTimer: number | null;
    dom: HTMLElement | null;
    scrollOffset: number;
  } | null>(null);
  const [dropTop, setDropTop] = useState<number | null>(null);
  const contextTriggerRef = useRef<HTMLDivElement>(null);
  // Tear down drag visuals without committing (cancel / Escape /
  // unmount). Ref-only so effects above the editor can use it.
  const clearTouchDrag = () => {
    const drag = touchDragRef.current;
    touchDragRef.current = null;
    if (drag?.scrollTimer) window.clearInterval(drag.scrollTimer);
    // The lifted visual is a clone overlay in the wrap (below);
    // removing it is the whole teardown.
    drag?.dom?.remove();
    wrapRef.current?.classList.remove("mica-wrap-dragging");
    setDropTop(null);
    return drag;
  };
  const clearTouchDragRef = useRef(clearTouchDrag);
  clearTouchDragRef.current = clearTouchDrag;

  useEffect(
    () => () => {
      if (gestureRef.current.timer) window.clearTimeout(gestureRef.current.timer);
      gestureRef.current = { state: LONG_PRESS_IDLE, timer: null, block: null, x: 0, y: 0 };
      clearTouchDragRef.current();
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void apiClient.templates()
      .then((items) => { if (!cancelled) setTemplates(items.map((t) => ({ name: t.name, description: t.description }))); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const ctxRef = useRef<EditorCtx>(null as unknown as EditorCtx);
  ctxRef.current = {
    lang: props.lang,
    readOnly: props.readOnly ?? false,
    notePath: props.notePath,
    templates,
    loadTemplateContent: async (name) => {
      try {
        const detail = await apiClient.template(name);
        return detail.content;
      } catch {
        return null;
      }
    },
    allNotes: props.allNotes,
    attachments: props.attachments,
    onWiki: props.onWiki,
    onOpenTag: props.onOpenTag,
    isWikiResolved: props.isWikiResolved,
    wikiComplete: props.prefs.wikiComplete,
    uploadFiles: props.uploadFiles,
    onToast: props.onToast,
    loadNotePreview: async (target) => {
      const wanted = target.trim().toLowerCase();
      const note = propsRef.current.allNotes.find((entry) => {
        const stem = (entry.path.split("/").pop() ?? "").replace(/\.md$/i, "");
        return (
          stem.toLowerCase() === wanted ||
          entry.title.toLowerCase() === wanted ||
          (entry.aliases ?? []).some((alias) => alias.toLowerCase() === wanted)
        );
      });
      if (!note || note.path === propsRef.current.notePath) return null;
      try {
        const detail = await apiClient.note(note.path);
        const body = stripFrontmatter(detail.content, detail.frontmatter_format).trim();
        return body.length > 600 ? `${body.slice(0, 600)}…` : body;
      } catch {
        return null;
      }
    },
  };
  const ctx = ctxRef.current;
  const emittedRef = useRef<string | null>(null);
  // Whole-document serialisation per keystroke is the long-note
  // bottleneck: coalesce typing bursts (250ms trailing, 1s max wait)
  // and flush on blur / hide / unmount / note switch below.
  const serializeRef = useRef<ReturnType<typeof createDebounced> | null>(null);
  // The editor that produced the pending edit, captured at schedule
  // time: by flush time (note switch / unmount) editorRef may point
  // at the next note's editor or a destroyed one, and serialising
  // that would drop the pending edit or emit the wrong note. A
  // destroyed editor's state/doc still serialise fine.
  const pendingEditorRef = useRef<Editor | null>(null);
  if (serializeRef.current === null) {
    serializeRef.current = createDebounced(
      () => {
        const ed = pendingEditorRef.current ?? editorRef.current;
        pendingEditorRef.current = null;
        if (!ed) return;
        const markdown = ed.getMarkdown();
        const normalized =
          markdown.endsWith("\n") || markdown === "" ? markdown : `${markdown}\n`;
        emittedRef.current = normalized;
        propsRef.current.onChange(normalized);
      },
      250,
      1000,
    );
  }

  const editor: Editor | null = useEditor(
    {
      editable: !(props.readOnly ?? false),
      extensions: buildExtensions(props, ctxRef),
      content: props.value,
      contentType: "markdown",
      enableInputRules: props.prefs.mdShortcuts,
      editorProps: {
        attributes: {
          class: "tiptap-doc",
          spellcheck: String(props.prefs.spellcheck),
        },
        handleClick: (_view, _pos, event) => {
          // Reading mode follows Markdown links with a plain click
          // (editing mode keeps click-to-place-caret). Wikilink and
          // #tag clicks have their own handlers and never reach an
          // anchor here; unsafe schemes stay inert.
          if (!propsRef.current.readOnly) return false;
          const anchor = (event.target as HTMLElement).closest?.("a[href]");
          if (!anchor || anchor.closest(".mica-link-card-wrap, .mica-file-card")) return false;
          const action = readingLinkAction(anchor.getAttribute("href") ?? "");
          if (action.kind === "external") {
            window.open(action.href, "_blank", "noopener,noreferrer");
            return true;
          }
          if (action.kind === "note") {
            propsRef.current.onWiki(action.target, false);
            return true;
          }
          return false;
        },
        handlePaste: (_view, event) => {
          // Shared with the block menu's Paste item (see ./paste):
          // code/math pastes literal, table cells take inline content
          // only, TSV becomes a table, rich text keeps its formatting,
          // and Markdown parses only on strong signals. Returning
          // false leaves ordinary plain text to ProseMirror's default.
          const editor = editorRef.current;
          if (!editor || editor.isDestroyed) return false;
          // Image files belong to FileHandler's upload path, not to
          // the HTML flavour that accompanies them.
          if (event.clipboardData?.files.length) return false;
          const text = event.clipboardData?.getData("text/plain") ?? "";
          const html = event.clipboardData?.getData("text/html") ?? "";
          if (!text && !html) return false;
          return insertPaste(editor, text, html);        },
        handleDrop: (view, event, slice, moved): boolean => {
          // Alt+drag from the grip copies the dragged blocks: insert
          // the copy ourselves in ONE transaction and stop
          // ProseMirror's move, so the original stays and a single
          // undo removes the copy. (The old flow let PM move, then
          // restored the original in a second transaction — one undo
          // only removed the restore.) Alt+drag of a text selection
          // is not a grip drag and keeps PM's normal move.
          if (!moved || !event.altKey || !gripDragRef.current || !editor) return false;
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!coords) return false;
          const block = blockAt(editor, coords.pos);
          let after = true;
          if (block) {
            const dom = view.nodeDOM(block.pos);
            if (dom instanceof HTMLElement) {
              const rect = dom.getBoundingClientRect();
              after = event.clientY > rect.top + rect.height / 2;
            }
          }
          const at = dropBoundary(view.state.doc, coords.pos, after);
          return insertBlocksCopy(editor, slice.content, at);
        },
      },
      onSelectionUpdate: ({ editor: ed }) => {
        selectionRef.current = {
          notePath: propsRef.current.notePath,
          from: ed.state.selection.from,
          to: ed.state.selection.to,
        };
      },
      onUpdate: ({ editor: ed, transaction }) => {
        if (!transaction.docChanged) return;
        pendingEditorRef.current = ed;
        serializeRef.current?.schedule();
      },
      onBlur: () => serializeRef.current?.flush(),
    },
    // mdShortcuts is read once when input-rule plugins are built, so
    // toggling it recreates the editor (selection restored below;
    // undo history resets). Everything else reads live refs.
    [props.notePath, props.prefs.mdShortcuts],
  );

  useEffect(() => {
    editorRef.current = editor;
    if (!editor) return;
    // Restore the cursor after an mdShortcuts-driven recreation of
    // the same note (a note switch starts at the top as before).
    const saved = selectionRef.current;
    if (saved && saved.notePath === propsRef.current.notePath) {
      const size = editor.state.doc.content.size;
      const from = Math.min(saved.from, size);
      const to = Math.min(saved.to, size);
      if (from !== editor.state.selection.from || to !== editor.state.selection.to) {
        editor.view.dispatch(
          editor.state.tr.setSelection(
            TextSelection.create(editor.state.doc, from, to),
          ),
        );
      }
    }
    return () => {
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor]);

  // While a block is lifted the drag owns the gesture: a non-passive
  // touchmove preventDefault stops the page scrolling out from under
  // it (touch-action is fixed at touchstart, before the hold elapses,
  // so CSS alone cannot claim the gesture), and the trailing touchend
  // must not generate the click that would refocus the editor and
  // reopen the keyboard. React's synthetic touch handlers are passive
  // in some browsers, hence native listeners.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !editor) return;
    const onTouchMove = (event: TouchEvent) => {
      if (gestureRef.current.state.phase === "lifted") event.preventDefault();
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (performance.now() - lastLiftEndRef.current < 150) event.preventDefault();
    };
    wrap.addEventListener("touchmove", onTouchMove, { passive: false });
    wrap.addEventListener("touchend", onTouchEnd, { passive: false });
    return () => {
      wrap.removeEventListener("touchmove", onTouchMove);
      wrap.removeEventListener("touchend", onTouchEnd);
    };
  }, [editor]);

  // Escape cancels a pending long-press (before the hold lifts),
  // a lifted/dragging block, and a grip touch drag, without
  // committing. Capture phase + stopPropagation: cancelling the
  // gesture consumes the key, so the editor keymap does not also
  // turn it into a block-selection Escape. Inputs and open
  // menus/dialogs keep their own Escape.
  useEffect(() => {
    if (!editor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, select, [role='menu'], [role='dialog']")) return;
      const gesture = gestureRef.current;
      const phase = gesture.state.phase;
      if (phase === "idle" && !touchDragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (gesture.timer) {
        window.clearTimeout(gesture.timer);
        gesture.timer = null;
      }
      gesture.state = LONG_PRESS_IDLE;
      gesture.block = null;
      escapeCancelledPressRef.current = true;
      // A lifted block armed click suppression at lift time; the
      // cancel ends that gesture, so no residue may eat the next
      // legitimate click.
      suppressClickRef.current = false;
      if (phase === "lifted" || touchDragRef.current) {
        lastLiftEndRef.current = performance.now();
        clearTouchDragRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editor]);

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

  // Flush pending serialisation before the editor is recreated for
  // another note (child effects clean up before EditorView swaps the
  // body snapshot) and when the page hides.
  useEffect(() => {
    const onHide = () => serializeRef.current?.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      serializeRef.current?.flush();
    };
  }, [props.notePath]);

  // Keep the hover snapshot fresh: typing above the hovered block
  // shifts its position and can change its content/neighbours, so a
  // snapshot taken at hover time pointed the block menu at a stale
  // block. Map the position through each doc-changing transaction
  // and re-read the block there.
  useEffect(() => {
    if (!editor) return;
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (!transaction.docChanged) return;
      setHoverBlock((prev) => {
        if (!prev) return prev;
        const mapped = transaction.mapping.map(prev.pos);
        const fresh = blockAt(editor, mapped, "after");
        if (fresh && fresh.pos === mapped) {
          const sameNode = (a?: PMNode | null, b?: PMNode | null) =>
            a === b || (a != null && b != null && a.eq(b));
          return fresh.pos === prev.pos &&
            sameNode(fresh.node, prev.node) &&
            sameNode(fresh.prev, prev.prev) &&
            sameNode(fresh.next, prev.next)
            ? prev
            : fresh;
        }
        return revalidateBlock(editor, prev);
      });
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);

  // Live preferences: spellcheck and language apply without a note
  // switch. (mdShortcuts recreates the editor, above.)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dom.setAttribute("spellcheck", String(props.prefs.spellcheck));
  }, [editor, props.prefs.spellcheck]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const placeholder = editor.extensionManager.extensions.find(
      (extension) => extension.name === "placeholder",
    );
    if (placeholder) {
      placeholder.options.placeholder = tr(
        props.lang,
        "输入 / 插入块，或直接开始写…",
        "Type / for blocks, or just start writing…",
      );
    }
    // Nudge decorations/menus/node views to re-read ctx.lang.
    editor.view.dispatch(editor.state.tr.setMeta("preventUpdate", true));
  }, [editor, props.lang]);

  // Reading mode: entering saves the caret/selection and blurs (the
  // mobile keyboard drops with it); leaving restores the selection
  // near where it was and refocuses. The document, scroll position
  // and undo history are untouched — only `editable` flips, plus a
  // meta transaction so NodeViews re-read ctx.readOnly. Pending
  // serialisation flushes first so the last edit is not stranded
  // behind the guard (it reads the doc; it never writes it).
  const readingSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const wasReadOnlyRef = useRef(props.readOnly ?? false);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const readOnly = props.readOnly ?? false;
    if (readOnly === wasReadOnlyRef.current && editor.isEditable === !readOnly) return;
    wasReadOnlyRef.current = readOnly;
    if (readOnly) {
      serializeRef.current?.flush();
      const { from, to } = editor.state.selection;
      readingSelectionRef.current = { from, to };
      editor.setEditable(false);
      if (editor.isFocused) editor.commands.blur();
      setContextOpen(false);
    } else {
      editor.setEditable(true);
      const restored = clampSelection(
        readingSelectionRef.current,
        editor.state.doc.content.size,
      );
      readingSelectionRef.current = null;
      if (restored) {
        try {
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(editor.state.doc, restored.from, restored.to),
            ),
          );
        } catch {
          // Saved positions can land inside an atom after an
          // external reload; the nearest text position is close
          // enough to "where you were".
          const near = TextSelection.near(
            editor.state.doc.resolve(restored.from),
          );
          editor.view.dispatch(editor.state.tr.setSelection(near));
        }
      }
      editor.commands.focus();
    }
    editor.view.dispatch(
      editor.state.tr
        .setMeta("preventUpdate", true)
        .setMeta(READONLY_TOGGLE_META, true),
    );
  }, [editor, props.readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (emittedRef.current === props.value) return;
    // A pending serialisation of the pre-reload doc must not land
    // after the external content replaces it.
    serializeRef.current?.cancel();
    if (editor.getMarkdown() === props.value.replace(/\n$/, "")) return;
    emittedRef.current = props.value;
    // External reload (conflict resolution, another window's edit):
    // the replacement must not enter undo history, and the existing
    // undo/redo stacks must be dropped — otherwise Ctrl+Z resurrects
    // the pre-reload document and autosave silently overwrites the
    // external change (the CAS hash has already advanced).
    // prosemirror-history has no clear API, so rebuild the state
    // around the new doc with the same plugins; plugin states
    // re-initialise (fold/suggestion/decorations all derive from the
    // doc, so nothing user-visible is lost beyond fold state).
    const caret = editor.state.selection.from;
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setMeta(EXTERNAL_RELOAD_META, true)
      .setContent(props.value, { contentType: "markdown", emitUpdate: false })
      .run();
    const { doc, schema, plugins } = editor.state;
    const selection = TextSelection.near(
      doc.resolve(Math.min(caret, doc.content.size)),
    );
    editor.view.updateState(EditorState.create({ schema, doc, plugins, selection }));
    // Let menus/overlays re-evaluate against the fresh state.
    editor.view.dispatch(editor.state.tr.setMeta("preventUpdate", true));
  }, [editor, props.value]);

  useEffect(() => {
    if (!editor) return;
    const open = () => {
      if (propsRef.current.readOnly) return;
      if (editor.isActive("codeBlock") || selectionContainsAtom(editor)) return;
      if (editor.state.selection.empty && editor.isActive("link")) {
        editor.chain().focus().extendMarkRange("link").run();
      }
      setLinkEditOpen(true);
    };
    window.addEventListener("mica:link-editor", open);
    return () => window.removeEventListener("mica:link-editor", open);
  }, [editor]);

  // The drag handle lives in the lane left of the text, outside the
  // ProseMirror DOM. The plugin only tracks mousemove inside the doc
  // and hides on mouseleave, so moving into the lane (or approaching
  // from it) made the handle vanish before it could be clicked.
  // Forward lane hover as a synthetic in-doc mousemove at the same Y
  // so the plugin shows/repositions the handle for that block, and
  // hide it again once the pointer leaves lane + doc entirely.
  useEffect(() => {
    if (!editor) return;
    let laneShown = false;
    const onMove = (event: MouseEvent) => {
      if (editor.isDestroyed || !editor.isEditable) return;
      const dom = editor.view.dom;
      const rect = dom.getBoundingClientRect();
      const inDocY = event.clientY >= rect.top && event.clientY <= rect.bottom;
      const inLane =
        inDocY && event.clientX < rect.left && event.clientX >= rect.left - 104;
      if (inLane) {
        laneShown = true;
        dom.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: rect.left + 10,
            clientY: event.clientY,
          }),
        );
      } else if (
        laneShown &&
        !(inDocY && event.clientX >= rect.left && event.clientX <= rect.right)
      ) {
        laneShown = false;
        dom.dispatchEvent(
          new MouseEvent("mouseleave", {
            clientX: event.clientX,
            clientY: event.clientY,
          }),
        );
      }
    };
    document.addEventListener("mousemove", onMove);
    return () => document.removeEventListener("mousemove", onMove);
  }, [editor]);

  if (!editor) return <div className="tiptap-wrap" style={{ minHeight: 240 }} />;

  const actions: BlockMenuActions = {
    onSourceEdit: (block) => setSourceEdit(block),
    onConvertToPage: (block) => {
      if (convertBusyRef.current) return;
      convertBusyRef.current = true;
      void (async () => {
        let createdPath: string | null = null;
        try {
          const markdown = blockMarkdown(editor, block);
          const firstLine = markdown.split("\n")[0].replace(/^#+\s*/, "").trim();
          const created = await apiClient.createNote({
            title: firstLine.slice(0, 60) || tr(props.lang, "未命名", "Untitled"),
            body: `${markdown}\n`,
          });
          createdPath = created.path;
          // The block may have moved or been edited while the request
          // was in flight; replacing at the stale pos would destroy a
          // different block. Roll the new page back instead.
          const fresh = revalidateBlock(editor, block);
          if (!fresh) {
            await apiClient.deleteNote(created.path).catch(() => undefined);
            props.onToast(
              tr(
                props.lang,
                "块已变化，已取消转换（新建页面已删除）",
                "Block changed; conversion cancelled and the new page removed",
              ),
              "error",
            );
            return;
          }
          const stem = (created.path.split("/").pop() ?? created.path).replace(/\.md$/i, "");
          const stemTaken = propsRef.current.allNotes.some(
            (note) =>
              note.path !== created.path &&
              (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase() ===
                stem.toLowerCase(),
          );
          const target = stemTaken ? created.path.replace(/\.md$/i, "") : stem;
          editor.view.dispatch(
            editor.state.tr.replaceWith(
              fresh.pos,
              fresh.pos + fresh.node.nodeSize,
              editor.schema.nodes.paragraph.create(null, [
                editor.schema.nodes.wikiLink.create({ target, heading: null, alias: null }),
              ]),
            ),
          );
          props.onToast(tr(props.lang, "已转换为页面", "Turned into page"), "success");
        } catch (err) {
          props.onToast(
            createdPath
              ? tr(
                  props.lang,
                  `转换失败，新建页面保留在 ${createdPath}`,
                  `Conversion failed; new page kept at ${createdPath}`,
                )
              : err instanceof Error
                ? err.message
                : "Failed",
            "error",
          );
        } finally {
          convertBusyRef.current = false;
        }
      })();
    },
    onMoveTo: (block) => setMoveTo(block),
    onOrderedStart: (block) => setOrderedStartState(block),
    onImageCaption: (pos, kind, current, node) => setCaptionEdit({ pos, kind, value: current, node }),
    onReplaceImage: (pos, kind, node) => {
      replaceImageRef.current = { pos, kind, node, notePath: propsRef.current.notePath };
      replaceFileRef.current?.click();
    },
  };

  // Live text selection, PM state or DOM: after a double-tap the DOM
  // selection exists before ProseMirror syncs it into state, and the
  // contextmenu guard must not miss that window. Block-range
  // selection is not a text selection (its menu is the block menu).
  const hasTextSelection = (): boolean => {
    const { selection } = editor.state;
    if (!selection.empty && !isNodeRangeSelection(selection)) return true;
    const domSelection = window.getSelection();
    return Boolean(
      domSelection &&
        !domSelection.isCollapsed &&
        domSelection.anchorNode &&
        editor.view.dom.contains(domSelection.anchorNode),
    );
  };
  // Point-aware variant: a press/contextmenu outside the selection
  // is a block-menu request for that block, not a selection gesture,
  // so a stale selection elsewhere must not block it.
  const textSelectionContainsPoint = (x: number, y: number): boolean => {
    if (!hasTextSelection()) return false;
    const domSelection = window.getSelection();
    if (!domSelection || domSelection.isCollapsed || domSelection.rangeCount === 0) {
      return false;
    }
    return [...domSelection.getRangeAt(0).getClientRects()].some(
      (rect) => x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4,
    );
  };

  const blockFromCoords = (x: number, y: number): BlockRef | null => {
    const found = editor.view.posAtCoords({ left: x, top: y });
    if (!found) return currentBlock(editor);
    return blockAt(editor, found.pos) ?? currentBlock(editor);
  };

  // Insertion boundary for a touch-drag Y: the top-level boundary
  // above the first block whose midpoint is below the finger, plus
  // the indicator offset inside the wrap. Fold-hidden blocks have a
  // zero rect and are skipped as drop targets.
  const boundaryFromY = (clientY: number): { boundary: number; top: number } | null => {
    const wrap = wrapRef.current;
    if (!wrap) return null;
    const wrapTop = wrap.getBoundingClientRect().top;
    let result: { boundary: number; top: number } | null = null;
    let settled = false;
    editor.state.doc.forEach((node, offset) => {
      if (settled) return;
      const dom = editor.view.nodeDOM(offset);
      if (!(dom instanceof HTMLElement)) return;
      const rect = dom.getBoundingClientRect();
      if (rect.height === 0) return;
      if (clientY < rect.top + rect.height / 2) {
        result = { boundary: offset, top: rect.top - wrapTop };
        settled = true;
      } else {
        // Candidate only: a later block may still claim the finger.
        result = { boundary: offset + node.nodeSize, top: rect.bottom - wrapTop };
      }
    });
    return result;
  };

  const endTouchDrag = (commit: boolean) => {
    const drag = clearTouchDrag();
    if (commit && drag?.active && drag.boundary !== null) {
      // One transaction, own-boundary no-op, single undo step
      // (moveBlockToBoundary); Markdown order follows the doc.
      moveBlockToBoundary(editor, drag.block, drag.boundary);
    }
  };

  // Edge auto-scroll while the finger is held near the visual
  // viewport's top/bottom (keyboard shrinks it from below). The
  // lifted block tracks the finger through the scroll via
  // scrollOffset, so it stays under the fingertip.
  const startEdgeScroll = () => {
    const drag = touchDragRef.current;
    if (!drag || drag.scrollTimer) return;
    drag.scrollTimer = window.setInterval(() => {
      const current = touchDragRef.current;
      if (!current?.active) return;
      const vv = window.visualViewport;
      const top = vv?.offsetTop ?? 0;
      const bottom = top + (vv?.height ?? window.innerHeight);
      let delta = 0;
      if (current.lastY < top + 64) delta = -14;
      else if (current.lastY > bottom - 64) delta = 14;
      if (!delta) return;
      let scroller: HTMLElement | null = editor.view.dom.parentElement;
      while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
        scroller = scroller.parentElement;
      }
      const before = scroller ? scroller.scrollTop : window.scrollY;
      if (scroller) scroller.scrollTop += delta;
      else window.scrollBy(0, delta);
      const after = scroller ? scroller.scrollTop : window.scrollY;
      current.scrollOffset += after - before;
      paintLifted(current);
      const target = boundaryFromY(current.lastY);
      if (target) {
        current.boundary = target.boundary;
        setDropTop(target.top);
      }
    }, 50);
  };

  const paintLifted = (drag: NonNullable<typeof touchDragRef.current>) => {
    if (!drag.dom) return;
    const dy = drag.lastY - drag.startY + drag.scrollOffset;
    drag.dom.style.transform = `translateY(${dy}px) scale(1.02)`;
  };

  const updateTouchDrag = (clientY: number) => {
    const drag = touchDragRef.current;
    if (!drag) return;
    drag.lastY = clientY;
    if (!drag.active) {
      if (Math.abs(clientY - drag.startY) <= 8) return;
      drag.active = true;
      startEdgeScroll();
    }
    paintLifted(drag);
    const target = boundaryFromY(clientY);
    if (target) {
      drag.boundary = target.boundary;
      setDropTop(target.top);
    }
  };

  const openBlockMenuAt = (x: number, y: number, block: BlockRef) => {
    suppressClickRef.current = true;
    const found = editor.view.posAtCoords({ left: x, top: y });
    if (found) ensureMenuSelection(editor, block, found.pos);
    setContextBlock(block);
    setContextPos(found?.pos ?? null);
    // Dispatch on the ContextMenu trigger itself: Radix listens
    // there, and an event on the wrapper only bubbles away from the
    // trigger, never reaching it.
    syntheticContextRef.current = true;
    try {
      contextTriggerRef.current?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
      );
    } finally {
      syntheticContextRef.current = false;
    }
  };

  // Hold elapsed: lift the pressed block. Dragging wins over word
  // selection and over editing — blur so the keyboard closes (Notion
  // does the same), clear any selection the browser started, and
  // suppress the click/contextmenu the gesture would otherwise make.
  // Double-tap word selection is untouched: it completes well before
  // the hold, and a press inside an existing selection never arms.
  const liftBlock = (pointerId: number, y: number) => {
    const captured = gestureRef.current.block;
    const block = captured ? revalidateBlock(editor, captured) : null;
    if (!block) {
      gestureRef.current.state = LONG_PRESS_IDLE;
      gestureRef.current.block = null;
      return;
    }
    suppressClickRef.current = true;
    window.getSelection()?.removeAllRanges();
    if (editor.isFocused) editor.commands.blur();
    // Float a clone overlay, never the block DOM itself: class/style
    // mutations inside the contenteditable are reverted by
    // ProseMirror's DOM observer (and churn re-renders mid-drag).
    // The original block stays in place as the placeholder slot.
    let clone: HTMLElement | null = null;
    const dom = editor.view.nodeDOM(block.pos);
    const wrap = wrapRef.current;
    if (dom instanceof HTMLElement && wrap) {
      const rect = dom.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      clone = dom.cloneNode(true) as HTMLElement;
      clone.removeAttribute("id");
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      clone.setAttribute("aria-hidden", "true");
      clone.setAttribute("contenteditable", "false");
      clone.classList.add("mica-lift-clone");
      // The clone lives outside .tiptap-doc, so editor typography
      // rules no longer reach it; copy the computed text style so
      // the floated block matches the original exactly.
      const computed = getComputedStyle(dom);
      clone.style.font = computed.font;
      clone.style.lineHeight = computed.lineHeight;
      clone.style.letterSpacing = computed.letterSpacing;
      clone.style.color = computed.color;
      clone.style.padding = computed.padding;
      clone.style.left = `${rect.left - wrapRect.left}px`;
      clone.style.top = `${rect.top - wrapRect.top}px`;
      clone.style.width = `${rect.width}px`;
      wrap.appendChild(clone);
    }
    touchDragRef.current = {
      pointerId,
      block,
      startY: y,
      lastY: y,
      active: true,
      boundary: block.pos,
      scrollTimer: null,
      dom: clone,
      scrollOffset: 0,
    };
    paintLifted(touchDragRef.current);
    wrapRef.current?.classList.add("mica-wrap-dragging");
    // No explicit pointer capture: touch pointers are implicitly
    // captured to their target, and retargeting moves to the wrap
    // would starve the Radix context-menu trigger of the pointermove
    // that cancels its built-in 700ms long-press timer.
    startEdgeScroll();
    navigator.vibrate?.(10);
  };

  // Feed one event into the long-press machine and act on its effect.
  const feedGesture = (
    event: Parameters<typeof longPressTransition>[1],
    coords?: { x: number; y: number },
  ) => {
    const gesture = gestureRef.current;
    const { state, effect } = longPressTransition(gesture.state, event);
    gesture.state = state;
    if (state.phase === "idle" && gesture.timer) {
      window.clearTimeout(gesture.timer);
      gesture.timer = null;
    }
    switch (effect) {
      case "lift":
        if (state.phase === "lifted") {
          liftBlock(state.pointerId, gesture.y);
        }
        break;
      case "drag":
        if (coords) updateTouchDrag(coords.y);
        break;
      case "drop":
        lastLiftEndRef.current = performance.now();
        endTouchDrag(true);
        gesture.block = null;
        break;
      case "menu": {
        lastLiftEndRef.current = performance.now();
        const block = gesture.block;
        endTouchDrag(false);
        gesture.block = null;
        // Stationary long-press keeps its old meaning: block menu.
        if (block) {
          const fresh = revalidateBlock(editor, block);
          if (fresh) openBlockMenuAt(gesture.x, gesture.y, fresh);
        }
        break;
      }
      case "cancel":
        if (touchDragRef.current) {
          lastLiftEndRef.current = performance.now();
          endTouchDrag(false);
        }
        gesture.block = null;
        break;
      case "none":
        break;
    }
    return effect;
  };

  const readOnly = props.readOnly ?? false;
  return (
    <div
      className={readOnly ? "tiptap-wrap mica-readonly" : "tiptap-wrap"}
      ref={wrapRef}
      onContextMenuCapture={(event) => {
        // Reading mode: no block menu; the native context menu
        // (copy, open link) is the right one. Stopping propagation
        // in capture keeps Radix from intercepting it.
        if (readOnly) {
          event.stopPropagation();
          return;
        }
        // Inputs inside node views (callout title, caption, dialogs)
        // keep their native context menu (paste etc.); the block menu
        // must not hijack it. Capture + stopPropagation keeps the
        // event from reaching the Radix trigger below.
        if ((event.target as HTMLElement).closest("input, textarea, select")) {
          event.stopPropagation();
          return;
        }
        // Mobile with a live text selection: a native contextmenu
        // (double-tap select, long-press word select) belongs to the
        // selection, not the block menu — stop it reaching Radix
        // without preventDefault, so the native menu still shows.
        // The long-press timer's synthetic dispatch is exempt, and a
        // block-range selection keeps its block menu.
        // A native contextmenu during/just after a long-press lift
        // is the browser's word-select menu, not a menu request:
        // the drag (or the stationary-release block menu) owns it.
        if (
          !syntheticContextRef.current &&
          (gestureRef.current.state.phase === "lifted" ||
            escapeCancelledPressRef.current ||
            performance.now() - lastLiftEndRef.current < 500)
        ) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (
          !syntheticContextRef.current &&
          window.matchMedia("(max-width: 767px)").matches &&
          textSelectionContainsPoint(event.clientX, event.clientY)
        ) {
          event.stopPropagation();
        }
      }}
      onContextMenu={(event) => {
        if (readOnly) return;
        // Locate the caret in the right-clicked cell/item/block
        // before the menu acts: table/list entries derive their
        // target from the selection, so a stale caret elsewhere
        // deleted the wrong row/column/item.
        const found = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        const block = blockFromCoords(event.clientX, event.clientY);
        if (block) {
          if (found) ensureMenuSelection(editor, block, found.pos);
          setContextBlock(block);
          setContextPos(found?.pos ?? null);
        }
      }}
      onClickCapture={(event) => {
        if (!suppressClickRef.current) return;
        suppressClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return;
        // Second finger while a press/drag is live: cancel it.
        if (gestureRef.current.state.phase !== "idle") {
          feedGesture({ type: "down", pointerId: event.pointerId, x: event.clientX, y: event.clientY, now: performance.now() });
          return;
        }
        if (!editor.isEditable || touchDragRef.current) return;
        const target = event.target as HTMLElement;
        // Only presses on document content arm the long-press:
        // overlays (mobile toolbar, fold/code buttons) and
        // interactive elements keep their own gestures.
        if (!editor.view.dom.contains(target)) return;
        if (target.closest("input, textarea, select, button, a, [role='button']")) return;
        // A press inside a selection that already existed at press
        // time is adjusting/extending it; do not arm over it. A
        // selection the browser creates during this press does not
        // cancel the hold (checked only here, at down) — if the hold
        // lifts, the selection is cleared and dragging wins.
        if (textSelectionContainsPoint(event.clientX, event.clientY)) return;
        const found = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        const block = found ? blockAt(editor, found.pos) : null;
        if (!block) return;
        const gesture = gestureRef.current;
        gesture.block = block;
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        feedGesture({
          type: "down",
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          now: performance.now(),
        });
        gesture.timer = window.setTimeout(() => {
          gesture.timer = null;
          feedGesture({ type: "timer", now: performance.now() });
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") return;
        const effect = feedGesture(
          { type: "move", pointerId: event.pointerId, x: event.clientX, y: event.clientY },
          { x: event.clientX, y: event.clientY },
        );
        if (effect === "drag") event.preventDefault();
      }}
      onPointerUp={(event) => {
        if (event.pointerType === "touch") {
          feedGesture({ type: "up", pointerId: event.pointerId });
          escapeCancelledPressRef.current = false;
        }
        // If no click follows the long-press (pointercancel etc.),
        // don't let the suppression eat a later legitimate tap.
        if (suppressClickRef.current) {
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 400);
        }
      }}
      onPointerCancel={(event) => {
        if (event.pointerType === "touch") {
          feedGesture({ type: "cancel", pointerId: event.pointerId });
          escapeCancelledPressRef.current = false;
        }
      }}
      onDragStart={(event) => {
        // Only a drag that started on the grip counts as a block
        // drag for Alt+copy; text-selection and image drags bubble
        // through here too and must not snapshot a whole block.
        const target = event.target as HTMLElement | null;
        gripDragRef.current = Boolean(
          gripPressRef.current && target?.closest?.(".mica-drag-handle"),
        );
      }}
      onDragEnd={() => {
        gripDragRef.current = false;
        // Keep the press pos briefly so a click fired after the drag
        // can be recognised by its travel distance and ignored.
        window.setTimeout(() => { gripPressRef.current = null; }, 500);
      }}
    >
      <DragHandle
        editor={editor}
        className="mica-drag-handle"
        onNodeChange={({ node, pos }) => {
          // No `nested`: the handle, its drag, and the block menu all
          // operate on the same top-level block. Normalise defensively
          // so a nested pos can never leak into blockops; the baseline
          // offset is measured on that same top-level block. The
          // plugin reports the block's start pos, which the default
          // "before" bias would attribute to the previous block —
          // the grip then dragged/menued the block above the one it
          // was drawn on.
          const block = node ? blockAt(editor, pos, "after") : null;
          setHoverBlock(block);
          if (block) {
            const offset = firstLineBaselineOffset(editor, block.pos);
            setHandleOffset((current) => (Math.abs(current - offset) > 0.5 ? offset : current));
          }
        }}
      >
        <span
          className="mica-handle-tools"
          style={{ transform: `translateY(${handleOffset}px)` }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mica-handle-btn mica-handle-plus h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
                aria-label={tr(props.lang, "插入块", "Insert block")}
                onPointerDown={() => { gripPressRef.current = null; }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  const block = hoverBlock ?? currentBlock(editor);
                  // AFFiNE + inserts an empty paragraph directly and
                  // never opens a menu; typing / in it still opens
                  // the slash menu for choosing a block type.
                  if (block) insertParagraphAfter(editor, block, event.altKey);
                }}
              >
                <Plus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {tr(props.lang, "在下方插入空段落（Alt+点击在上方）", "Insert empty paragraph below (Alt+click above)")}
            </TooltipContent>
          </Tooltip>
          {/* Grip click only selects the block (AFFiNE drag-handle
              _clickHandler); operations live on the floating block
              toolbar, and the full menu stays under its More button
              and on right-click. Re-clicking the grip of the already
              selected block clears the selection (AFFiNE D4). */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mica-handle-btn mica-grip h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
                aria-label={tr(props.lang, "选中块", "Select block")}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  gripPressRef.current = {
                    x: event.clientX,
                    y: event.clientY,
                    pointerType: event.pointerType,
                  };
                  if (event.pointerType === "touch") {
                    const block = hoverBlock ?? currentBlock(editor);
                    if (block) {
                      touchDragRef.current = {
                        pointerId: event.pointerId,
                        block,
                        startY: event.clientY,
                        lastY: event.clientY,
                        active: false,
                        boundary: null,
                        scrollTimer: null,
                        dom: null,
                        scrollOffset: 0,
                      };
                      try {
                        event.currentTarget.setPointerCapture(event.pointerId);
                      } catch {
                        // Capture is best-effort; move/up still fire
                        // on the grip while the finger stays over it.
                      }
                    }
                  }
                }}
                onPointerMove={(event) => {
                  const drag = touchDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  updateTouchDrag(event.clientY);
                  if (drag.active) event.preventDefault();
                }}
                onPointerUp={(event) => {
                  const drag = touchDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  endTouchDrag(true);
                }}
                onPointerCancel={(event) => {
                  const drag = touchDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  endTouchDrag(false);
                }}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  const press = gripPressRef.current;
                  gripPressRef.current = null;
                  // A click that travelled is the tail of a drag,
                  // not a selection request. Keyboard clicks have no
                  // press pos and always select.
                  if (
                    press &&
                    Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6
                  ) {
                    return;
                  }
                  const block = hoverBlock ?? currentBlock(editor);
                  if (!block) return;
                  const { selection } = editor.state;
                  if (
                    isNodeRangeSelection(selection) &&
                    selection.ranges.length === 1 &&
                    selection.from === block.pos
                  ) {
                    clearBlockSelection(editor);
                    return;
                  }
                  // Touch selection dismisses the keyboard; desktop
                  // keeps focus so Enter/arrows/Delete work at once.
                  selectBlockRange(editor, block, {
                    focus: press?.pointerType !== "touch",
                  });
                }}
              >
                <GripVertical className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {tr(props.lang, "拖拽排序，点击选中块", "Drag to reorder, click to select block")}
            </TooltipContent>
          </Tooltip>
        </span>
      </DragHandle>

      <FloatingMenu editor={editor} className="mica-floating-plus">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="mica-floating-plus-btn h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
              aria-label={tr(props.lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertSlashBlock(editor)}
            >
              <Plus className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(props.lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
          </TooltipContent>
        </Tooltip>
      </FloatingMenu>

      <BubbleMenu
        editor={editor}
        shouldShow={({ editor: ed }) => !readOnly && selectionMenuShouldShow(ed)}
        options={{ placement: "top", offset: 8 }}
      >
        <SelectionToolbar editor={editor} ctx={ctx} />
      </BubbleMenu>

      {/* Controlled so a lifted long-press can veto Radix's own
          700ms touch long-press timer: while a block is lifted the
          drag owns the gesture, and the menu may only open from
          the stationary-release path (gesture already idle) or a
          desktop right-click. */}
      <ContextMenu
        open={contextOpen}
        onOpenChange={(open) => {
          if (open && readOnly) return;
          if (
            open &&
            (gestureRef.current.state.phase === "lifted" || escapeCancelledPressRef.current)
          ) {
            return;
          }
          setContextOpen(open);
        }}
      >
        <ContextMenuTrigger asChild>
          <div ref={contextTriggerRef}>
            <EditorContent editor={editor} />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="mica-block-sheet">
          {(contextBlock ?? currentBlock(editor)) && (
            <BlockMenuItems
              editor={editor}
              block={(contextBlock ?? currentBlock(editor)) as BlockRef}
              ctx={ctx}
              actions={actions}
              variant="context"
              atPos={contextPos ?? undefined}
            />
          )}
        </ContextMenuContent>
      </ContextMenu>

      {dropTop !== null && (
        <div className="mica-drop-indicator" style={{ top: dropTop }} aria-hidden="true" />
      )}
      {!readOnly && (
        <BlockSelectionToolbar editor={editor} ctx={ctx} actions={actions} wrapRef={wrapRef} />
      )}
      {!readOnly && <LinkHoverToolbar editor={editor} ctx={ctx} wrapRef={wrapRef} />}
      {!readOnly && <TableOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />}
      <FoldOverlay key={props.notePath} editor={editor} ctx={ctx} wrapRef={wrapRef} />
      {!readOnly && <ListItemOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />}
      {!readOnly && <MobileToolbar editor={editor} ctx={ctx} />}
      <input
        ref={replaceFileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={tr(props.lang, "替换图片", "Replace image")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          const target = replaceImageRef.current;
          event.target.value = "";
          if (!file || !target) return;
          void propsRef.current.uploadFiles([file])
            .then((paths) => {
              if (!paths[0]) return;
              if (editor.isDestroyed || propsRef.current.notePath !== target.notePath) return;
              const fresh = revalidateNode(editor, target.pos, target.node);
              if (!fresh || fresh.node.type.name !== target.kind) {
                propsRef.current.onToast(
                  tr(propsRef.current.lang, "图片已变化，未替换", "Image changed; not replaced"),
                  "error",
                );
                return;
              }
              editor.view.dispatch(
                editor.state.tr.setNodeMarkup(fresh.pos, undefined, {
                  ...fresh.node.attrs,
                  ...(target.kind === "image" ? { src: paths[0] } : { target: paths[0] }),
                }),
              );
            })
            .catch((err: unknown) =>
              propsRef.current.onToast(err instanceof Error ? err.message : "Upload failed", "error"),
            );
        }}
      />

      <SourceEditDialog
        editor={editor}
        lang={props.lang}
        block={sourceEdit}
        onClose={() => setSourceEdit(null)}
        onToast={props.onToast}
      />
      <MoveBlockDialog
        editor={editor}
        lang={props.lang}
        allNotes={props.allNotes}
        notePath={props.notePath}
        block={moveTo}
        onClose={() => setMoveTo(null)}
        onToast={props.onToast}
      />
      <OrderedStartDialog
        editor={editor}
        lang={props.lang}
        block={orderedStart}
        onClose={() => setOrderedStartState(null)}
      />
      <CaptionDialog
        editor={editor}
        lang={props.lang}
        target={captionEdit}
        onClose={() => setCaptionEdit(null)}
      />
      <LinkDialog
        editor={editor}
        lang={props.lang}
        allNotes={props.allNotes}
        open={linkEditOpen}
        onClose={() => setLinkEditOpen(false)}
      />
    </div>
  );
}
