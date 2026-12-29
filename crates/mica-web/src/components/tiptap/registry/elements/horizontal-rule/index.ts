import { Minus } from "lucide-react";
import { catalogueSlash, slashChain } from "../../helpers";
import type { ElementDefinition } from "../../types";

export const horizontalRuleElement: ElementDefinition = {
  type: "horizontalRule",
  label: { zh: "分割线", en: "Divider" },
  icon: Minus,
  click: { policy: "none" },
  turnInto: [
    { id: "divider", label: { zh: "分割线", en: "Divider" }, icon: Minus, order: 15 },
  ],
  slash: [
    catalogueSlash({
      id: "divider", group: "basic",
      label: { zh: "分割线", en: "Divider" },
      desc: { zh: "水平分割", en: "Horizontal rule" },
      md: "---", kwZh: "分割线 分隔线 横线", kwEn: "divider hr separator rule",
      order: 9,
      insert: (ctx) => { slashChain(ctx).setHorizontalRule().run(); },
    }),
  ],
};
