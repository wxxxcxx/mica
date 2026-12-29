// Link dialog: set a URL on the current range, or insert a wiki link picked
// from the note list; also removes an existing link.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import type { EditorHost } from "../host";
import { normalizeLinkHref } from "@/lib/linkSafety";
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
  host,
  open,
  onClose,
}: {
  editor: Editor;
  host: EditorHost;
  open: boolean;
  onClose: () => void;
}) {
  const { lang } = useTranslation();
  const allNotes = host.vault.notes;
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  // Cancelling (button or Escape) returns focus to the editor:
  // Radix otherwise drops it on <body> and typing goes nowhere
  // until the user clicks back in. Outside-click close keeps the
  // clicked element's focus, so it does not go through here.
  const cancel = () => {
    onClose();
    editor.view.focus();
  };
  const submit = () => {
    // Empty is not a silent cancel: with an existing link, clearing
    // the field and pressing Enter/Done used to close and keep the
    // link, indistinguishable from removing it. Done is disabled
    // while empty (AFFiNE's confirm likewise); Remove is explicit.
    if (!value.trim()) return;
    const href = normalizeLinkHref(value);
    if (!href) {
      // javascript:/data:/... must never reach the file.
      setError(tr(lang, "不支持的链接协议（仅 http/https/mailto/tel 与相对路径）", "Unsupported link scheme (http/https/mailto/tel and relative paths only)"));
      return;
    }
    applyLink(editor, href);
    onClose();
  };
  const stemCounts = new Map<string, number>();
  for (const note of allNotes) {
    const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }

  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!open) return;
    setError("");
    setValue(
      editor.isActive("link") ? String(editor.getAttributes("link").href ?? "") : "",
    );
    // Select the prefilled URL so typing replaces it (AFFiNE's edit
    // popup selects the text; a caret at the end appends instead).
    const timer = window.setTimeout(() => inputRef.current?.select(), 0);
    return () => window.clearTimeout(timer);
  }, [editor, open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        onEscapeKeyDown={() => {
          // After Radix closes, restore the editor caret/focus.
          window.setTimeout(() => editor.view.focus(), 0);
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr(lang, "链接", "Link")}</DialogTitle>
          <DialogDescription>{tr(lang, "输入 URL，或选择笔记插入双链。", "Enter a URL, or pick a note for a wiki link.")}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          ref={inputRef}
          className="mica-move-input"
          value={value}
          placeholder="https://…"
          aria-label={tr(lang, "链接 URL", "Link URL")}
          onChange={(event) => { setValue(event.target.value); setError(""); }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") submit();
          }}
        />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="mica-move-list">
          {allNotes
            .filter((note) => {
              const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
              return !value || stem.toLowerCase().includes(value.toLowerCase()) || note.title.toLowerCase().includes(value.toLowerCase());
            })
            .slice(0, 6)
            .map((note) => {
              const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
              // Same-stem notes: the target must carry the full path
              // or the link resolves to the wrong note.
              const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
              const target = ambiguous ? note.path.replace(/\.md$/i, "") : stem;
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
                      attrs: { target, heading: null, alias: label && label !== stem ? label : null },
                    }).run();
                    onClose();
                  }}
                >
                  <span>[[{target}]]</span>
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
          <Button type="button" variant="ghost" className="transition-transform motion-safe:active:scale-95" onClick={cancel}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button
            type="button"
            className="transition-transform motion-safe:active:scale-95"
            disabled={!value.trim()}
            onClick={submit}
          >
            {tr(lang, "确定", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
