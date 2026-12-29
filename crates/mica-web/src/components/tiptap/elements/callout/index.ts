// Callout: the reference custom element. Tiptap ships no callout
// node, so the schema/Markdown tokenizer is hand-written
// (./schema.ts) — everything else about it lives here
// like every other element: kind actions (type / emoji), click
// policy and the editor popover the NodeView renders. Type and
// emoji changes are setNodeMarkup transactions on the block's
// attrs (document data), never DOM state.
import { Megaphone, Trash2 } from "lucide-react";
import { calloutEmoji, calloutKind, setCalloutAttrs } from "./model";
import { CalloutEditor } from "./ui";
import { CALLOUT_STYLES, CALLOUT_TYPES } from "@/lib/blockTools";
import { currentBlock, turnInto } from "../../blockops";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type {
  ElementAction,
  ElementContext,
  ElementDefinition,
} from "../../element-framework/definition";

export const CALLOUT_ACTION_IDS = ["callout.set-type", "callout.clear-emoji"] as const;

/** Kind actions for the block menu's Callout submenu. */
function calloutActions(ctx: ElementContext): ElementAction[] {
  const kind = calloutKind(ctx);
  const actions: ElementAction[] = [
    {
      id: "callout.set-type",
      label: { zh: "Callout 类型", en: "Callout type" },
      icon: Megaphone,
      group: "kind",
      order: {},
      submenu: () =>
        CALLOUT_TYPES.map((type) => ({
          id: `callout.set-type-${type}`,
          label: {
            zh: CALLOUT_STYLES[type].zh,
            en: CALLOUT_STYLES[type].en,
          },
          group: "kind" as const,
          order: {},
          disabled: () => type === kind,
          run: () => setCalloutAttrs(ctx, { kind: type }),
        })),
    },
  ];
  if (calloutEmoji(ctx)) {
    actions.push({
      id: "callout.clear-emoji",
      label: { zh: "清除自定义图标", en: "Clear custom icon" },
      icon: Trash2,
      group: "kind",
      order: {},
      run: () => setCalloutAttrs(ctx, { emoji: "" }),
    });
  }
  return actions;
}

export const calloutElement: ElementDefinition = {
  type: "callout",
  label: { zh: "Callout", en: "Callout" },
  icon: Megaphone,
  actions: calloutActions,
  // Body/title edit in place; the icon opens the editor popover
  // (type + emoji).
  click: "edit-first",
  editor: CalloutEditor,
  turnInto: [
    { id: "callout", label: { zh: "Callout", en: "Callout" }, icon: Megaphone, order: 12 },
  ],
  slash: [
    catalogueSlash({
      id: "callout", group: "extended",
      label: { zh: "Callout", en: "Callout" },
      desc: { zh: "提示框 · 醒目的提醒块", en: "Highlighted callout block" },
      md: "> [!note]", kwZh: "提示框 提醒 警告", kwEn: "callout note warning tip",
      order: 20,
      insert: (ctx) => {
        slashChain(ctx).run();
        const block = currentBlock(ctx.editor);
        if (block) turnInto(ctx.editor, block, "callout");
      },
    }),
  ],
};
