// Callout: the first element fully migrated into the registry
// descriptor shape (docs/design/extension-points.md), and the
// worked example of a self-written parsing extension. No official
// Tiptap extension models GitHub-style `[!NOTE]` callouts — the
// stock blockquote would parse the header as plain text and lose
// kind/title on round-trip — so the data layer is own but minimal:
// schema attrs (kind/title/emoji/inlineBody), a block tokenizer,
// and the serializer in ../extensions/callout.tsx. Display is the
// own NodeView there; behaviour (type/emoji actions, turn-into,
// slash entry) is declared here and rendered/executed generically.
import { Megaphone, SmilePlus, type LucideIcon } from "lucide-react";
import { CALLOUT_STYLES, CALLOUT_TYPES } from "@/lib/blockTools";
import { makeCallout } from "../extensions/callout";
import type { EditorHostRef } from "../host";
import { revalidateBlock, turnInto, type BlockRef } from "../blockops";
import type { ElementAction, ElementActionContext } from "./children";

export const CALLOUT_ACTION_IDS = ["callout.set-type", "callout.clear-emoji"] as const;

export type CalloutDescriptor = {
  id: "callout";
  kind: "block";
  nodeNames: string[];
  label: { zh: string; en: string };
  icon: LucideIcon;
  /** Text block: click edits the body/title directly, no staging. */
  click: "none";
  /** Data layer: own node (no official equivalent), see header. */
  tiptap: (hostRef: EditorHostRef) => ReturnType<typeof makeCallout>;
  actions: (ctx: ElementActionContext) => ElementAction[];
  turnInto: {
    id: "callout";
    label: { zh: string; en: string };
    icon: LucideIcon;
    insert: (ctx: ElementActionContext) => boolean;
  };
  /** Slash-menu metadata; step 2 generates the slash list from
   *  descriptors, until then a test pins this to lib/slash.ts. */
  slash: {
    id: "callout";
    group: "extended";
    label: { zh: string; en: string };
    description: { zh: string; en: string };
    keywords: { zh: string; en: string };
  };
};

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
      group: "kind",
      run: () => undefined,
      submenu: CALLOUT_TYPES.map((type) => ({
        id: `callout.set-type-${type}`,
        label: { zh: CALLOUT_STYLES[type].zh, en: CALLOUT_STYLES[type].en },
        icon: Megaphone,
        group: "kind" as const,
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
      group: "kind",
      run: () => setAttrs({ emoji: "" }),
    });
  }
  return actions;
}

export const calloutExtension: CalloutDescriptor = {
  id: "callout",
  kind: "block",
  nodeNames: ["callout"],
  label: { zh: "Callout", en: "Callout" },
  icon: Megaphone,
  click: "none",
  tiptap: (hostRef) => makeCallout(hostRef),
  actions: calloutActions,
  turnInto: {
    id: "callout",
    label: { zh: "Callout", en: "Callout" },
    icon: Megaphone,
    insert: (ctx) => turnInto(ctx.editor, ctx.block, "callout"),
  },
  slash: {
    id: "callout",
    group: "extended",
    label: { zh: "Callout", en: "Callout" },
    description: { zh: "提示框 · 醒目的提醒块", en: "Highlighted callout block" },
    keywords: { zh: "提示框 提醒 警告", en: "callout note warning tip" },
  },
};
