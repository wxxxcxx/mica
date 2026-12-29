import { Highlighter } from "lucide-react";
import { markToggleAction } from "../../helpers";
import type { ElementDefinition } from "../../types";

export const highlightElement: ElementDefinition = {
  type: "highlight",
  label: { zh: "高亮", en: "Highlight" },
  icon: Highlighter,
  click: { policy: "none" },
  actions: markToggleAction("highlight", { zh: "高亮", en: "Highlight" }, Highlighter, "toggleHighlight", 40),
};
