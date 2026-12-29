// Wikilink edit model: pure data in, one ProseMirror transaction
// out (node attrs only), so Markdown serialisation stays the
// schema's job and undo is one step.
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorHost } from "../../host";
import type { ElementRange } from "../../element-framework/definition";
import { joinWiki, splitWikiInner } from "../shared/model";

export type WikiLinkAttrs = {
  target: string;
  alias: string | null;
};

/** Current wikilink attrs at `range`, or null if it no longer is one. */
export function wikiLinkAttrsAt(
  state: EditorState,
  range: ElementRange,
): WikiLinkAttrs | null {
  const node = state.doc.nodeAt(range.from);
  if (!node || node.type.name !== "wikiLink") return null;
  if (range.from + node.nodeSize !== range.to) return null;
  return {
    target: String(node.attrs.target ?? ""),
    alias: (node.attrs.alias as string | null) ?? null,
  };
}

/** Transaction retargeting/renaming the wikilink atom at `range`. */
export function wikiLinkEditTransaction(
  state: EditorState,
  range: ElementRange,
  attrs: WikiLinkAttrs,
): Transaction | null {
  if (!attrs.target.trim() || attrs.target.includes("#")) return null;
  if (!wikiLinkAttrsAt(state, range)) return null;
  return state.tr.setNodeMarkup(range.from, undefined, {
    target: attrs.target.trim(),
    alias: attrs.alias?.trim() ? attrs.alias.trim() : null,
  });
}

export type NotePickerItem = {
  /** Wikilink target to write (full path when the stem is ambiguous). */
  target: string;
  label: string;
  detail: string;
  path: string;
};

function noteStem(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/**
 * Notes matching `query` (stem / title / alias / path), for the
 * wikilink editor's picker. Same-stem notes target by full path,
 * exactly like completion and the link dialog, or the retargeted
 * link would resolve to the wrong note. The current note is
 * included: editing an existing self-link must not hide it.
 */
export function notePickerItems(
  host: EditorHost,
  query: string,
  limit = 8,
): NotePickerItem[] {
  const q = query.trim().toLowerCase();
  const stemCounts = new Map<string, number>();
  for (const note of host.vault.notes) {
    const stem = noteStem(note.path).toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  return host.vault.notes
    .map((note) => ({ note, stem: noteStem(note.path) }))
    .filter(
      ({ note, stem }) =>
        !q ||
        stem.toLowerCase().includes(q) ||
        note.title.toLowerCase().includes(q) ||
        note.path.toLowerCase().includes(q) ||
        (note.aliases ?? []).some((alias) => alias.toLowerCase().includes(q)),
    )
    .slice(0, limit)
    .map(({ note, stem }) => {
      const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
      return {
        target: ambiguous ? note.path.replace(/\.md$/i, "") : stem,
        label: stem,
        detail: ambiguous ? note.path : note.title !== stem ? note.title : note.path,
        path: note.path,
      };
    });
}

/** Canonical `[[target|alias]]` source for the inline editor. */
export function wikiLinkSourceText(attrs: WikiLinkAttrs): string {
  return `[[${joinWiki({
    target: attrs.target,
    aliasParts: attrs.alias ? [attrs.alias] : [],
  })}]]`;
}

/** Parse the inline editor's draft back to attrs. Brackets are
 *  optional (deleting them while editing must not lose the link);
 *  an empty target refuses, so the caller reverts instead. */
export function parseWikiLinkSource(draft: string): WikiLinkAttrs | null {
  let inner = draft.trim();
  if (inner.startsWith("[[")) inner = inner.slice(2);
  if (inner.endsWith("]]")) inner = inner.slice(0, -2);
  const { target, aliasParts } = splitWikiInner(inner);
  if (!target || target.includes("#")) return null;
  const alias = aliasParts.length ? aliasParts.join("|") : null;
  return { target, alias: alias || null };
}
