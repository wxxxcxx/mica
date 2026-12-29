// Element registration: one line per element. To add an element,
// create elements/<name>/index.ts exporting an ElementDefinition
// and add one line here (plus its inventory entry — the
// completeness test in tests/tiptap-extension-children.test.ts
// fails until the schema, inventory, and snapshot agree).
import { calloutElement } from "./callout";
import { listElement } from "./list";
import { tableElement } from "./table";
import { elementTypes, type ElementDefinition } from "./definition";

export const ELEMENTS: ElementDefinition[] = [
  calloutElement,
  listElement,
  tableElement,
];

/** The registered element covering a PM node type, if any. */
export function elementFor(type: string): ElementDefinition | null {
  return ELEMENTS.find((element) => elementTypes(element).includes(type)) ?? null;
}

export type {
  ClickPolicy,
  ElementAction,
  ElementActionContext,
  ElementDefinition,
} from "./definition";
export { elementTypes } from "./definition";
