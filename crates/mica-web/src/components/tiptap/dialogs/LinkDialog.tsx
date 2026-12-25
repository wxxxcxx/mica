// Link dialog: set a URL on the current range, or insert a wiki link picked
// from the note list; also removes an existing link.
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import { tr, type Lang } from "@/lib/i18n";
import type { NoteSummary } from "@/lib/types";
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

function applyLink(editor: Editor, href: string) {
  if (editor.state.selection.empty && !editor.isActive("link")) {
    editor.chain().focus().insertContent({
      type: "text",
      text: href,
      marks: [{ type: "link", attrs: { href } }],
    }).run();
  } else {
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }
}

export function LinkDialog({
  editor,
  lang,
  allNotes,
  open,
  onClose,
}: {
  editor: Editor;
  lang: Lang;
  allNotes: NoteSummary[];
  open: boolean;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!open) return;
    setValue(
      editor.isActive("link") ? String(editor.getAttributes("link").href ?? "") : "",
    );
  }, [editor, open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr(lang, "链接", "Link")}</DialogTitle>
          <DialogDescription>{tr(lang, "输入 URL，或选择笔记插入双链。", "Enter a URL, or pick a note for a wiki link.")}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          className="mica-move-input"
          value={value}
          placeholder="https://…"
          aria-label={tr(lang, "链接 URL", "Link URL")}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter" && value.trim()) {
              applyLink(editor, value.trim());
              onClose();
            }
          }}
        />
        <div className="mica-move-list">
          {allNotes
            .filter((note) => {
              const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
              return !value || stem.toLowerCase().includes(value.toLowerCase()) || note.title.toLowerCase().includes(value.toLowerCase());
            })
            .slice(0, 6)
            .map((note) => {
              const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
              return (
                <button
                  key={note.path}
                  type="button"
                  onClick={() => {
                    const { from, to } = editor.state.selection;
                    const label = editor.state.doc.textBetween(from, to);
                    const chain = editor.chain().focus();
                    if (from !== to) chain.deleteRange({ from, to });
                    chain.insertContent({
                      type: "wikiLink",
                      attrs: { target: stem, heading: null, alias: label && label !== stem ? label : null },
                    }).run();
                    onClose();
                  }}
                >
                  <span>[[{stem}]]</span>
                  <span className="mono">{note.path}</span>
                </button>
              );
            })}
        </div>
        <DialogFooter>
          {editor.isActive("link") && (
            <Button
              type="button"
              variant="ghost"
              className="transition-transform motion-safe:active:scale-95"
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                onClose();
              }}
            >
              {tr(lang, "移除链接", "Remove link")}
            </Button>
          )}
          <Button type="button" variant="ghost" className="transition-transform motion-safe:active:scale-95" onClick={onClose}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button
            type="button"
            className="transition-transform motion-safe:active:scale-95"
            onClick={() => {
              if (value.trim()) applyLink(editor, value.trim());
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
