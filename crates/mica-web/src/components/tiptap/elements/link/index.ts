// External-link element: the official Tiptap Link mark owns
// parsing/data (MicaLink in extensions/linkImage only fixes
// Markdown rendering; assembled by build.ts, openOnClick off).
// Plain click edits in the popover, Mod/middle click and
// reading click open.
import { Copy, ExternalLink, Unlink } from "lucide-react";
import { trCurrent } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { linkRangeAt, openClassifiedLink } from "../../linkhover";
import { copyText } from "../../menus/shared";
import { editAction, type ElementDefinition } from "../definition";
import { LinkEditor } from "./editor";
import { linkEditAt, linkRemoveTransaction } from "./model";

export const linkElement: ElementDefinition = {
  type: "link",
  label: { zh: "链接", en: "Link" },
  click: "edit-first",
  editor: LinkEditor,
  at: (state, pos) => {
    const found = linkRangeAt(state.doc, pos + 1) ?? linkRangeAt(state.doc, pos);
    return found && found.from === pos ? { from: found.from, to: found.to } : null;
  },
  actions: (ctx) => {
    if (!linkEditAt(ctx.editor.state, ctx.range)) return [];
    return [
      {
        id: "open",
        label: { zh: "打开链接", en: "Open link" },
        icon: ExternalLink,
        run: (actionCtx) => {
          const edit = linkEditAt(actionCtx.editor.state, actionCtx.range);
          if (!edit) return;
          openClassifiedLink(edit.href, actionCtx.host, () =>
            showToast(
              trCurrent("不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
              "error",
            ),
          );
        },
      },
      editAction("link", (actionCtx) =>
        Boolean(linkEditAt(actionCtx.editor.state, actionCtx.range)),
      ),
      {
        id: "copy",
        label: { zh: "复制", en: "Copy" },
        icon: Copy,
        run: (actionCtx) => {
          const edit = linkEditAt(actionCtx.editor.state, actionCtx.range);
          if (edit) void copyText(edit.href);
        },
      },
      {
        id: "remove",
        label: { zh: "移除", en: "Remove" },
        icon: Unlink,
        visible: (actionCtx) => !actionCtx.host.session.readOnly,
        run: (actionCtx) => {
          const transaction = linkRemoveTransaction(
            actionCtx.editor.state,
            actionCtx.range,
          );
          if (transaction) actionCtx.editor.view.dispatch(transaction);
          actionCtx.editor.view.focus();
        },
      },
    ];
  },
};
