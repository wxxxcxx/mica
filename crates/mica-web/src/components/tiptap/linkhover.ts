// External-link hover helpers. Click behaviour itself is the
// shared edit-first policy (elements/click): a desktop plain
// click opens the link editor popover (never navigates away by
// accident), Mod/middle click opens, reading plain click opens,
// touch is two-stage. This file keeps the link-specific data
// helpers: range lookup, href classification, hover guards.
import type { Node as PMNode } from "@tiptap/pm/model";
import { isSafeHref } from "@/lib/linkSafety";
import { readingLinkAction } from "@/lib/readingMode";
import type { EditorHost } from "./host";
import {
  decideElementClick,
  type ElementClickContext,
  type ElementClickEvent,
} from "./element-framework/click";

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

/**
 * Whether this click opens the link (vs editing it / placing the
 * caret). Thin wrapper over the shared edit-first executor so
 * existing callers keep one obvious predicate.
 */
export function linkClickOpens(
  event: ElementClickEvent,
  context: Partial<ElementClickContext> = {},
): boolean {
  return (
    decideElementClick("edit-first", event, {
      readOnly: false,
      touch: false,
      wasSelected: false,
      ...context,
    }) === "activate"
  );
}

/** Open a link target in a new tab; refuses unsafe schemes. */
export function openLinkHref(href: string): boolean {
  if (!isSafeHref(href)) return false;
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

export type LinkOpenAction =
  | { kind: "external"; href: string }
  | { kind: "note"; href: string }
  | { kind: "asset"; href: string }
  | { kind: "inert" }
  | { kind: "unsafe" };

/**
 * What an explicit open (Mod/middle click, hover Open) does with an
 * href, sharing reading mode's classification: web/mail/phone open
 * externally, a relative `.md` opens as a note tab (the raw href
 * resolves against the `/note/<path>` route, so `../other.md` lands
 * on the sibling note), other relative targets are vault assets and
 * must go through the asset resolver instead of resolving against
 * the note route (which produced a broken `/note/attachments/...`
 * SPA tab), and fragments/empty hrefs stay put rather than opening
 * a duplicate tab of the current note. Unsafe schemes (which the
 * link mark renders with an empty href) are refused with a toast.
 */
export function linkOpenAction(rawHref: string): LinkOpenAction {
  const href = rawHref.trim();
  if (!href || href.startsWith("#")) return { kind: "inert" };
  if (!isSafeHref(href)) return { kind: "unsafe" };
  const reading = readingLinkAction(href);
  if (reading.kind === "external") return { kind: "external", href: reading.href };
  if (reading.kind === "note") return { kind: "note", href };
  return { kind: "asset", href };
}

/**
 * Explicit open (Mod/middle click, hover/popover Open) by href
 * class: external and note targets open in a new tab, relative
 * assets go through the vault asset resolver, fragments stay put,
 * unsafe schemes report through onUnsafe. See linkOpenAction.
 */
export function openClassifiedLink(
  href: string,
  host: EditorHost,
  onUnsafe: () => void,
): void {
  const action = linkOpenAction(href);
  if (action.kind === "unsafe") {
    onUnsafe();
    return;
  }
  if (action.kind === "inert") return;
  const url =
    action.kind === "asset" ? host.vault.resolveAssetUrl(action.href) : action.href;
  window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * Whether the hover toolbar may show: AFFiNE's hovering flag only
 * wins when no text selection is active (the selection toolbar owns
 * that state; showing both stacks two toolbars over the link), and
 * touch has no hover — a synthetic mouseover after a tap must not
 * pop a desktop toolbar over the mobile Aa bar.
 */
export function hoverToolbarAllowed(input: {
  selectionEmpty: boolean;
  finePointer: boolean;
}): boolean {
  return input.selectionEmpty && input.finePointer;
}

/** Existing link mark attrs with a new href: editing the URL must
 *  not drop the title (or target/rel) the file carried. */
export function mergedLinkAttrs(
  existing: Record<string, unknown> | null | undefined,
  href: string,
): Record<string, unknown> {
  return { ...(existing ?? {}), href };
}

export type ReadingOpenStamp = { href: string; x: number; y: number; at: number };

/**
 * Reading-mode open de-duplication. ProseMirror dispatches
 * handleClick twice for one touch tap in a non-editable editor
 * (once from the synthetic mousedown after touchend, once from the
 * click handler), and a desktop double-click's first click already
 * opened the link, so a second dispatch at the same spot within
 * the window is the same gesture, not a new one.
 */
export function isDuplicateReadingOpen(
  last: ReadingOpenStamp | null,
  next: ReadingOpenStamp,
): boolean {
  if (!last || last.href !== next.href) return false;
  if (next.at - last.at > 700) return false;
  return Math.abs(next.x - last.x) <= 10 && Math.abs(next.y - last.y) <= 10;
}
