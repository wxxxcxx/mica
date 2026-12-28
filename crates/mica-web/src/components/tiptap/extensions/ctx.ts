// Editor context shared by every custom extension: the host page's
// callbacks/state handed to NodeViews via a ref, plus the reading-mode
// guard that keys off it.
import type { Lang } from "@/lib/i18n";
import type { AttachmentInfo, NoteSummary } from "@/lib/types";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { useEffect, useState, type MutableRefObject } from "react";

export type EditorCtx = {
  lang: Lang;
  /** Page-level reading mode: view-only, no document edits. */
  readOnly: boolean;
  notePath: string;
  templates: { name: string; description?: string }[];
  loadTemplateContent: (name: string) => Promise<string | null>;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  isWikiResolved: (target: string) => boolean;
  wikiComplete: boolean;
  uploadFiles: (files: File[]) => Promise<string[]>;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  /** Read-only excerpt of an embedded note; null when unresolvable. */
  loadNotePreview: (target: string) => Promise<string | null>;
};

export type CtxRef = MutableRefObject<EditorCtx>;

/** Meta flag for the external-reload replacement, the one document
 *  change allowed through the reading-mode guard. */
export const EXTERNAL_RELOAD_META = "micaExternalReload";

/** Meta flag on the transaction dispatched when reading mode flips,
 *  so NodeViews re-read ctx.readOnly (React node views do not
 *  re-render on a bare meta transaction). */
export const READONLY_TOGGLE_META = "micaReadOnlyToggle";

/** Re-render this NodeView when reading mode flips. */
export function useReadOnlyTick(editor: Editor) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (transaction.getMeta(READONLY_TOGGLE_META)) setTick((v) => v + 1);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);
}

/**
 * Reading-mode hard guard. `editor.setEditable(false)` stops typing,
 * but programmatic transactions (task checkbox, keymap commands,
 * NodeView updateAttributes, dialogs) still dispatch — so while
 * reading, every document-changing transaction is filtered out at
 * the plugin layer. Selection/meta transactions (fold, TOC jump)
 * pass; the external-reload replacement carries EXTERNAL_RELOAD_META.
 */
export function makeReadOnlyGuard(ctxRef: CtxRef) {
  return Extension.create({
    name: "micaReadOnlyGuard",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          filterTransaction: (transaction) =>
            !ctxRef.current.readOnly ||
            !transaction.docChanged ||
            transaction.getMeta(EXTERNAL_RELOAD_META) === true,
        }),
      ];
    },
  });
}
