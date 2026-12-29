import { Italic } from "lucide-react";
import { markToggleAction } from "../helpers";
import type { ElementDefinition } from "../definition";

export const italicElement: ElementDefinition = {
  type: "italic",
  label: { zh: "斜体", en: "Italic" },
  icon: Italic,
  click: "none",
  actions: markToggleAction("italic", { zh: "斜体", en: "Italic" }, Italic, "toggleItalic", 20),
};
