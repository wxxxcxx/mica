// External-link edit model: the official Tiptap Link mark owns
// parsing/data; committing edits mark + text in one transaction,
// preserving the mark's other attrs and any other marks.
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { linkRangeAt, mergedLinkAttrs } from "../../linkhover";
import type { ElementRange } from "../../element-framework/definition";

export type LinkEdit = { href: string; text: string };

/** Current href + display text of the link mark at `range`. */
export function linkEditAt(state: EditorState, range: ElementRange): LinkEdit | null {
  const found = linkRangeAt(state.doc, range.from + 1) ?? linkRangeAt(state.doc, range.from);
  if (!found || found.from !== range.from || found.to !== range.to) return null;
  return {
    href: found.href,
    text: state.doc.textBetween(range.from, range.to, "", "￼"),
  };
}

/**
 * Transaction editing a link's href and/or display text. Other
 * mark attrs (title/target/rel) and other marks on the text
 * (bold, highlight…) survive; only the link mark's href changes.
 */
export function linkEditTransaction(
  state: EditorState,
  range: ElementRange,
  edit: LinkEdit,
): Transaction | null {
  const current = linkEditAt(state, range);
  if (!current || !edit.href.trim() || !edit.text) return null;
  const markType = state.schema.marks.link;
  if (!markType) return null;
  const existing = state.doc
    .resolve(range.from)
    .nodeAfter?.marks.find((entry) => entry.type === markType)?.attrs;
  const linkMark = markType.create(mergedLinkAttrs(existing, edit.href.trim()));
  if (edit.text === current.text) {
    return state.tr
      .removeMark(range.from, range.to, markType)
      .addMark(range.from, range.to, linkMark);
  }
  const otherMarks = (state.doc.resolve(range.from).nodeAfter?.marks ?? []).filter(
    (mark) => mark.type !== markType,
  );
  return state.tr.replaceWith(
    range.from,
    range.to,
    state.schema.text(edit.text, [...otherMarks, linkMark]),
  );
}

/** Transaction removing only the link mark, keeping the text. */
export function linkRemoveTransaction(
  state: EditorState,
  range: ElementRange,
): Transaction | null {
  if (!linkEditAt(state, range)) return null;
  return state.tr.removeMark(range.from, range.to, state.schema.marks.link);
}
