// Page-level reading/editing mode (AFFiNE header toggle parity).
//
// The mode is per-note session state held by EditorView: it is NOT a
// stored preference. AFFiNE's toggle is a local `isReadOnlyMode` that
// resets when the document changes, and Mica follows that — opening a
// note always lands in editing (or source, for guarded notes), so a
// reading lock can never surprise the next note. Reading and source
// are mutually exclusive views of the same page: entering source
// clears reading, and the reading toggle is unavailable while source
// is showing (guarded notes included — their block rendering is the
// thing the guard exists to avoid).
import { isSafeHref } from "./linkSafety";

export type PageMode = "blocks" | "reading" | "source";

export function resolvePageMode(input: {
  reading: boolean;
  source: boolean;
}): PageMode {
  if (input.source) return "source";
  return input.reading ? "reading" : "blocks";
}

/** The header toggle only acts on the block editor. */
export function canToggleReading(mode: PageMode): boolean {
  return mode !== "source";
}

/**
 * Selection to restore when leaving reading mode: the caret/selection
 * captured on entry, clamped into the (possibly externally reloaded)
 * document. Returns null when there is nothing worth restoring.
 */
export function clampSelection(
  saved: { from: number; to: number } | null,
  docSize: number,
): { from: number; to: number } | null {
  if (!saved || docSize <= 0) return null;
  const from = Math.max(0, Math.min(saved.from, docSize));
  const to = Math.max(from, Math.min(saved.to, docSize));
  return { from, to };
}

export type ReadingLinkAction =
  | { kind: "external"; href: string }
  | { kind: "note"; target: string }
  | { kind: "none" };

/**
 * What a plain click on a Markdown link does in reading mode. In
 * editing mode link clicks place the caret (openOnClick is off);
 * reading mode is for following links: web/mail/phone targets open
 * externally, relative `.md` targets open that note through the same
 * resolver wikilinks use, fragments stay put (in-page anchors have
 * no rendered targets), and unsafe schemes never navigate.
 */
export function readingLinkAction(rawHref: string): ReadingLinkAction {
  const href = rawHref.trim();
  if (!href || href.startsWith("#")) return { kind: "none" };
  if (!isSafeHref(href)) return { kind: "none" };
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(href)?.[1].toLowerCase();
  if (scheme) return { kind: "external", href };
  if (href.startsWith("//")) return { kind: "external", href: `https:${href}` };
  const path = href.split(/[?#]/)[0];
  if (/\.md$/i.test(path)) {
    let target = path.replace(/^\.\//, "");
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep the raw target; the resolver is case-insensitive and
      // will simply miss if the encoding is broken.
    }
    return { kind: "note", target };
  }
  // Other relative targets (attachments, folders) are not notes and
  // have no in-app destination; leave them inert rather than
  // navigating the SPA away.
  return { kind: "none" };
}
