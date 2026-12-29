// Callout: the reference custom element. Tiptap ships no callout
// node, so the schema/Markdown tokenizer is hand-written
// (extensions/callout.tsx) — everything else about it lives here
// like every other element: kind actions (type / emoji), click
// policy and the editor popover the NodeView renders. Type and
// emoji changes are setNodeMarkup transactions on the block's
// attrs (document data), never DOM state.
import { Megaphone, Trash2 } from "lucide-react";
import { CALLOUT_STYLES, CALLOUT_TYPES } from "@/lib/blockTools";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { currentBlock, revalidateBlock, turnInto } from "../../blockops";
import { EmojiPicker } from "../../../EmojiPicker";
import { DropdownMenuItem } from "../../../ui/dropdown-menu";
import { catalogueSlash, slashChain } from "../helpers";
import type {
  ElementAction,
  ElementContext,
  ElementDefinition,
} from "../definition";

function calloutKind(ctx: ElementContext): string {
  return String(ctx.block?.node.attrs.kind ?? "NOTE").toLowerCase();
}

function calloutEmoji(ctx: ElementContext): string {
  return String(ctx.block?.node.attrs.emoji ?? "");
}

/** Write callout attrs as one transaction on the block node. */
export function setCalloutAttrs(
  ctx: ElementContext,
  attrs: Record<string, unknown>,
): void {
  const { editor, block } = ctx;
  if (!block) return;
  // Revalidate: the menu may have outlived an edit that shifted
  // or replaced the block; never rewrite a different block.
  const fresh = revalidateBlock(editor, block);
  if (!fresh || fresh.node.type.name !== "callout") return;
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(fresh.pos, undefined, {
      ...fresh.node.attrs,
      ...attrs,
    }),
  );
}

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

/**
 * The callout editor popover: type list + emoji picker. Rendered
 * by the NodeView's icon dropdown (official shadcn DropdownMenu);
 * every pick dispatches a transaction.
 */
function CalloutEditor({
  ctx,
  close,
}: {
  ctx: ElementContext;
  close: () => void;
}) {
  const { lang } = useTranslation();
  const kind = calloutKind(ctx);
  const emoji = calloutEmoji(ctx);
  return (
    <>
      {CALLOUT_TYPES.map((type) => (
        <DropdownMenuItem
          key={type}
          disabled={type === kind}
          onSelect={() => setCalloutAttrs(ctx, { kind: type })}
        >
          <span aria-hidden="true">{CALLOUT_STYLES[type].icon}</span>
          <span>{tr(lang, CALLOUT_STYLES[type].zh, CALLOUT_STYLES[type].en)}</span>
          <span className="callout-type-id">{type}</span>
        </DropdownMenuItem>
      ))}
      <div
        className="mica-callout-emoji"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <EmojiPicker
          value={emoji}
          onPick={(picked) => {
            setCalloutAttrs(ctx, { emoji: picked });
            close();
          }}
          onRemove={() => {
            setCalloutAttrs(ctx, { emoji: "" });
            close();
          }}
        />
      </div>
    </>
  );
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
