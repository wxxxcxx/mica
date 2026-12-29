// Re-render trigger for absolutely positioned overlays: fold triangles
// only react to doc/viewport/scroll changes, list tools only while the
// selection is inside a list item.
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { currentListItem } from "../../blockops";

export function useEditorTick(editor: Editor, mode: "fold" | "list") {
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    let wasActive = false;
    const update = () => setTick((value) => value + 1);
    const throttled = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        update();
      });
    };
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (mode === "fold") {
        if (transaction.docChanged) update();
        return;
      }
      const active = currentListItem(editor) !== null;
      if (active || wasActive) update();
      wasActive = active;
    };
    editor.on("transaction", onTransaction);
    window.addEventListener("resize", throttled);
    if (mode === "fold") window.addEventListener("scroll", throttled, true);
    return () => {
      editor.off("transaction", onTransaction);
      window.removeEventListener("resize", throttled);
      window.removeEventListener("scroll", throttled, true);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [editor, mode]);
}

