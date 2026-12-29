import { Type } from "lucide-react";
import type { ElementDefinition } from "../definition";

export const hardBreakElement: ElementDefinition = {
  type: "hardBreak",
  label: { zh: "换行", en: "Line break" },
  icon: Type,
  click: "none",
};
