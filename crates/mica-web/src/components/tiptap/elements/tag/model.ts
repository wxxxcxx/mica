// #tag edit model: the tag is decorated text, so committing
// replaces exactly its text (marks preserved) in one transaction.
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { findTags } from "../../completion";
import type { EditorHost } from "../../host";
import type { ElementRange } from "../../element-framework/definition";

/** The tag (without `#`) at `range`, or null if the text moved on. */
export function tagAtRange(state: EditorState, range: ElementRange): string | null {
  if (range.from < 0 || range.to > state.doc.content.size || range.from >= range.to) {
    return null;
  }
  const text = state.doc.textBetween(range.from, range.to, "", "￼");
  const found = findTags(text);
  if (found.length !== 1 || found[0].start !== 0 || found[0].end !== text.length) {
    return null;
  }
  return found[0].tag;
}

/**
 * Normalise a typed tag name: a leading `#` is optional, the rest
 * must be exactly one tag body under the same boundary rules the
 * decoration/indexer use (no spaces, no trailing separators, not
 * all digits). Null refuses the commit instead of writing text
 * that would silently stop being a tag.
 */
export function normalizeTagInput(raw: string): string | null {
  const body = raw.trim().replace(/^#+/, "");
  if (!body) return null;
  const found = findTags(`#${body}`);
  if (found.length !== 1 || found[0].tag !== body) return null;
  return body;
}

/** Transaction renaming the #tag text at `range`, marks preserved. */
export function tagEditTransaction(
  state: EditorState,
  range: ElementRange,
  nextTag: string,
): Transaction | null {
  const tag = normalizeTagInput(nextTag);
  if (!tag || !tagAtRange(state, range)) return null;
  const marks = state.doc.resolve(range.from).nodeAfter?.marks ?? [];
  return state.tr.replaceWith(range.from, range.to, state.schema.text(`#${tag}`, marks));
}

/** Existing tags matching `query`, most-used first. */
export function tagPickerItems(host: EditorHost, query: string, limit = 8): string[] {
  const q = query.trim().replace(/^#+/, "").toLowerCase();
  const counts = new Map<string, number>();
  for (const note of host.vault.notes) {
    for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([tag]) => !q || tag.toLowerCase().includes(q))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag);
}
