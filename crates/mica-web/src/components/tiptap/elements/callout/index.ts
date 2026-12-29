// Callout element. No official Tiptap extension models GitHub
// `[!NOTE]` callouts, so the node itself is own but minimal —
// schema attrs, tokenizer, serializer, and NodeView in
// ../../extensions/callout.tsx (assembled in ../../build.ts).
// This definition only declares the menu behaviour: type/emoji
// actions, the turn-into entry, and the slash entry metadata
// (pinned to lib/slash.ts by test; the slash list is not generated
// from definitions).
import { Megaphone, SmilePlus } from "lucide-react";
import { CALLOUT_STYLES, CALLOUT_TYPES } from "@/lib/blockTools";
import { revalidateBlock, turnInto, type BlockRef } from "../../blockops";
import type {
  ElementAction,
  ElementActionContext,
  ElementDefinition,
} from "../definition";

export const CALLOUT_ACTION_IDS = ["callout.set-type", "callout.clear-emoji"] as const;

function calloutActions(ctx: ElementActionContext): ElementAction[] {
  const { editor, block } = ctx;
  const kind = String(block.node.attrs.kind ?? "NOTE").toLowerCase();
  const emoji = String(block.node.attrs.emoji ?? "");
  const setAttrs = (attrs: Record<string, unknown>) => {
    // Revalidate: the menu may have outlived an edit that shifted
    // or replaced the block; never rewrite a different block.
    const fresh: BlockRef | null = revalidateBlock(editor, block);
    if (!fresh || fresh.node.type.name !== "callout") return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(fresh.pos, undefined, {
        ...fresh.node.attrs,
        ...attrs,
      }),
    );
    editor.view.focus();
  };
  const actions: ElementAction[] = [
    {
      id: "callout.set-type",
      label: { zh: "Callout 类型", en: "Callout type" },
      icon: Megaphone,
      run: () => undefined,
      submenu: CALLOUT_TYPES.map((type) => ({
        id: `callout.set-type-${type}`,
        label: { zh: CALLOUT_STYLES[type].zh, en: CALLOUT_STYLES[type].en },
        icon: Megaphone,
        disabled: type === kind,
        run: () => setAttrs({ kind: type }),
      })),
    },
  ];
  if (emoji) {
    actions.push({
      id: "callout.clear-emoji",
      label: { zh: "移除自定义图标", en: "Remove custom icon" },
      icon: SmilePlus,
      run: () => setAttrs({ emoji: "" }),
    });
  }
  return actions;
}

export const calloutElement: ElementDefinition = {
  type: "callout",
  label: { zh: "Callout", en: "Callout" },
  icon: Megaphone,
  actions: calloutActions,
  // Text block: click edits the body/title directly, no staging.
  click: "none",
  slash: {
    id: "callout",
    group: "extended",
    label: { zh: "Callout", en: "Callout" },
    description: { zh: "提示框 · 醒目的提醒块", en: "Highlighted callout block" },
    keywords: { zh: "提示框 提醒 警告", en: "callout note warning tip" },
  },
  turnInto: {
    id: "callout",
    label: { zh: "Callout", en: "Callout" },
    icon: Megaphone,
    insert: (ctx) => turnInto(ctx.editor, ctx.block, "callout"),
  },
};
