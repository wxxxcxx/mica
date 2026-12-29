import { Type } from "lucide-react";
import type { ElementDefinition } from "../../types";

export const hardBreakElement: ElementDefinition = {
  type: "hardBreak",
  label: { zh: "换行", en: "Line break" },
  icon: Type,
  click: { policy: "none" },
};
