// #tag editor popover: rename, or pick an existing tag; the
// footer jumps to the tag search with the committed name.
import { useRef, useState } from "react";
import { Hash } from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { Button } from "../../../ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../../ui/command";
import type { ElementEditorClose, ElementEditorContext } from "../../element-framework/definition";
import { EditorFooter } from "../../element-framework/ui";
import {
  normalizeTagInput,
  tagAtRange,
  tagEditTransaction,
  tagPickerItems,
} from "./model";

type EditorProps = {
  ctx: ElementEditorContext;
  close: ElementEditorClose;
};

export function TagEditor({ ctx, close }: EditorProps) {
  const { lang } = useTranslation();
  const toast = useToast();
  const range = ctx.range;
  const [initial] = useState<string | null>(() => tagAtRange(ctx.editor.state, range));
  const [draft, setDraft] = useState(initial ?? "");
  const [error, setError] = useState("");
  const navigatedRef = useRef(false);
  if (initial === null) return null;

  const commit = (): string | null => {
    const tag = normalizeTagInput(draft);
    if (!tag) {
      setError(
        tr(lang, "标签名不合法（不能有空格）", "Invalid tag name (no spaces)"),
      );
      return null;
    }
    const transaction = tagEditTransaction(ctx.editor.state, range, tag);
    if (!transaction) {
      toast(tr(lang, "标签已变化，未修改", "Tag changed; not edited"), "error");
      close({ focus: "none" });
      return null;
    }
    ctx.editor.view.dispatch(transaction);
    return tag;
  };

  const items = tagPickerItems(ctx.host, draft).filter((tag) => tag !== draft.trim());
  return (
    <div className="flex flex-col" aria-label={tr(lang, "编辑标签", "Edit tag")}>
      <Command shouldFilter={false} label={tr(lang, "选择已有标签", "Pick an existing tag")}>
        <CommandInput
          autoFocus
          value={draft}
          placeholder={tr(lang, "标签名", "Tag name")}
          aria-label={tr(lang, "标签名", "Tag name")}
          onValueChange={(value) => {
            setDraft(value);
            setError("");
            navigatedRef.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              navigatedRef.current = true;
            } else if (event.key === "Enter" && !navigatedRef.current) {
              event.preventDefault();
              if (commit()) close({ focus: "after" });
            }
          }}
        />
        <CommandList className="max-h-48">
          <CommandEmpty>{tr(lang, "没有已有标签匹配", "No existing tag matches")}</CommandEmpty>
          <CommandGroup heading={tr(lang, "已有标签", "Existing tags")}>
            {items.map((tag) => (
              <CommandItem
                key={tag}
                value={tag}
                onSelect={() => {
                  setDraft(tag);
                  setError("");
                }}
              >
                <Hash className="size-3.5" />
                <span className="min-w-0 truncate">{tag}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
      {error && (
        <p role="alert" className="px-2 pb-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <EditorFooter>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mr-auto"
          onClick={() => {
            const tag = commit();
            if (!tag) return;
            close({ focus: "none" });
            ctx.host.ui.openTag(tag);
          }}
        >
          <Hash className="size-3.5" />
          {tr(lang, "跳转搜索", "Open search")}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => close({ focus: "element" })}>
          {tr(lang, "取消", "Cancel")}
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={() => {
            if (commit()) close({ focus: "after" });
          }}
        >
          {tr(lang, "确定", "Done")}
        </Button>
      </EditorFooter>
    </div>
  );
}
