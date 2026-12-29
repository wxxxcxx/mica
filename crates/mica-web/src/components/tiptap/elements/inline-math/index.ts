import { Sigma } from "lucide-react";
import type { ElementDefinition } from "../../element-framework/definition";

export const inlineMathElement: ElementDefinition = {
  type: "inlineMath",
  label: { zh: "行内公式", en: "Inline math" },
  icon: Sigma,
  click: "two-stage",
};
