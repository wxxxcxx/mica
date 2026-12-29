import { Sigma } from "lucide-react";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

export const blockMathElement: ElementDefinition = {
  type: "blockMath",
  label: { zh: "公式", en: "Equation" },
  icon: Sigma,
  click: "two-stage",
  turnInto: [
    { id: "math", label: { zh: "公式", en: "Equation" }, icon: Sigma, order: 14 },
  ],
  slash: [
    catalogueSlash({
      id: "math", group: "extended",
      label: { zh: "数学公式", en: "Math" },
      desc: { zh: "LaTeX 公式块", en: "LaTeX math block" },
      md: "$$", kwZh: "公式 数学", kwEn: "math formula latex katex",
      order: 19,
      insert: (ctx) => {
        slashChain(ctx)
          .insertContent({ type: "blockMath", attrs: { latex: "E = mc^2" } })
          .run();
      },
    }),
  ],
};
