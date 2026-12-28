// External-link hover/click policy (AFFiNE gap B3).
//
// Mica is editing-first: a plain click on a link only places the
// caret (never opens, so editing link text cannot navigate away by
// accident). Opening is explicit: Mod-click (Cmd/Ctrl), middle
// click, or the Open button on the hover toolbar. AFFiNE opens on
// plain click in its page editor; the trade-off here is one extra
// modifier for a click that can never lose the editing position.
import type { Node as PMNode } from "@tiptap/pm/model";
import { isSafeHref } from "@/lib/linkSafety";

export type LinkRange = { from: number; to: number; href: string };

/**
 * The contiguous range of the link mark at `pos` (same href), or
 * null when `pos` is not inside a link. `pos` may sit on either
 * boundary of the link text.
 */
export function linkRangeAt(doc: PMNode, pos: number): LinkRange | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  if (!$pos.parent.isTextblock) return null;
  const parentStart = $pos.start();
  const parent = $pos.parent;
  // Find the child under/before the caret that carries a link mark.
  let offset = 0;
  let hit: { index: number; href: string } | null = null;
  parent.forEach((child, childOffset, index) => {
    const start = parentStart + childOffset;
    const end = start + child.nodeSize;
    const mark = child.marks.find((entry) => entry.type.name === "link");
    if (mark && clamped >= start && clamped <= end) {
      // A caret exactly on the seam between two links belongs to
      // the one it is entering only when it is not also the end of
      // the previous; prefer the later child at a shared boundary
      // unless the caret is at the very end of the textblock.
      if (!hit || clamped < end || clamped === parentStart + parent.content.size) {
        hit = { index, href: String(mark.attrs.href ?? "") };
      }
    }
    offset = end;
    void offset;
  });
  if (!hit) return null;
  const { index, href } = hit as { index: number; href: string };
  let fromIndex = index;
  let toIndex = index;
  const sameLink = (child: PMNode) =>
    child.marks.some(
      (entry) => entry.type.name === "link" && String(entry.attrs.href ?? "") === href,
    );
  while (fromIndex > 0 && sameLink(parent.child(fromIndex - 1))) fromIndex -= 1;
  while (
    toIndex < parent.childCount - 1 &&
    sameLink(parent.child(toIndex + 1))
  ) {
    toIndex += 1;
  }
  let from = parentStart;
  for (let i = 0; i < fromIndex; i += 1) from += parent.child(i).nodeSize;
  let to = from;
  for (let i = fromIndex; i <= toIndex; i += 1) to += parent.child(i).nodeSize;
  return { from, to, href };
}

/** Whether this click should open the link instead of placing the caret. */
export function linkClickOpens(event: {
  metaKey?: boolean;
  ctrlKey?: boolean;
  button?: number;
}): boolean {
  return Boolean(event.metaKey || event.ctrlKey) || event.button === 1;
}

/** Open a link target in a new tab; refuses unsafe schemes. */
export function openLinkHref(href: string): boolean {
  if (!isSafeHref(href)) return false;
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}
