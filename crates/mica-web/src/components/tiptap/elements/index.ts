// The element registry: one line per element, no runtime
// discovery. Adding an element means a new elements/<name>/
// folder plus one line here — menus, toolbars, the mobile bar,
// the slash menu, the Turn-into list, the inline editor popover
// and the click matrix are generated from this list (see
// ./actions, ./renderers, ./overlay, ./click). This file is the
// only registry; ./inventory is a completeness checklist pinned
// by test, not a second definition system.
//
// List order is the kind-submenu order when several elements
// match one block (table, code, image, list, callout — the
// historical sequence); slash and Turn-into entries sort by
// their own order data.
import type { EditorState } from "@tiptap/pm/state";
import { paragraphElement } from "./paragraph";
import { headingElement } from "./heading";
import { tableElement } from "./table";
import { codeBlockElement } from "./code-block";
import { imageElement } from "./image";
import { listElement } from "./list";
import { calloutElement } from "./callout";
import { blockquoteElement } from "./blockquote";
import { mermaidElement } from "./mermaid";
import { blockMathElement } from "./block-math";
import { horizontalRuleElement } from "./horizontal-rule";
import { wikiEmbedElement } from "./wiki-embed";
import { linkCardElement } from "./link-card";
import { tocElement } from "./toc";
import { toggleHeadingElement } from "./toggle-heading";
import { wikiLinkElement } from "./wiki-link";
import { tagElement } from "./tag";
import { linkElement } from "./link";
import { inlineMathElement } from "./inline-math";
import { hardBreakElement } from "./hard-break";
import { boldElement } from "./bold";
import { italicElement } from "./italic";
import { strikeElement } from "./strike";
import { highlightElement } from "./highlight";
import { codeMarkElement } from "./code-mark";
import type {
  ClickPolicy,
  ElementContext,
  ElementDefinition,
  ElementRange,
  SlashSpec,
} from "./definition";

export const ELEMENTS: ElementDefinition[] = [
  paragraphElement,
  headingElement,
  tableElement,
  codeBlockElement,
  imageElement,
  listElement,
  calloutElement,
  blockquoteElement,
  mermaidElement,
  blockMathElement,
  horizontalRuleElement,
  wikiEmbedElement,
  linkCardElement,
  tocElement,
  toggleHeadingElement,
  wikiLinkElement,
  tagElement,
  linkElement,
  inlineMathElement,
  hardBreakElement,
  boldElement,
  italicElement,
  strikeElement,
  highlightElement,
  codeMarkElement,
];

export function elementForType(type: string): ElementDefinition | undefined {
  return ELEMENTS.find((element) => element.type === type);
}

/** Elements matching a block context, in registry order. The
 *  default match is block node name === element type; a custom
 *  `match` narrows (mermaid) or widens (image containment, list
 *  node names) it. A block can match several elements (a list
 *  holding an image matches both); each contributes its kind
 *  actions. */
export function elementsForBlock(ctx: ElementContext): ElementDefinition[] {
  const name = ctx.block?.node.type.name;
  return ELEMENTS.filter((element) =>
    element.match ? element.match(ctx) : name !== undefined && element.type === name,
  );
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
  for (const element of ELEMENTS) {
    const found = element.at?.(state, from);
    if (found && found.from === from && found.to === to) {
      return { element, range: found };
    }
  }
  return null;
}

/** The click matrix: element type -> click policy, derived from
 *  the definitions so it cannot drift from them. The executor
 *  is decideElementClick/executeElementClick in ./click. */
export const CLICK_MATRIX: Record<string, ClickPolicy> = Object.fromEntries(
  ELEMENTS.flatMap((element) =>
    element.click ? [[element.type, element.click]] : [],
  ),
);

export function clickPolicyFor(type: string): ClickPolicy {
  return CLICK_MATRIX[type] ?? "none";
}

/** All Turn-into targets, in list order (one list for the context
 *  sheet, desktop toolbar, mobile panel and slash turn entries). */
export function turnIntoEntries() {
  return ELEMENTS.flatMap((element) => element.turnInto ?? [])
    .sort((a, b) => a.order - b.order);
}

/** Ranked slash catalogue specs, in catalogue order. */
export function slashCatalogueSpecs(): SlashSpec[] {
  return ELEMENTS.flatMap((element) => element.slash ?? [])
    .filter((spec) => spec.catalogue)
    .sort((a, b) => a.order - b.order);
}

/** Fixed slash extras appended after catalogue matches. */
export function slashExtraSpecs(): SlashSpec[] {
  return ELEMENTS.flatMap((element) => element.slash ?? [])
    .filter((spec) => !spec.catalogue)
    .sort((a, b) => a.order - b.order);
}

export function slashSpecById(id: string): SlashSpec | undefined {
  for (const element of ELEMENTS) {
    const spec = element.slash?.find((entry) => entry.id === id);
    if (spec) return spec;
  }
  return undefined;
}
