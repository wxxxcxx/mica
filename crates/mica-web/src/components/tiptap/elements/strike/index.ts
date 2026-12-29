import { Strikethrough } from "lucide-react";
import { markToggleAction } from "../helpers";
import type { ElementDefinition } from "../definition";

export const strikeElement: ElementDefinition = {
  type: "strike",
  label: { zh: "删除线", en: "Strikethrough" },
  icon: Strikethrough,
  click: "none",
  actions: markToggleAction("strike", { zh: "删除线", en: "Strikethrough" }, Strikethrough, "toggleStrike", 30),
};
