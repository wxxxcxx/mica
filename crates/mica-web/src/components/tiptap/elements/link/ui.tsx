// External-link editor popover: URL + display text, with
// remove/copy/open in the footer.
import { useState } from "react";
import { Copy, ExternalLink, Unlink } from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { normalizeLinkHref } from "@/lib/linkSafety";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import type { ElementEditorClose, ElementEditorContext } from "../../element-framework/definition";
import { EditorFieldLabel, EditorFooter } from "../../element-framework/ui";
import { openClassifiedLink } from "../../linkhover";
import { copyText } from "../../menus/shared";
import { linkEditAt, linkEditTransaction, linkRemoveTransaction } from "./model";

type EditorProps = {
  ctx: ElementEditorContext;
  close: ElementEditorClose;
};

export function LinkEditor({ ctx, close }: EditorProps) {
  const { lang } = useTranslation();
  const toast = useToast();
  const range = ctx.range;
  const [initial] = useState(() => linkEditAt(ctx.editor.state, range));
  const [href, setHref] = useState(initial?.href ?? "");
  const [text, setText] = useState(initial?.text ?? "");
  const [error, setError] = useState("");
  if (!initial) return null;

  const commit = (): string | null => {
    const normalized = normalizeLinkHref(href);
    if (!normalized) {
      setError(tr(lang, "不支持的链接协议", "Unsupported link scheme"));
      return null;
    }
    if (!text) {
      setError(tr(lang, "显示文本不能为空", "Display text must not be empty"));
      return null;
    }
    const transaction = linkEditTransaction(ctx.editor.state, range, {
      href: normalized,
      text,
    });
    if (!transaction) {
      toast(tr(lang, "链接已变化，未修改", "Link changed; not edited"), "error");
      close({ focus: "none" });
      return null;
    }
    ctx.editor.view.dispatch(transaction);
    return normalized;
  };
  const commitOnEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (commit()) close({ focus: "after" });
  };

  return (
    <div className="flex flex-col" aria-label={tr(lang, "编辑链接", "Edit link")}>
      <EditorFieldLabel>{tr(lang, "链接 URL", "Link URL")}</EditorFieldLabel>
      <div className="px-2">
        <Input
          autoFocus
          value={href}
          placeholder="https://…"
          aria-label={tr(lang, "链接 URL", "Link URL")}
          onChange={(event) => {
            setHref(event.target.value);
            setError("");
          }}
          onKeyDown={commitOnEnter}
        />
      </div>
      <EditorFieldLabel>{tr(lang, "显示文本", "Display text")}</EditorFieldLabel>
      <div className="px-2 pb-2">
        <Input
          value={text}
          aria-label={tr(lang, "显示文本", "Display text")}
          onChange={(event) => {
            setText(event.target.value);
            setError("");
          }}
          onKeyDown={commitOnEnter}
        />
      </div>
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
          onClick={() => {
            const transaction = linkRemoveTransaction(ctx.editor.state, range);
            if (transaction) ctx.editor.view.dispatch(transaction);
            close({ focus: "after" });
          }}
        >
          <Unlink className="size-3.5" />
          {tr(lang, "移除链接", "Remove link")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mr-auto"
          onClick={() => void copyText(href)}
        >
          <Copy className="size-3.5" />
          {tr(lang, "复制", "Copy")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => {
            const normalized = commit();
            if (!normalized) return;
            close({ focus: "none" });
            openClassifiedLink(normalized, ctx.host, () =>
              toast(tr(lang, "不支持的链接协议，未打开", "Unsupported link scheme; not opened"), "error"),
            );
          }}
        >
          <ExternalLink className="size-3.5" />
          {tr(lang, "打开", "Open")}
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
