// Element inventory: the completeness清单 for step 5 of
// docs/design/extension-points.md, landed ahead of the full
// registry (steps 1-3) as a standalone, mergeable list. Every PM
// node and mark type in the schema must appear in exactly one
// entry, with the action ids its surfaces offer; the completeness
// test (tests/tiptap-extension-inventory.test.ts) fails when a new
// node/mark/action shows up without an entry here, so extension
// points cannot silently scatter again. When the registry lands,
// this file is replaced by deriving the same shape from the
// descriptors — the test snapshot is the contract either way.
//
// Children action ids are imported from the children descriptors
// so list/table entries cannot drift from what the menus render.
import { LIST_CHILD_ACTION_IDS, TABLE_CHILD_ACTION_IDS } from "./children";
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
  /** Children descriptor id, when the element has sub-elements. */
  children?: string;
  /** Full registry descriptor id, once the element is migrated. */
  descriptor?: string;
  /** Click policy from the design doc, where one applies. */
  click?: "edit-first" | "two-stage" | "activate" | "none";
};

const generic = GENERIC_BLOCK_ACTION_IDS;

export const ELEMENT_INVENTORY: ElementInventoryEntry[] = [
  // Structural: schema plumbing, no descriptor of their own.
  { id: "doc", kind: "structural", nodeNames: ["doc"], actions: [] },
  { id: "text", kind: "structural", nodeNames: ["text"], actions: [] },
  { id: "hardBreak", kind: "inline", nodeNames: ["hardBreak"], actions: [], click: "none" },

  // Text blocks: generic actions only.
  { id: "paragraph", kind: "block", nodeNames: ["paragraph"], actions: generic },
  { id: "heading", kind: "block", nodeNames: ["heading"], actions: generic },
  { id: "blockquote", kind: "block", nodeNames: ["blockquote"], actions: generic },
  {
    id: "callout",
    kind: "block",
    nodeNames: ["callout"],
    actions: [...generic, ...CALLOUT_ACTION_IDS],
    descriptor: "callout",
  },
  { id: "horizontalRule", kind: "block", nodeNames: ["horizontalRule"], actions: generic, click: "two-stage" },
  { id: "tocBlock", kind: "block", nodeNames: ["tocBlock"], actions: generic, click: "two-stage" },
  { id: "linkCard", kind: "block", nodeNames: ["linkCard"], actions: generic, click: "two-stage" },
  { id: "blockMath", kind: "block", nodeNames: ["blockMath"], actions: generic, click: "two-stage" },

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
    click: "two-stage",
  },
  {
    id: "list",
    kind: "block",
    nodeNames: ["bulletList", "orderedList", "taskList", "listItem", "taskItem"],
    actions: [...generic, ...LIST_CHILD_ACTION_IDS],
    children: "list",
  },
  {
    id: "table",
    kind: "block",
    nodeNames: ["table", "tableRow", "tableCell", "tableHeader"],
    actions: [...generic, ...TABLE_CHILD_ACTION_IDS],
    children: "table",
  },

  // Inline elements.
  { id: "wikiLink", kind: "inline", nodeNames: ["wikiLink"], actions: ["inline.open", "inline.edit"], click: "edit-first" },
  { id: "wikiEmbed", kind: "inline", nodeNames: ["wikiEmbed"], actions: ["image.caption", "image.replace", "image.download", "image.fullscreen", "image.reset-width"], click: "two-stage" },
  { id: "inlineMath", kind: "inline", nodeNames: ["inlineMath"], actions: ["inline.edit"], click: "two-stage" },

  // Marks.
  { id: "bold", kind: "mark", nodeNames: ["bold"], actions: ["mark.toggle"] },
  { id: "italic", kind: "mark", nodeNames: ["italic"], actions: ["mark.toggle"] },
  { id: "strike", kind: "mark", nodeNames: ["strike"], actions: ["mark.toggle"] },
  { id: "code", kind: "mark", nodeNames: ["code"], actions: ["mark.toggle"] },
  { id: "highlight", kind: "mark", nodeNames: ["highlight"], actions: ["mark.toggle"] },
  { id: "link", kind: "mark", nodeNames: ["link"], actions: ["inline.open", "inline.edit"], click: "edit-first" },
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
