import { findTags } from "../../completion";
import type { EditorHostRef } from "../../host";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { inlineTagClass } from "@/lib/homeEditorClasses";
import {
  decideElementClick,
  executeElementClick,
  type ElementClickContext,
  type ElementClickEvent,
} from "../../element-framework/click";
import { selectElement } from "../../element-framework/definition";
import { isTouchPointer } from "../../tapmodel";

// ------------------------------------------------------------ #tag styling
// Boundary rules live in ../completion (findTags): a tag glued to Chinese
// text (`中文#标签`) decorates exactly like one after a space.
// Official Tiptap has no inline-tag extension, so the decoration
// is hand-written; display/behaviour are declared in the element
// definition (elements/tag: click "edit-first", editor popover).
//
// Click behaviour is the shared edit-first policy (elements/click),
// same as wikilinks and external links: a desktop plain click
// opens the tag editor popover (rename / pick an existing tag /
// jump to search), Mod/middle click opens the #tag search
// directly, reading plain click opens the search, and touch is
// two-stage (first tap places the caret, second tap edits).
// Shift/Alt are selection gestures and never navigate or edit.
// The search always opens with the `#` prefix, i.e. in tag mode,
// nested tags whole (`#前端/react`, never just the clicked segment).

type PmDoc = Editor["state"]["doc"];

export type TagClickEvent = ElementClickEvent;

/** Whether this click on a #tag opens the tag search instead of
 *  editing it / placing the caret. Thin wrapper over the shared
 *  edit-first executor. */
export function tagClickOpens(
  event: TagClickEvent,
  readOnly: boolean,
  context: Partial<ElementClickContext> = {},
): boolean {
  return (
    decideElementClick("edit-first", event, {
      readOnly,
      touch: false,
      wasSelected: false,
      ...context,
    }) === "activate"
  );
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
  // Pointer kind + caret-inside-tag at pointerdown: by click time
  // ProseMirror has already placed the caret in the tag, so the
  // touch two-stage "second tap" is only observable here.
  let tap = { touch: false, wasSelected: false, from: -1, to: -1 };
  const tagAtEvent = (
    view: import("@tiptap/pm/view").EditorView,
    event: MouseEvent,
  ): TagRangeAt | null => {
    const el = (event.target as HTMLElement).closest?.("[data-tag]");
    if (!el) return null;
    try {
      const pos = view.posAtDOM(el, 0);
      return tagRangeAtSelection(view.state.doc, pos + 1, pos + 1);
    } catch {
      return null;
    }
  };
  const runClick = (
    view: import("@tiptap/pm/view").EditorView,
    event: MouseEvent,
  ): boolean => {
    const range = tagAtEvent(view, event);
    if (!range) return false;
    const decision = executeElementClick(
      "edit-first",
      event,
      {
        readOnly: hostRef.current.session.readOnly,
        touch: tap.touch,
        wasSelected:
          tap.wasSelected && tap.from === range.from && tap.to === range.to,
      },
      {
        activate: () => hostRef.current.ui.openTag(range.tag),
        // Click only changes the selection (exact tag range =
        // element); toolbar/popover derive from it.
        edit: () =>
          selectElement({ state: view.state, view }, range, "edit"),
        select: () =>
          selectElement({ state: view.state, view }, range, "select"),
      },
    );
    // Selection gestures release the event so ProseMirror's own
    // selection stands; edit/select/activate claim it (the
    // selection transaction above already ran).
    return decision !== "selection" && decision !== "none";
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
            // already been placed. Reading: called from the click
            // event. The shared executor decides; selection
            // gestures release the event so ProseMirror's own
            // selection stands.
            handleClick: (view, _pos, event) => runClick(view, event),
            handleDOMEvents: {
              pointerdown: (view, event) => {
                const range = tagAtEvent(view, event as MouseEvent);
                const { selection } = view.state;
                tap = {
                  touch: isTouchPointer(event as PointerEvent),
                  wasSelected: Boolean(
                    range &&
                      selection.from >= range.from &&
                      selection.to <= range.to &&
                      (selection.from > range.from || selection.to > selection.from),
                  ),
                  from: range?.from ?? -1,
                  to: range?.to ?? -1,
                };
                return false;
              },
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
              auxclick: (view, event) => {
                if (event.button !== 1) return false;
                if (!runClick(view, event)) return false;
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
