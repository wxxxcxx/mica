import { Code2 } from "lucide-react";
import { markToggleAction } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

// The mark's ProseMirror name is "code"; the element type keeps
// the mark/block distinction readable in the registry.
export const codeMarkElement: ElementDefinition = {
  type: "codeMark",
  label: { zh: "行内代码", en: "Inline code" },
  icon: Code2,
  click: "none",
  actions: markToggleAction("code", { zh: "行内代码", en: "Inline code" }, Code2, "toggleCode", 50),
};
