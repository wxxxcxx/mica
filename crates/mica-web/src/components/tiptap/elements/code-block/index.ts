import { Code2, Copy } from "lucide-react";
import { copyText } from "../../menus/shared";
import { catalogueSlash, kindAction, slashChain } from "../../element-framework/helpers";
import type { ElementAction, ElementContext, ElementDefinition } from "../../element-framework/definition";

const CODE_LANGUAGES = [
  "text", "bash", "javascript", "typescript", "python", "rust", "go",
  "java", "json", "markdown", "mermaid", "sql", "yaml",
];

function codeActions(ctx: ElementContext): ElementAction[] {
  const { editor, block } = ctx;
  if (!block) return [];
  return [
    kindAction({
      id: "code.copy",
      label: { zh: "复制代码", en: "Copy code" },
      icon: Copy,
      run: () => void copyText(block.node.textContent),
    }),
    kindAction({
      id: "code.language",
      label: { zh: "语言", en: "Language" },
      icon: Code2,
      submenu: () =>
        CODE_LANGUAGES.map((langId) =>
          kindAction({
            id: `code.language.${langId}`,
            label: { zh: langId, en: langId },
            run: () =>
              editor.view.dispatch(
                editor.state.tr.setNodeMarkup(block.pos, undefined, {
                  ...block.node.attrs,
                  language: langId === "text" ? "" : langId,
                }),
              ),
          }),
        ),
    }),
  ];
}

export const codeBlockElement: ElementDefinition = {
  type: "codeBlock",
  label: { zh: "代码", en: "Code" },
  icon: Code2,
  actions: codeActions,
  click: "none",
  turnInto: [
    { id: "code", label: { zh: "代码块", en: "Code block" }, icon: Code2, order: 13 },
  ],
  slash: [
    catalogueSlash({
      id: "code", group: "insert",
      label: { zh: "代码块", en: "Code block" },
      desc: { zh: "代码与语言标识，不执行代码", en: "Code block with language; code never runs" },
      md: "```", kwZh: "代码 代码块", kwEn: "code snippet block",
      order: 14,
      insert: (ctx) => { slashChain(ctx).setCodeBlock().run(); },
    }),
  ],
};
