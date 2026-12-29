import { Type } from "lucide-react";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

export const paragraphElement: ElementDefinition = {
  type: "paragraph",
  label: { zh: "段落", en: "Paragraph" },
  icon: Type,
  click: "none",
  turnInto: [
    { id: "p", label: { zh: "段落", en: "Paragraph" }, icon: Type, order: 1 },
  ],
  slash: [
    catalogueSlash({
      id: "p", group: "basic",
      label: { zh: "段落", en: "Paragraph" },
      desc: { zh: "普通正文", en: "Plain text" },
      md: "¶", kwZh: "段落 正文 文本", kwEn: "paragraph text body plain",
      order: 7,
      insert: (ctx) => { slashChain(ctx).setParagraph().run(); },
    }),
  ],
};
