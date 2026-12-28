// Source-edit dialog: raw Markdown for one block, parsed back on confirm.
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { blockMarkdown, replaceBlockWithMarkdown, type BlockRef } from "../blockops";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { Textarea } from "../../ui/textarea";

export function SourceEditDialog({
  editor,
  block,
  onClose,
}: {
  editor: Editor;
  block: BlockRef | null;
  onClose: () => void;
}) {
  const { lang } = useTranslation();
  const onToast = useToast();
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (block) setDraft(blockMarkdown(editor, block));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block]);

  return (
    <Dialog open={block !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr(lang, "源码编辑此块", "Edit block source")}</DialogTitle>
          <DialogDescription>
            {tr(lang, "Markdown 原文，确认后解析回块。", "Raw Markdown; parsed back into a block on confirm.")}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          className="mica-source-textarea mono min-h-0 resize-y text-[13.5px] leading-[1.6]"
          value={draft}
          rows={Math.max(4, draft.split("\n").length + 1)}
          aria-label={tr(lang, "块 Markdown 源码", "Block Markdown source")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
        <DialogFooter>
          <Button type="button" variant="ghost" className="transition-transform motion-safe:active:scale-95" onClick={onClose}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button
            type="button"
            className="transition-transform motion-safe:active:scale-95"
            onClick={() => {
              if (!block) return;
              if (replaceBlockWithMarkdown(editor, block, draft)) {
                onClose();
              } else {
                // Keep the dialog (and the draft) instead of silently
                // discarding it when the block changed underneath.
                onToast(
                  tr(lang, "块已变化，未应用源码编辑", "Block changed; source edit not applied"),
                  "error",
                );
              }
            }}
          >
            {tr(lang, "确定", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
