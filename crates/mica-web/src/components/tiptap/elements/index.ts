// Unified element registry: one line per element. Adding an
// element is a new elements/<name>/index.ts plus one line here;
// toolbars, the editor popover and selection detection below all
// read this list instead of branching on element type.
import type { EditorState } from "@tiptap/pm/state";
import type { ElementDefinition, ElementRange } from "./definition";
import { linkElement } from "./link";
import { tagElement } from "./tag";
import { wikiLinkElement } from "./wikiLink";

export const elements: ElementDefinition[] = [
  wikiLinkElement,
  tagElement,
  linkElement,
];

export function elementByType(type: string): ElementDefinition | null {
  return elements.find((element) => element.type === type) ?? null;
}

/** The element exactly covered by the current selection (a
 *  wikilink atom, or a range covering precisely one #tag/link),
 *  however it got selected — click, keyboard or drag. Null for
 *  every other selection, which generic surfaces still own. */
export function elementAtSelection(
  state: EditorState,
): { element: ElementDefinition; range: ElementRange } | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  for (const element of elements) {
    const found = element.at?.(state, from);
    if (found && found.from === from && found.to === to) {
      return { element, range: found };
    }
  }
  return null;
}
