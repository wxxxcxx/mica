import { Hash } from "lucide-react";
import { catalogueSlash, slashChain } from "../../helpers";
import type { ElementDefinition } from "../../types";

// Tag is a decoration over plain text, not a node.
export const tagElement: ElementDefinition = {
  type: "tag",
  label: { zh: "标签", en: "Tag" },
  icon: Hash,
  click: { policy: "edit-first" },
  actions: (ctx) => [
    {
      id: "tag.open",
      label: { zh: "打开标签搜索", en: "Open tag search" },
      icon: Hash,
      group: "primary",
      order: { toolbar: 10, mobile: 10, context: 10 },
      run: () => {
        if (!ctx.range) return;
        const text = ctx.editor.state.doc.textBetween(
          ctx.range.from,
          ctx.range.to,
        );
        const tag = text.replace(/^#/, "");
        if (tag) ctx.host.ui.openTag(tag);
      },
    },
  ],
  slash: [
    catalogueSlash({
      id: "tag", group: "insert",
      label: { zh: "标签", en: "Tag" },
      desc: { zh: "给笔记打标签", en: "Tag this note" },
      md: "#", kwZh: "标签", kwEn: "tag label",
      order: 17,
      insert: (ctx) => { slashChain(ctx).insertContent("#").run(); },
    }),
  ],
};
