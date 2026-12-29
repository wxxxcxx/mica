// Callout pure logic: attrs helpers and the single transaction writer.
import type { ElementContext } from "../../element-framework/definition";
import { revalidateBlock } from "../../blockops";

export function calloutKind(ctx: ElementContext): string {
  return String(ctx.block?.node.attrs.kind ?? "NOTE").toLowerCase();
}

export function calloutEmoji(ctx: ElementContext): string {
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
