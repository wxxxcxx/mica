import { TextQuote } from "lucide-react";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

export const blockquoteElement: ElementDefinition = {
  type: "blockquote",
  label: { zh: "引用", en: "Quote" },
  icon: TextQuote,
  click: "none",
  turnInto: [
    { id: "quote", label: { zh: "引用", en: "Quote" }, icon: TextQuote, order: 11 },
  ],
  slash: [
    catalogueSlash({
      id: "quote", group: "basic",
      label: { zh: "引用", en: "Quote" },
      desc: { zh: "左侧竖线引用块", en: "Block quote with a left bar" },
      md: ">", kwZh: "引用 引言", kwEn: "quote blockquote",
      order: 8,
      insert: (ctx) => { slashChain(ctx).setBlockquote().run(); },
    }),
  ],
};
