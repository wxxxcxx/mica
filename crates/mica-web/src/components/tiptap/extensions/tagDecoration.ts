import { findTags } from "../completion";
import type { EditorHostRef } from "../host";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { inlineTagClass } from "@/lib/homeEditorClasses";

// ------------------------------------------------------------ #tag styling
// Boundary rules live in ../completion (findTags): a tag glued to Chinese
// text (`中文#标签`) decorates exactly like one after a space.
//
// Click policy (editing-first, same as external links in
// ../linkhover): a tag is editable plain text, so in editing mode a
// plain click/tap only places the caret — clicking into a tag to fix
// its spelling, shift-clicking to extend a selection onto it, or
// double-clicking to select it must never navigate away. Opening the
// #tag search is explicit: Mod-click (Cmd/Ctrl), middle click, the
// hover toolbar, or the selection toolbar's tag button. Reading mode
// has no caret to protect, so a plain click/tap opens the search
// directly (interaction spec, Reading rows). Either way the search
// opens with the `#` prefix, i.e. in tag mode, nested tags whole
// (`#前端/react`, never just the clicked segment).

type PmDoc = Editor["state"]["doc"];

export type TagClickEvent = {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
};

/** Whether this click on a #tag opens the tag search instead of
 *  placing/extending the caret. Shift/Alt clicks are selection
 *  gestures and never navigate, in either mode. */
export function tagClickOpens(event: TagClickEvent, readOnly: boolean): boolean {
  if (event.shiftKey || event.altKey) return false;
  if (event.button === 1) return true; // middle click, both modes
  if (event.button !== undefined && event.button !== 0) return false;
  if (readOnly) return true;
  return Boolean(event.metaKey || event.ctrlKey);
}

export type TagRangeAt = { from: number; to: number; tag: string };

/**
 * The decorated tag the selection touches: a collapsed caret strictly
 * inside the tag (or at its end, where typing would extend it), or a
 * non-empty selection overlapping it. Nested tags report whole.
 * Scans only the selection's textblock(s), never the whole document.
 */
export function tagRangeAtSelection(doc: PmDoc, from: number, to: number): TagRangeAt | null {
  const size = doc.content.size;
  const lo = Math.max(0, Math.min(from, to, size));
  const hi = Math.max(0, Math.min(Math.max(from, to), size));
  const spans: { from: number; to: number }[] = [];
  for (const pos of [lo, hi]) {
    const $pos = doc.resolve(pos);
    if (!$pos.parent.isTextblock) continue;
    const span = { from: $pos.start(), to: $pos.end() };
    if (!spans.some((entry) => entry.from === span.from && entry.to === span.to)) {
      spans.push(span);
    }
  }
  for (const span of spans) {
    for (const decoration of scanTagDecorations(doc, span.from, span.to)) {
      const tag = String(decoration.spec.tag ?? "");
      if (!tag) continue;
      const hit =
        lo === hi
          ? lo > decoration.from && lo <= decoration.to
          : decoration.from < hi && decoration.to > lo;
      if (hit) return { from: decoration.from, to: decoration.to, tag };
    }
  }
  return null;
}

/** Tag decorations inside [from, to) of the document. */
export function scanTagDecorations(doc: PmDoc, from: number, to: number): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isText || !node.text) return;
    if (parent?.type.name === "codeBlock" || parent?.type.name === "heading") return;
    if (node.marks.some((mark) => mark.type.name === "code" || mark.type.name === "link")) return;
    for (const range of findTags(node.text)) {
      decorations.push(
        Decoration.inline(
          pos + range.start,
          pos + range.end,
          { class: `${inlineTagClass} mica-tag`, "data-tag": range.tag },
          { tag: range.tag },
        ),
      );
    }
  });
  return decorations;
}

const tagDecorationKey = new PluginKey<DecorationSet>("micaTagDecoration");

export function makeTagDecoration(hostRef: EditorHostRef) {
  const openFromEvent = (event: MouseEvent): boolean => {
    const el = (event.target as HTMLElement).closest?.("[data-tag]");
    if (!el) return false;
    const tag = el.getAttribute("data-tag") ?? "";
    if (!tag) return false;
    if (!tagClickOpens(event, hostRef.current.session.readOnly)) return false;
    hostRef.current.ui.openTag(tag);
    return true;
  };
  return Extension.create({
    name: "micaTagDecoration",
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key: tagDecorationKey,
          state: {
            // Full scan once at load; afterwards the set is mapped
            // through each transaction and only the changed ranges
            // (expanded to their text blocks, since a tag's boundary
            // depends on neighbouring text) are rescanned. Long
            // notes no longer pay a whole-document scan per keystroke.
            init: (_config, state) =>
              DecorationSet.create(
                state.doc,
                scanTagDecorations(state.doc, 0, state.doc.content.size),
              ),
            apply(tr, set) {
              if (!tr.docChanged) return set;
              let next = set.map(tr.mapping, tr.doc);
              const ranges: { from: number; to: number }[] = [];
              tr.mapping.maps.forEach((map) => {
                map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
                  ranges.push({ from: newStart, to: newEnd });
                });
              });
              if (ranges.length === 0) return next;
              const expanded = ranges
                .map(({ from, to }) => {
                  const size = tr.doc.content.size;
                  const $from = tr.doc.resolve(Math.max(0, Math.min(from, size)));
                  const $to = tr.doc.resolve(Math.max(0, Math.min(to, size)));
                  return {
                    from: $from.depth > 0 ? $from.before($from.depth) : 0,
                    to: $to.depth > 0 ? $to.after($to.depth) : size,
                  };
                })
                .sort((a, b) => a.from - b.from);
              const merged: { from: number; to: number }[] = [];
              for (const range of expanded) {
                const last = merged[merged.length - 1];
                if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
                else merged.push({ ...range });
              }
              for (const range of merged) {
                next = next.remove(next.find(range.from, range.to));
                next = next.add(tr.doc, scanTagDecorations(tr.doc, range.from, range.to));
              }
              return next;
            },
          },
          props: {
            decorations(state) {
              return tagDecorationKey.getState(state);
            },
            // Editable: ProseMirror calls this on mouseup (only when
            // the press did not drag), after the caret/selection has
            // already been placed — returning false keeps that caret.
            // Reading: called from the click event. Either way the
            // policy above decides; a plain editing click falls
            // through to normal caret placement.
            handleClick: (_view, _pos, event) => openFromEvent(event),
            handleDOMEvents: {
              // Middle click never reaches handleClick (ProseMirror
              // only tracks the primary button); auxclick is its
              // click. Suppress the browser autoscroll on mousedown.
              mousedown: (_view, event) => {
                if (
                  event.button === 1 &&
                  (event.target as HTMLElement).closest?.("[data-tag]")
                ) {
                  event.preventDefault();
                }
                return false;
              },
              auxclick: (_view, event) => {
                if (event.button !== 1) return false;
                if (!openFromEvent(event)) return false;
                event.preventDefault();
                return true;
              },
            },
          },
        }),
      ];
    },
  });
}
