// Move-block dialog: append one block to the end of another note and remove
// it here. Rolls the appended copy back when the block changes mid-flight.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { apiClient } from "@/lib/api";
import { tr, type Lang } from "@/lib/i18n";
import { stripFrontmatter } from "@/lib/markdown";
import type { NoteSummary } from "@/lib/types";
import { errorMessage } from "@/lib/errorMessage";
import { blockMarkdown, deleteBlock, revalidateBlock, type BlockRef } from "../blockops";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";

export function MoveBlockDialog({
  editor,
  lang,
  allNotes,
  notePath,
  block,
  onClose,
  onToast,
}: {
  editor: Editor;
  lang: Lang;
  allNotes: NoteSummary[];
  notePath: string;
  block: BlockRef | null;
  onClose: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (block) setQuery("");
  }, [block]);

  return (
    <Dialog open={block !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr(lang, "移动块到笔记", "Move block to note")}</DialogTitle>
          <DialogDescription>
            {tr(lang, "块将追加到目标笔记末尾并从本文移除。", "The block is appended to the target note and removed here.")}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          className="mica-move-input"
          value={query}
          placeholder={tr(lang, "搜索笔记", "Search notes")}
          aria-label={tr(lang, "搜索笔记", "Search notes")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="mica-move-list">
          {allNotes
            .filter((note) => note.path !== notePath)
            .filter(
              (note) =>
                !query ||
                note.title.toLowerCase().includes(query.toLowerCase()) ||
                note.path.toLowerCase().includes(query.toLowerCase()),
            )
            .slice(0, 12)
            .map((note) => (
              <Button
                key={note.path}
                type="button"
                variant="ghost"
                disabled={busy}
                className="h-auto w-full justify-between px-2.5 py-2 font-normal transition-transform motion-safe:active:scale-[0.99]"
                onClick={() => {
                  // The dialog stays open during the append request;
                  // without this guard a double click appended the
                  // block to the target twice.
                  if (!block || busyRef.current) return;
                  busyRef.current = true;
                  setBusy(true);
                  const captured = block;
                  void (async () => {
                    try {
                    const fresh = revalidateBlock(editor, captured);
                    if (!fresh) {
                      onClose();
                      onToast(
                        tr(lang, "块已变化，已取消移动", "Block changed; move cancelled"),
                        "error",
                      );
                      return;
                    }
                    const markdown = blockMarkdown(editor, fresh);
                    const appended = `\n${markdown}\n`;
                    try {
                      await apiClient.patchNote(note.path, { append: appended });
                    } catch (err) {
                      onToast(errorMessage(err, "Failed"), "error");
                      return;
                    }
                    // Re-check after the await: if the block changed
                    // meanwhile, deleting it would lose the new text
                    // while a copy already landed in the target.
                    // Roll the appended copy back instead.
                    if (!deleteBlock(editor, fresh)) {
                      let rolledBack = false;
                      try {
                        const detail = await apiClient.note(note.path);
                        if (detail.content.endsWith(appended)) {
                          const restored = detail.content.slice(
                            0,
                            detail.content.length - appended.length,
                          );
                          await apiClient.patchNote(note.path, {
                            body: stripFrontmatter(restored, detail.frontmatter_format),
                            expected_hash: detail.content_hash,
                          });
                          rolledBack = true;
                        }
                      } catch {
                        rolledBack = false;
                      }
                      onClose();
                      onToast(
                        rolledBack
                          ? tr(
                              lang,
                              "块已变化，已取消移动并回滚目标笔记",
                              "Block changed; move cancelled and target rolled back",
                            )
                          : tr(
                              lang,
                              `块已变化，副本已追加到 ${note.path}，请手动处理`,
                              `Block changed; a copy was appended to ${note.path}, please reconcile manually`,
                            ),
                        "error",
                      );
                      return;
                    }
                    onClose();
                    onToast(tr(lang, "已移动", "Moved"), "success");
                    } finally {
                      busyRef.current = false;
                      setBusy(false);
                    }
                  })();
                }}
              >
                <span>{note.title}</span>
                <span className="mono">{note.path}</span>
              </Button>
            ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
