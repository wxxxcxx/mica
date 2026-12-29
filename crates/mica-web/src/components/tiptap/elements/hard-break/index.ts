import { Type } from "lucide-react";
import type { ElementDefinition } from "../../element-framework/definition";

export const hardBreakElement: ElementDefinition = {
  type: "hardBreak",
  label: { zh: "换行", en: "Line break" },
  icon: Type,
  click: "none",
};
