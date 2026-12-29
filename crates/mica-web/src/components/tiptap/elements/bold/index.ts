import { Bold } from "lucide-react";
import { markToggleAction } from "../helpers";
import type { ElementDefinition } from "../definition";

export const boldElement: ElementDefinition = {
  type: "bold",
  label: { zh: "加粗", en: "Bold" },
  icon: Bold,
  click: "none",
  actions: markToggleAction("bold", { zh: "加粗", en: "Bold" }, Bold, "toggleBold", 10),
};
