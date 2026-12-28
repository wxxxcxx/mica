// Post-creation editor synchronisation: pending-serialisation flush
// on hide/note switch, hover snapshot freshness, live preferences,
// reading-mode toggle, external reload, link-editor command
// registration, and
// drag-handle lane hover. Extracted verbatim from TiptapEditor, in
// the original effect order.
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Editor } from "@tiptap/react";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { tr } from "@/lib/i18n";
import { usePreferences } from "@/app/preferences";
import type { createDebounced } from "@/lib/debounce";
import { EXTERNAL_RELOAD_META, READONLY_TOGGLE_META } from "../extensions";
import { clampSelection } from "@/lib/readingMode";
import type { EditorHost, EditorHostRef } from "../host";
import { selectionContainsAtom } from "../menus";
import { blockAt, revalidateBlock, type BlockRef } from "../blockops";
import type { Node as PMNode } from "@tiptap/pm/model";

export type UseEditorSyncOptions = {
  editor: Editor | null;
  host: EditorHost;
  hostRef: EditorHostRef;
  serializeRef: { current: ReturnType<typeof createDebounced> | null };
  emittedRef: { current: string | null };
  setHoverBlock: Dispatch<SetStateAction<BlockRef | null>>;
  setContextOpen: Dispatch<SetStateAction<boolean>>;
  setLinkEditOpen: Dispatch<SetStateAction<boolean>>;
};

export function useEditorSync(options: UseEditorSyncOptions) {
  const {
    editor,
    host,
    hostRef,
    serializeRef,
    emittedRef,
    setHoverBlock,
    setContextOpen,
    setLinkEditOpen,
  } = options;
  const { prefs, lang } = usePreferences();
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
  }, [host.session.notePath]);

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
    editor.view.dom.setAttribute("spellcheck", String(prefs.spellcheck));
  }, [editor, prefs.spellcheck]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const placeholder = editor.extensionManager.extensions.find(
      (extension) => extension.name === "placeholder",
    );
    if (placeholder) {
      placeholder.options.placeholder = tr(
        lang,
        "输入 / 插入块，或直接开始写…",
        "Type / for blocks, or just start writing…",
      );
    }
    // Nudge decorations/menus/node views to re-read the language.
    editor.view.dispatch(editor.state.tr.setMeta("preventUpdate", true));
  }, [editor, lang]);

  // Reading mode: entering saves the caret/selection and blurs (the
  // mobile keyboard drops with it); leaving restores the selection
  // near where it was and refocuses. The document, scroll position
  // and undo history are untouched — only `editable` flips, plus a
  // meta transaction so NodeViews re-read host.session.readOnly. Pending
  // serialisation flushes first so the last edit is not stranded
  // behind the guard (it reads the doc; it never writes it).
  const readingSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const wasReadOnlyRef = useRef(host.session.readOnly);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const readOnly = host.session.readOnly;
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
  }, [editor, host.session.readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (emittedRef.current === host.document.value) return;
    // A pending serialisation of the pre-reload doc must not land
    // after the external content replaces it.
    serializeRef.current?.cancel();
    if (editor.getMarkdown() === host.document.value.replace(/\n$/, "")) return;
    emittedRef.current = host.document.value;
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
      .setContent(host.document.value, { contentType: "markdown", emitUpdate: false })
      .run();
    const { doc, schema, plugins } = editor.state;
    const selection = TextSelection.near(
      doc.resolve(Math.min(caret, doc.content.size)),
    );
    editor.view.updateState(EditorState.create({ schema, doc, plugins, selection }));
    // Let menus/overlays re-evaluate against the fresh state.
    editor.view.dispatch(editor.state.tr.setMeta("preventUpdate", true));
  }, [editor, host.document.value]);

  useEffect(() => {
    if (!editor) return;
    const open = () => {
      if (hostRef.current.session.readOnly) return;
      if (editor.isActive("codeBlock") || selectionContainsAtom(editor)) return;
      if (editor.state.selection.empty && editor.isActive("link")) {
        editor.chain().focus().extendMarkRange("link").run();
      }
      setLinkEditOpen(true);
    };
    // Session command slot (host.commands): the Mod-k keymap invokes
    // openLinkEditor; the opener with its guards registers here.
    hostRef.current.commands.registerLinkEditor(open);
    return () => hostRef.current.commands.registerLinkEditor(null);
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
}
