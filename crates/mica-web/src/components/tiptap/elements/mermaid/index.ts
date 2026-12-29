import { Workflow } from "lucide-react";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

// Variant of codeBlock: same official node, the language narrows
// it. It shares the Code kind submenu via the code-block element;
// this definition only adds the slash entry and click policy.
export const mermaidElement: ElementDefinition = {
  type: "mermaid",
  label: { zh: "Mermaid", en: "Mermaid" },
  icon: Workflow,
  match: (ctx) =>
    ctx.block?.node.type.name === "codeBlock" &&
    ctx.block.node.attrs.language === "mermaid",
  click: "two-stage",
  slash: [
    catalogueSlash({
      id: "mermaid", group: "extended",
      label: { zh: "Mermaid", en: "Mermaid" },
      desc: { zh: "用文字画流程图", en: "Diagrams from text" },
      md: "```mermaid", kwZh: "流程图 图表 图", kwEn: "mermaid flowchart diagram graph",
      order: 18,
      insert: (ctx) => {
        slashChain(ctx)
          .setCodeBlock({ language: "mermaid" })
          .insertContent("graph LR\n  A --> B")
          .run();
      },
    }),
  ],
};
