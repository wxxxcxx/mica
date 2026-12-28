import { findTags } from "../completion";
import type { EditorHostRef } from "../host";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { inlineTagClass } from "@/lib/homeEditorClasses";

// ------------------------------------------------------------ #tag styling
// Boundary rules live in ../completion (findTags): a tag glued to Chinese
// text (`中文#标签`) decorates exactly like one after a space.

type PmDoc = Editor["state"]["doc"];

/** Tag decorations inside [from, to) of the document. */
export function scanTagDecorations(doc: PmDoc, from: number, to: number): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isText || !node.text) return;
    if (parent?.type.name === "codeBlock" || parent?.type.name === "heading") return;
    if (node.marks.some((mark) => mark.type.name === "code" || mark.type.name === "link")) return;
    for (const range of findTags(node.text)) {
      decorations.push(
        Decoration.inline(pos + range.start, pos + range.end, {
          class: `${inlineTagClass} mica-tag`,
          "data-tag": range.tag,
        }),
      );
    }
  });
  return decorations;
}

const tagDecorationKey = new PluginKey<DecorationSet>("micaTagDecoration");

export function makeTagDecoration(hostRef: EditorHostRef) {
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
            handleClick: (_view, _pos, event) => {
              const el = (event.target as HTMLElement).closest?.("[data-tag]");
              if (!el) return false;
              hostRef.current.ui.openTag(el.getAttribute("data-tag") ?? "");
              return true;
            },
          },
        }),
      ];
    },
  });
}
