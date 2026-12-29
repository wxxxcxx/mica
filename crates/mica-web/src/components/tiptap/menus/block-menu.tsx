// Block menu body shared by right-click, mobile long-press and
// the floating block toolbar's More dropdown (official shadcn
// Dropdown/Context primitives; overlay only, never changes block
// layout).
//
// The menu content is generated from the element registry
// (../elements): generic actions + the matched elements' kind
// actions, grouped per surface. This component only builds the
// element context for the target block and renders — no
// element-type branches live here any more.
//
// AFFiNE grouping (interaction spec U6/6.8): the grip click only
// selects the block; operations live on the selection toolbar —
// Turn into first, everything else under More (Copy / Duplicate /
// Delete included). The context menu mirrors that shape: Turn
// into / Turn into page / Insert below on top, one submenu per
// block kind (Table / Code / Image / List / Callout), and a More
// submenu holding Copy / Cut / Paste / Copy as Markdown /
// Duplicate / Move / Move to… / Edit source / Delete.
import { type Editor } from "@tiptap/core";
import type { EditorHost } from "../host";
import type { BlockRef } from "../blockops";
import { actionsForSurface, blockContext } from "../element-framework/actions";
import type { BlockDialogActions } from "../element-framework/definition";
import { MenuActionItems } from "../element-framework/ui";

/** Dialog openers owned by the editor shell; carried inside the
 *  element context (see elements/definition). */
export type BlockMenuActions = BlockDialogActions;

/**
 * Shared menu body; `variant` picks shadcn Dropdown vs Context
 * primitives, `surface` picks the AFFiNE shape:
 * - "context" (right-click / long-press): Turn into + primary
 *   actions on top, kind submenu, then a More submenu.
 * - "more" (floating toolbar's More dropdown): the More contents
 *   flat — the toolbar already carries Turn into as its own
 *   button, so it is not repeated here.
 * - "overflow" (desktop selection toolbar's More): only what the
 *   icon toolbar does not already carry — Cut / Paste / Copy as
 *   Markdown / Turn into page / Move to… / kind submenu (multi:
 *   Cut alone). Nothing on the toolbar repeats here.
 */
export function BlockMenuItems({
  editor,
  block,
  host,
  actions,
  variant,
  surface = "context",
  atPos,
}: {
  editor: Editor;
  block: BlockRef;
  host: EditorHost;
  actions: BlockMenuActions;
  variant: "dropdown" | "context";
  surface?: "context" | "more" | "overflow";
  /** Doc pos the menu was opened at (right-click / long-press):
   *  table row/col and list item derive from here, not the stale
   *  caret. */
  atPos?: number;
}) {
  // A range selection containing this block yields multi-block
  // actions, otherwise single-block actions for the target block.
  const ctx = blockContext(editor, host, surface, {
    block,
    atPos,
    dialogs: actions,
  });
  return (
    <MenuActionItems
      actions={actionsForSurface(ctx)}
      ctx={ctx}
      variant={variant}
      surface={surface}
    />
  );
}
