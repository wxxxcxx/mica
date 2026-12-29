import { Highlighter } from "lucide-react";
import { markToggleAction } from "../helpers";
import type { ElementDefinition } from "../definition";

export const highlightElement: ElementDefinition = {
  type: "highlight",
  label: { zh: "高亮", en: "Highlight" },
  icon: Highlighter,
  click: "none",
  actions: markToggleAction("highlight", { zh: "高亮", en: "Highlight" }, Highlighter, "toggleHighlight", 40),
};
