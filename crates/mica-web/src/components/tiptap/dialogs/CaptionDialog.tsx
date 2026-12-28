// Image / wiki-embed caption dialog: stored in the image alt or embed alias.
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { tr } from "@/lib/i18n";
import type { EditorHost } from "../host";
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
import { revalidateNode } from "../blockops";
import type { Node as PMNode } from "@tiptap/pm/model";

export type CaptionTarget = {
  pos: number;
  kind: "image" | "wikiEmbed";
  value: string;
  node: PMNode;
};

export function CaptionDialog({
  editor,
  host,
  target,
  onClose,
}: {
  editor: Editor;
  host: EditorHost;
  target: CaptionTarget | null;
  onClose: () => void;
}) {
  const lang = host.session.lang;
  const [value, setValue] = useState("");

  useEffect(() => {
    if (target) setValue(target.value);
  }, [target]);

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr(lang, "图片图注", "Image caption")}</DialogTitle>
          <DialogDescription>{tr(lang, "图注会显示在图片下方。", "Shown below the image.")}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          className="mica-move-input"
          value={value}
          aria-label={tr(lang, "图注", "Caption")}
          onChange={(event) => setValue(event.target.value)}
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
              if (target) {
                // Revalidate: writing at the captured pos after the
                // doc shifted would caption a different node.
                const fresh = revalidateNode(editor, target.pos, target.node);
                if (fresh && fresh.node.type.name === target.kind) {
                  editor.view.dispatch(
                    editor.state.tr.setNodeMarkup(fresh.pos, undefined, {
                      ...fresh.node.attrs,
                      ...(target.kind === "image"
                        ? { alt: value.trim() }
                        : { caption: value.trim() }),
                    }),
                  );
                }
              }
              onClose();
            }}
          >
            {tr(lang, "确定", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
