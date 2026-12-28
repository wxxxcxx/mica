// Editor instance lifecycle: template list for the slash menu, the
// live EditorCtx handed to extensions/menus, debounced whole-document
// serialisation, useEditor creation, and selection restore after a
// recreation. Extracted verbatim from TiptapEditor; behaviour is
// unchanged. One options object: the shell owns props/refs, this hook
// owns everything derived from them.
import { useEffect, useRef, useState } from "react";
import { useEditor, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { apiClient } from "@/lib/api";
import { stripFrontmatter } from "@/lib/markdown";
import { createDebounced } from "@/lib/debounce";
import type { EditorCtx } from "../extensions";
import { readingLinkAction } from "@/lib/readingMode";
import { buildExtensions, type TiptapEditorProps } from "../build";
import { insertPaste } from "../paste";
import { blockAt, dropBoundary, insertBlocksCopy } from "../blockops";

export type UseEditorInstanceOptions = {
  props: TiptapEditorProps;
  propsRef: { current: TiptapEditorProps };
  gripDragRef: { current: boolean };
};

export function useEditorInstance(options: UseEditorInstanceOptions) {
  const { props, propsRef, gripDragRef } = options;
  const [templates, setTemplates] = useState<{ name: string; description?: string }[]>([]);
  // The live editor instance. useEditor options are captured when the
  // editor is created, so callbacks inside them must reach the current
  // editor through this ref — closing over the render-scope `editor`
  // variable pinned the first note's (destroyed) editor and paste
  // after a note switch silently went nowhere.
  const editorRef = useRef<Editor | null>(null);
  const selectionRef = useRef<{ notePath: string; from: number; to: number } | null>(null);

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

  return { editor, ctx, editorRef, serializeRef, emittedRef };
}
