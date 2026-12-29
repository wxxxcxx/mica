import { Italic } from "lucide-react";
import { markToggleAction } from "../../helpers";
import type { ElementDefinition } from "../../types";

export const italicElement: ElementDefinition = {
  type: "italic",
  label: { zh: "斜体", en: "Italic" },
  icon: Italic,
  click: { policy: "none" },
  actions: markToggleAction("italic", { zh: "斜体", en: "Italic" }, Italic, "toggleItalic", 20),
};
