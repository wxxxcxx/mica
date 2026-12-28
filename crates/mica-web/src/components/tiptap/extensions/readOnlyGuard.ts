// Reading-mode guard keyed off the EditorHost (see ../host): the
// transaction filter, its meta flags, and the NodeView re-render tick.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { useEffect, useState } from "react";
import type { EditorHostRef } from "../host";

/** Meta flag for the external-reload replacement, the one document
 *  change allowed through the reading-mode guard. */
export const EXTERNAL_RELOAD_META = "micaExternalReload";

/** Meta flag on the transaction dispatched when reading mode flips,
 *  so NodeViews re-read host.session.readOnly (React node views do not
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
export function makeReadOnlyGuard(hostRef: EditorHostRef) {
  return Extension.create({
    name: "micaReadOnlyGuard",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          filterTransaction: (transaction) =>
            !hostRef.current.session.readOnly ||
            !transaction.docChanged ||
            transaction.getMeta(EXTERNAL_RELOAD_META) === true,
        }),
      ];
    },
  });
}
