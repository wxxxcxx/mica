import { Sigma } from "lucide-react";
import type { ElementDefinition } from "../../types";

export const inlineMathElement: ElementDefinition = {
  type: "inlineMath",
  label: { zh: "行内公式", en: "Inline math" },
  icon: Sigma,
  click: { policy: "two-stage" },
};
