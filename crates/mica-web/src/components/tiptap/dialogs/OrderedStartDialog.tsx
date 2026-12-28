// Ordered-list start-number dialog: writes the first item number to Markdown.
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { tr } from "@/lib/i18n";
import type { EditorHost } from "../host";
import { setOrderedStart, type BlockRef } from "../blockops";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";

export function OrderedStartDialog({
  editor,
  host,
  block,
  onClose,
}: {
  editor: Editor;
  host: EditorHost;
  block: BlockRef | null;
  onClose: () => void;
}) {
  const lang = host.session.lang;
  const [value, setValue] = useState("1");

  useEffect(() => {
    if (block) setValue(String(block.node.attrs.start ?? 1));
  }, [block]);

  const submit = () => {
    // An empty field is not 0: Number("") === 0 would silently
    // renumber the list from zero. 0 itself is a valid start.
    if (!block || value.trim() === "" || !Number.isFinite(Number(value))) {
      onClose();
      return;
    }
    setOrderedStart(editor, block, Number(value));
    onClose();
  };

  return (
    <Dialog open={block !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr(lang, "有序列表起始编号", "Ordered list start number")}</DialogTitle>
          <DialogDescription>{tr(lang, "首项编号写入 Markdown（如 3.）。", "Written as the first item number in Markdown (e.g. 3.).")}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          type="number"
          min={0}
          max={9999}
          className="mica-move-input"
          value={value}
          aria-label={tr(lang, "起始编号", "Start number")}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") submit();
          }}
        />
        <DialogFooter>
          <Button type="button" variant="ghost" className="transition-transform motion-safe:active:scale-95" onClick={onClose}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button
            type="button"
            className="transition-transform motion-safe:active:scale-95"
            onClick={submit}
          >
            {tr(lang, "确定", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
