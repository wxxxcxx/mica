// Editor instance lifecycle: debounced whole-document serialisation,
// useEditor creation against the EditorHost seam (../host), and
// selection restore after a recreation. The shell owns the host; this
// hook owns the live host ref handed to extensions and everything
// derived from the editor instance. Host data/capabilities (templates,
// previews, uploads) arrive through the host — no API client here.
import { useEffect, useRef } from "react";
import { useEditor, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { createDebounced } from "@/lib/debounce";
import { usePreferences } from "@/app/preferences";
import type { EditorHost } from "../host";
import { readingLinkAction } from "@/lib/readingMode";
import {
  isDuplicateReadingOpen,
  type ReadingOpenStamp,
} from "../linkhover";
import { buildExtensions } from "../build";
import { decideElementClick } from "../element-framework/click";
import { insertPaste } from "../paste";
import { blockAt, dropBoundary, insertBlocksCopy } from "../blockops";

/** Claim a repeat click on a reading-mode anchor so its native
 *  target=_blank navigation cannot fire a second tab. */
function claimReadingAnchor(readOnly: boolean, event: MouseEvent): boolean {
  if (!readOnly) return false;
  const anchor = (event.target as HTMLElement).closest?.("a[href]");
  return Boolean(
    anchor && !anchor.closest(".mica-link-card-wrap, .mica-file-card"),
  );
}

export type UseEditorInstanceOptions = {
  host: EditorHost;
  gripDragRef: { current: boolean };
};

export function useEditorInstance(options: UseEditorInstanceOptions) {
  const { host, gripDragRef } = options;
  const { prefs } = usePreferences();
  // Live host for extension closures: replaced on every render so a
  // note switch (or vault refresh) is visible without recreating the
  // editor.
  const hostRef = useRef<EditorHost>(host);
  hostRef.current = host;
  // Last reading-mode link open, for de-duplicating ProseMirror's
  // double dispatch of one touch tap (see isDuplicateReadingOpen).
  const readingOpenRef = useRef<ReadingOpenStamp | null>(null);
  // The live editor instance. useEditor options are captured when the
  // editor is created, so callbacks inside them must reach the current
  // editor through this ref — closing over the render-scope `editor`
  // variable pinned the first note's (destroyed) editor and paste
  // after a note switch silently went nowhere.
  const editorRef = useRef<Editor | null>(null);
  const selectionRef = useRef<{ notePath: string; from: number; to: number } | null>(null);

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
        hostRef.current.document.onChange(normalized);
      },
      250,
      1000,
    );
  }

  const editor: Editor | null = useEditor(
    {
      editable: !host.session.readOnly,
      extensions: buildExtensions(hostRef),
      content: host.document.value,
      contentType: "markdown",
      enableInputRules: prefs.mdShortcuts,
      editorProps: {
        attributes: {
          class: "tiptap-doc",
          spellcheck: String(prefs.spellcheck),
        },
        handleClick: (_view, _pos, event) => {
          // Reading mode follows Markdown links with a plain click
          // (editing mode keeps click-to-place-caret). Wikilink and
          // #tag clicks have their own handlers and never reach an
          // anchor here; unsafe schemes stay inert.
          if (!hostRef.current.session.readOnly) return false;
          // Reading links use the activate policy; Shift/Alt are
          // selection gestures and claim the anchor without opening.
          const decision = decideElementClick("activate", event, {
            readOnly: true,
            touch: false,
            wasSelected: false,
          });
          const anchor = (event.target as HTMLElement).closest?.("a[href]");
          if (!anchor || anchor.closest(".mica-link-card-wrap, .mica-file-card")) return false;
          const href = anchor.getAttribute("href") ?? "";
          const action = readingLinkAction(href);
          // Every anchor click is claimed, inert ones included:
          // returning false let the anchor's native target=_blank
          // navigation fire, so a #fragment, a relative attachment
          // or an unsafe href (rendered empty) opened a duplicate
          // or broken tab instead of staying put.
          if (action.kind === "none" || decision !== "activate") return true;
          const stamp: ReadingOpenStamp = {
            href,
            x: event.clientX,
            y: event.clientY,
            at: performance.now(),
          };
          if (isDuplicateReadingOpen(readingOpenRef.current, stamp)) return true;
          readingOpenRef.current = stamp;
          if (action.kind === "external") {
            window.open(action.href, "_blank", "noopener,noreferrer");
          } else {
            hostRef.current.ui.openWiki(action.target, false);
          }
          return true;
        },
        // A double/triple click's first click already followed the
        // link; without claiming these, the anchor's native
        // navigation opened a second tab on the repeat click.
        handleDoubleClick: (_view, _pos, event) =>
          claimReadingAnchor(hostRef.current.session.readOnly, event),
        handleTripleClick: (_view, _pos, event) =>
          claimReadingAnchor(hostRef.current.session.readOnly, event),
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
          notePath: hostRef.current.session.notePath,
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
    [host.session.notePath, prefs.mdShortcuts],
  );

  useEffect(() => {
    editorRef.current = editor;
    if (!editor) return;
    // Restore the cursor after an mdShortcuts-driven recreation of
    // the same note (a note switch starts at the top as before).
    const saved = selectionRef.current;
    if (saved && saved.notePath === hostRef.current.session.notePath) {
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

  return { editor, hostRef, editorRef, serializeRef, emittedRef };
}
