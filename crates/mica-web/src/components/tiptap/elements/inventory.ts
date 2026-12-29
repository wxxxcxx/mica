// Element inventory: the completeness list. Every PM node and
// mark type in the schema appears in exactly one entry, with the
// action ids its surfaces offer; the completeness test
// (tests/tiptap-extension-children.test.ts) fails when a new
// node/mark/action shows up without an entry here and a matching
// snapshot update. This is a checklist, not a second definition
// system: action ids of registered elements (./index.ts) are
// imported from their own folder, so those entries cannot drift from
// what the menus render; the rest are literal ids for surfaces
// that are still hand-written.
import { LIST_CHILD_ACTION_IDS } from "./list";
import { TABLE_CHILD_ACTION_IDS } from "./table";
import { CALLOUT_ACTION_IDS } from "./callout";

/** Actions the generic block renderer offers for every block. */
export const GENERIC_BLOCK_ACTION_IDS = [
  "block.turn-into",
  "block.turn-into-page",
  "block.insert-below",
  "block.copy",
  "block.cut",
  "block.paste",
  "block.copy-markdown",
  "block.duplicate",
  "block.move-up",
  "block.move-down",
  "block.move-to",
  "block.source-edit",
  "block.delete",
] as const;

export type ElementInventoryEntry = {
  id: string;
  kind: "block" | "inline" | "mark" | "structural";
  /** PM node names (kind block/inline/structural) or mark names. */
  nodeNames: string[];
  /** Kind-specific action ids beyond the generic block actions. */
  actions: readonly string[];
};

const generic = GENERIC_BLOCK_ACTION_IDS;

export const ELEMENT_INVENTORY: ElementInventoryEntry[] = [
  // Structural: schema plumbing, no element of their own.
  { id: "doc", kind: "structural", nodeNames: ["doc"], actions: [] },
  { id: "text", kind: "structural", nodeNames: ["text"], actions: [] },
  { id: "hardBreak", kind: "inline", nodeNames: ["hardBreak"], actions: [] },

  // Text blocks: generic actions only.
  { id: "paragraph", kind: "block", nodeNames: ["paragraph"], actions: generic },
  { id: "heading", kind: "block", nodeNames: ["heading"], actions: generic },
  { id: "blockquote", kind: "block", nodeNames: ["blockquote"], actions: generic },
  {
    id: "callout",
    kind: "block",
    nodeNames: ["callout"],
    actions: [...generic, ...CALLOUT_ACTION_IDS],
  },
  { id: "horizontalRule", kind: "block", nodeNames: ["horizontalRule"], actions: generic },
  { id: "tocBlock", kind: "block", nodeNames: ["tocBlock"], actions: generic },
  { id: "linkCard", kind: "block", nodeNames: ["linkCard"], actions: generic },
  { id: "blockMath", kind: "block", nodeNames: ["blockMath"], actions: generic },

  // Kind-specific block actions.
  {
    id: "codeBlock",
    kind: "block",
    nodeNames: ["codeBlock"],
    actions: [...generic, "code.copy", "code.language"],
  },
  {
    id: "image",
    kind: "block",
    nodeNames: ["image"],
    actions: [...generic, "image.caption", "image.replace", "image.download", "image.fullscreen", "image.reset-width"],
  },
  {
    id: "list",
    kind: "block",
    nodeNames: ["bulletList", "orderedList", "taskList", "listItem", "taskItem"],
    actions: [...generic, ...LIST_CHILD_ACTION_IDS],
  },
  {
    id: "table",
    kind: "block",
    nodeNames: ["table", "tableRow", "tableCell", "tableHeader"],
    actions: [...generic, ...TABLE_CHILD_ACTION_IDS],
  },

  // Inline elements.
  { id: "wikiLink", kind: "inline", nodeNames: ["wikiLink"], actions: ["inline.open", "inline.edit"] },
  { id: "wikiEmbed", kind: "inline", nodeNames: ["wikiEmbed"], actions: ["image.caption", "image.replace", "image.download", "image.fullscreen", "image.reset-width"] },
  { id: "inlineMath", kind: "inline", nodeNames: ["inlineMath"], actions: ["inline.edit"] },

  // Marks.
  { id: "bold", kind: "mark", nodeNames: ["bold"], actions: ["mark.toggle"] },
  { id: "italic", kind: "mark", nodeNames: ["italic"], actions: ["mark.toggle"] },
  { id: "strike", kind: "mark", nodeNames: ["strike"], actions: ["mark.toggle"] },
  { id: "code", kind: "mark", nodeNames: ["code"], actions: ["mark.toggle"] },
  { id: "highlight", kind: "mark", nodeNames: ["highlight"], actions: ["mark.toggle"] },
  { id: "link", kind: "mark", nodeNames: ["link"], actions: ["inline.open", "inline.edit"] },
];

/** PM node names covered by the inventory (marks excluded). */
export function inventoryNodeNames(): string[] {
  return ELEMENT_INVENTORY.filter((entry) => entry.kind !== "mark").flatMap(
    (entry) => entry.nodeNames,
  );
}

/** PM mark names covered by the inventory. */
export function inventoryMarkNames(): string[] {
  return ELEMENT_INVENTORY.filter((entry) => entry.kind === "mark").flatMap(
    (entry) => entry.nodeNames,
  );
}
