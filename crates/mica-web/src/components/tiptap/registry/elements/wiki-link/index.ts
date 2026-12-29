import { Braces } from "lucide-react";
import { catalogueSlash, slashChain } from "../../helpers";
import type { ElementDefinition } from "../../types";

export const wikiLinkElement: ElementDefinition = {
  type: "wikiLink",
  label: { zh: "双链", en: "Wiki link" },
  icon: Braces,
  click: { policy: "edit-first" },
  actions: (ctx) => [
    {
      id: "wikiLink.open",
      label: { zh: "打开笔记", en: "Open note" },
      icon: Braces,
      group: "primary",
      order: { toolbar: 10, mobile: 10, context: 10 },
      run: () => {
        const node = ctx.range
          ? ctx.editor.state.doc.nodeAt(ctx.range.from)
          : ctx.block?.node;
        const target = String(node?.attrs.target ?? "");
        if (target) ctx.host.ui.openWiki(target, false);
      },
    },
  ],
  slash: [
    catalogueSlash({
      id: "wikilink", group: "insert",
      label: { zh: "双链", en: "Wiki link" },
      desc: { zh: "链接到已有笔记", en: "Link to an existing note" },
      md: "[[]]", kwZh: "双链 链接 笔记", kwEn: "wikilink link note",
      order: 15,
      insert: (ctx) => { slashChain(ctx).insertContent("[[").run(); },
    }),
  ],
};
