// Tiptap (ProseMirror) block editor — ADR 0019.
//
// Contract with the host (./host EditorHost, adapted by EditorView):
// host.document.value is the note body Markdown (frontmatter already
// split off outside the editor). The editor only calls
// host.document.onChange after an actual document edit, so opening a
// note never rewrites it;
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
// ./languages, the five block dialogs in ./dialogs/*, and the stateful
// behaviour in ./hooks/* (editor instance lifecycle, long-press drag,
// marquee box selection, post-creation synchronisation).
import { useRef, useState } from "react";
import { EditorContent, useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu, FloatingMenu } from "@tiptap/react/menus";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { GripVertical, Plus } from "lucide-react";
import "katex/dist/katex.min.css";
import "./tiptap.css";
import { tr, trCurrent } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import type { EditorHost } from "./host";
import {
  BlockMenuItems,
  BlockSelectionToolbar,
  LinkHoverToolbar,
  TagHoverToolbar,
  MobileToolbar,
  SelectionToolbar,
  selectionHidesBlockHandle,
  selectionMenuShouldShow,
  type BlockMenuActions,
} from "./menus";
import { TableOverlay } from "./tableui";
import { FoldOverlay, ListItemOverlay } from "./overlays";
import {
  blockAt,
  blockMarkdown,
  currentBlock,
  ensureMenuSelection,
  insertParagraphAfter,
  insertSlashBlock,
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
import { clearBlockSelection, selectBlockRange } from "./selection";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { CaptionDialog } from "./dialogs/CaptionDialog";
import { LinkDialog } from "./dialogs/LinkDialog";
import { MoveBlockDialog } from "./dialogs/MoveBlockDialog";
import { OrderedStartDialog } from "./dialogs/OrderedStartDialog";
import { SourceEditDialog } from "./dialogs/SourceEditDialog";
import { useEditorInstance } from "./hooks/useEditorInstance";
import { useEditorSync } from "./hooks/useEditorSync";
import { textSelectionContainsPoint, useLongPressDrag } from "./hooks/useLongPressDrag";
import { useMarqueeSelection } from "./hooks/useMarqueeSelection";

export { buildExtensions } from "./build";
export type { EditorHost } from "./host";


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

export function TiptapEditor({ host }: { host: EditorHost }) {
  const { lang } = useTranslation();
  const toast = useToast();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoverBlock, setHoverBlock] = useState<BlockRef | null>(null);
  const [handleOffset, setHandleOffset] = useState(0);
  const [contextBlock, setContextBlock] = useState<BlockRef | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextPos, setContextPos] = useState<number | null>(null);
  const [sourceEdit, setSourceEdit] = useState<BlockRef | null>(null);
  const [moveTo, setMoveTo] = useState<BlockRef | null>(null);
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
  const contextTriggerRef = useRef<HTMLDivElement>(null);

  const { editor, hostRef, serializeRef, emittedRef } = useEditorInstance({
    host,
    gripDragRef,
  });
  const {
    dropTop,
    gestureRef,
    suppressClickRef,
    escapeCancelledPressRef,
    syntheticContextRef,
    lastLiftEndRef,
    touchDragRef,
    updateTouchDrag,
    endTouchDrag,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
  } = useLongPressDrag({
    editor,
    wrapRef,
    contextTriggerRef,
    setContextBlock,
    setContextPos,
  });
  useMarqueeSelection({ editor, wrapRef });
  // A live text selection owns the surface: hide the block handle
  // so it cannot float over the bubble menu and block its clicks.
  const hideBlockHandle = useEditorState({
    editor,
    selector: ({ editor: ed }) => (ed ? selectionHidesBlockHandle(ed.state) : false),
  });
  useEditorSync({
    editor,
    host,
    hostRef,
    serializeRef,
    emittedRef,
    setHoverBlock,
    setContextOpen,
    setLinkEditOpen,
  });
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
          const created = await hostRef.current.vault.createNote({
            title: firstLine.slice(0, 60) || trCurrent("未命名", "Untitled"),
            body: `${markdown}\n`,
          });
          createdPath = created.path;
          // The block may have moved or been edited while the request
          // was in flight; replacing at the stale pos would destroy a
          // different block. Roll the new page back instead.
          const fresh = revalidateBlock(editor, block);
          if (!fresh) {
            await hostRef.current.vault.deleteNote(created.path).catch(() => undefined);
            toast(
              trCurrent(
                "块已变化，已取消转换（新建页面已删除）",
                "Block changed; conversion cancelled and the new page removed",
              ),
              "error",
            );
            return;
          }
          const stem = (created.path.split("/").pop() ?? created.path).replace(/\.md$/i, "");
          const stemTaken = hostRef.current.vault.notes.some(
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
          toast(trCurrent("已转换为页面", "Turned into page"), "success");
        } catch (err) {
          toast(
            createdPath
              ? trCurrent(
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
      replaceImageRef.current = { pos, kind, node, notePath: hostRef.current.session.notePath };
      replaceFileRef.current?.click();
    },
  };

  const blockFromCoords = (x: number, y: number): BlockRef | null => {
    const found = editor.view.posAtCoords({ left: x, top: y });
    if (!found) return currentBlock(editor);
    return blockAt(editor, found.pos) ?? currentBlock(editor);
  };

  const readOnly = host.session.readOnly;
  return (
    <div
      className={
        (readOnly ? "tiptap-wrap mica-readonly" : "tiptap-wrap") +
        (hideBlockHandle ? " mica-text-selecting" : "")
      }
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
          textSelectionContainsPoint(editor, event.clientX, event.clientY)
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
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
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
                aria-label={tr(lang, "插入块", "Insert block")}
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
              {tr(lang, "在下方插入空段落（Alt+点击在上方）", "Insert empty paragraph below (Alt+click above)")}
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
                aria-label={tr(lang, "选中块", "Select block")}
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
              {tr(lang, "拖拽排序，点击选中块", "Drag to reorder, click to select block")}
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
              aria-label={tr(lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertSlashBlock(editor)}
            >
              <Plus className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
          </TooltipContent>
        </Tooltip>
      </FloatingMenu>

      <BubbleMenu
        editor={editor}
        className="mica-bubble-menu"
        shouldShow={({ editor: ed }) => !readOnly && selectionMenuShouldShow(ed)}
        options={{ placement: "top", offset: 8 }}
      >
        <SelectionToolbar editor={editor} host={host} />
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
              host={host}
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
        <BlockSelectionToolbar editor={editor} host={host} actions={actions} wrapRef={wrapRef} />
      )}
      {!readOnly && <LinkHoverToolbar editor={editor} host={host} wrapRef={wrapRef} />}
      {!readOnly && <TagHoverToolbar editor={editor} host={host} wrapRef={wrapRef} />}
      {!readOnly && <TableOverlay editor={editor} wrapRef={wrapRef} />}
      <FoldOverlay key={host.session.notePath} editor={editor} host={host} wrapRef={wrapRef} />
      {!readOnly && <ListItemOverlay editor={editor} wrapRef={wrapRef} />}
      {!readOnly && <MobileToolbar editor={editor} host={host} actions={actions} />}
      <input
        ref={replaceFileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={tr(lang, "替换图片", "Replace image")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          const target = replaceImageRef.current;
          event.target.value = "";
          if (!file || !target) return;
          void hostRef.current.vault.uploadFiles([file])
            .then((paths) => {
              if (!paths[0]) return;
              if (editor.isDestroyed || hostRef.current.session.notePath !== target.notePath) return;
              const fresh = revalidateNode(editor, target.pos, target.node);
              if (!fresh || fresh.node.type.name !== target.kind) {
                toast(
                  trCurrent("图片已变化，未替换", "Image changed; not replaced"),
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
              toast(err instanceof Error ? err.message : "Upload failed", "error"),
            );
        }}
      />

      <SourceEditDialog
        editor={editor}
        block={sourceEdit}
        onClose={() => setSourceEdit(null)}
      />
      <MoveBlockDialog
        editor={editor}
        host={host}
        block={moveTo}
        onClose={() => setMoveTo(null)}
      />
      <OrderedStartDialog
        editor={editor}
        block={orderedStart}
        onClose={() => setOrderedStartState(null)}
      />
      <CaptionDialog
        editor={editor}
        target={captionEdit}
        onClose={() => setCaptionEdit(null)}
      />
      <LinkDialog
        editor={editor}
        host={host}
        open={linkEditOpen}
        onClose={() => setLinkEditOpen(false)}
      />
    </div>
  );
}
