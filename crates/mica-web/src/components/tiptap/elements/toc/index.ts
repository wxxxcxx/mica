import { ListTree } from "lucide-react";
import { extraSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

export const tocElement: ElementDefinition = {
  type: "tocBlock",
  label: { zh: "目录", en: "Table of contents" },
  icon: ListTree,
  click: "two-stage",
  slash: [
    extraSlash({
      id: "toc", group: "extended",
      label: { zh: "目录 (TOC)", en: "Table of contents" },
      order: 1,
      matchWords: ["toc", "目录", "table of contents"],
      insert: (ctx) => { slashChain(ctx).insertContent({ type: "tocBlock" }).run(); },
    }),
  ],
};
