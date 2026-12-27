// Tiptap (ProseMirror) block editor — ADR 0019.
//
// Contract with EditorView: `value` is the note body Markdown (frontmatter
// already split off outside the editor). The editor only calls onChange
// after an actual document edit, so opening a note never rewrites it;
// saving stays on EditorView's existing PATCH + expected_hash CAS path.
// Whole-document canonicalisation on save is the accepted ADR 0019 trade-off.
//
// UI (batch 3): drag handle + block menu, right-click / long-press menu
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
import type { EditorCtx } from "./extensions";
import { buildExtensions, type TiptapEditorProps } from "./build";
import {
  BlockMenuItems,
  MobileToolbar,
  SelectionToolbar,
  selectionContainsAtom,
  selectionMenuShouldShow,
  type BlockMenuActions,
} from "./menus";
import { insertPaste } from "./paste";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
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
  const [handleMenuOpen, setHandleMenuOpen] = useState(false);
  const [handleOffset, setHandleOffset] = useState(0);
  const [contextBlock, setContextBlock] = useState<BlockRef | null>(null);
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
  const gripPressRef = useRef<{ x: number; y: number; wasOpen: boolean } | null>(null);
  const convertBusyRef = useRef(false);
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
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
  // True only during the synthetic contextmenu dispatch from the
  // long-press timer, so the selection guard below can tell it apart
  // from a native contextmenu (double-tap / long-press word select).
  const syntheticContextRef = useRef(false);
  // Touch drag on the grip (HTML5 drag never fires for touch):
  // pointer capture + insertion-boundary tracking, drop indicator
  // rendered as an overlay in the wrap.
  const touchDragRef = useRef<{
    pointerId: number;
    block: BlockRef;
    startY: number;
    lastY: number;
    active: boolean;
    boundary: number | null;
    scrollTimer: number | null;
  } | null>(null);
  const [dropTop, setDropTop] = useState<number | null>(null);
  const handleMenuOpenRef = useRef(false);
  handleMenuOpenRef.current = handleMenuOpen;
  const contextTriggerRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
      if (touchDragRef.current?.scrollTimer) {
        window.clearInterval(touchDragRef.current.scrollTimer);
      }
      touchDragRef.current = null;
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
      extensions: buildExtensions(props, ctxRef),
      content: props.value,
      contentType: "markdown",
      enableInputRules: props.prefs.mdShortcuts,
      editorProps: {
        attributes: {
          class: "tiptap-doc",
          spellcheck: String(props.prefs.spellcheck),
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
      if (editor.isDestroyed || !editor.isEditable || handleMenuOpenRef.current) return;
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
    const drag = touchDragRef.current;
    touchDragRef.current = null;
    if (drag?.scrollTimer) window.clearInterval(drag.scrollTimer);
    setDropTop(null);
    if (commit && drag?.active && drag.boundary !== null) {
      moveBlockToBoundary(editor, drag.block, drag.boundary);
    }
  };

  const updateTouchDrag = (clientY: number) => {
    const drag = touchDragRef.current;
    if (!drag) return;
    drag.lastY = clientY;
    if (!drag.active) {
      if (Math.abs(clientY - drag.startY) <= 8) return;
      drag.active = true;
      // Edge auto-scroll while the finger is held near the visual
      // viewport's top/bottom (keyboard shrinks it from below).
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
        if (scroller) scroller.scrollTop += delta;
        else window.scrollBy(0, delta);
        const target = boundaryFromY(current.lastY);
        if (target) {
          current.boundary = target.boundary;
          setDropTop(target.top);
        }
      }, 50);
    }
    const target = boundaryFromY(clientY);
    if (target) {
      drag.boundary = target.boundary;
      setDropTop(target.top);
    }
  };

  return (
    <div
      className="tiptap-wrap"
      ref={wrapRef}
      onContextMenuCapture={(event) => {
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
        if (
          !syntheticContextRef.current &&
          window.matchMedia("(max-width: 767px)").matches &&
          textSelectionContainsPoint(event.clientX, event.clientY)
        ) {
          event.stopPropagation();
        }
      }}
      onContextMenu={(event) => {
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
        if ((event.target as HTMLElement).closest("input, textarea, select")) return;
        // A press inside a selection that already existed at press
        // time is adjusting/extending it; do not arm the block menu
        // over it. A selection the browser creates during this press
        // does not cancel the long-press menu (checked only here, at
        // down), and a press outside the selection still arms it.
        if (textSelectionContainsPoint(event.clientX, event.clientY)) return;
        const { clientX: x, clientY: y } = event;
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            longPressRef.current = null;
            const block = blockFromCoords(x, y);
            if (block) {
              suppressClickRef.current = true;
              const found = editor.view.posAtCoords({ left: x, top: y });
              if (found) ensureMenuSelection(editor, block, found.pos);
              setContextBlock(block);
              setContextPos(found?.pos ?? null);
              // Dispatch on the ContextMenu trigger itself: Radix
              // listens there, and an event on the wrapper only
              // bubbles away from the trigger, never reaching it.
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
            }
          }, 550),
        };
      }}
      onPointerLeave={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
      }}
      onPointerMove={(event) => {
        const press = longPressRef.current;
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
          window.clearTimeout(press.timer);
          longPressRef.current = null;
        }
      }}
      onPointerUp={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
        // If no click follows the long-press (pointercancel etc.),
        // don't let the suppression eat a later legitimate tap.
        if (suppressClickRef.current) {
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 400);
        }
      }}
      onPointerCancel={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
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
                  if (block) {
                    insertParagraphAfter(editor, block, event.altKey);
                    editor.chain().focus().insertContent("/").run();
                  }
                }}
              >
                <Plus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {tr(props.lang, "在下方插入块（Alt+点击在上方）", "Insert block below (Alt+click above)")}
            </TooltipContent>
          </Tooltip>
          <DropdownMenu open={handleMenuOpen} onOpenChange={setHandleMenuOpen}>
            {/* The Radix trigger is only the menu anchor: it toggles
                on pointerdown, which opened the menu before a drag
                could start. The grip stops pointerdown/keydown from
                reaching it (no preventDefault, so the handle's
                native drag still begins) and opens the controlled
                menu on click instead. */}
            <DropdownMenuTrigger asChild>
              <span className="inline-flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="mica-handle-btn mica-grip h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
                  aria-label={tr(props.lang, "块菜单", "Block menu")}
                  aria-haspopup="menu"
                  aria-expanded={handleMenuOpen}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    gripPressRef.current = { x: event.clientX, y: event.clientY, wasOpen: handleMenuOpen };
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
                    // not a menu request. Keyboard clicks have no
                    // press pos and always open.
                    if (
                      press &&
                      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6
                    ) {
                      return;
                    }
                    // If the menu was open at press time, Radix's
                    // outside-pointerdown already closed it; this
                    // click must not reopen it.
                    if (press?.wasOpen) {
                      setHandleMenuOpen(false);
                      return;
                    }
                    const block = hoverBlock ?? currentBlock(editor);
                    if (block) ensureMenuSelection(editor, block);
                    setHandleMenuOpen(true);
                  }}
                >
                  <GripVertical className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6}>
                {tr(props.lang, "拖拽排序，点击打开块菜单", "Drag to reorder, click for block menu")}
              </TooltipContent>
            </Tooltip>
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="bottom" className="mica-block-sheet">
              {(hoverBlock ?? currentBlock(editor)) && (
                <BlockMenuItems
                  editor={editor}
                  block={(hoverBlock ?? currentBlock(editor)) as BlockRef}
                  ctx={ctx}
                  actions={actions}
                  variant="dropdown"
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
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
        shouldShow={({ editor: ed }) => selectionMenuShouldShow(ed)}
        options={{ placement: "top", offset: 8 }}
      >
        <SelectionToolbar editor={editor} ctx={ctx} />
      </BubbleMenu>

      <ContextMenu>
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
      <TableOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <FoldOverlay key={props.notePath} editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <ListItemOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <MobileToolbar editor={editor} ctx={ctx} />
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
