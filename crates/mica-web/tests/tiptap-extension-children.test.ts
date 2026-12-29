// Extension-points steps 4-5 (docs/design/extension-points.md):
// list children add/delete/move/drag-reorder as data-driven
// transactions, table row/column actions in descriptor shape, and
// the element-inventory completeness snapshot. The snapshot is
// deliberately literal: adding a PM node/mark or an action must
// fail here until the inventory (and this list) is updated on
// purpose, so extension points cannot scatter again.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import {
  addListItemAfter,
  currentListItem,
  deleteListItem,
  listItemDropBoundary,
  moveListItem,
  moveListItemToBoundary,
  resolveListItem,
  type BlockRef,
} from "../src/components/tiptap/blockops";
import {
  CHILDREN_DESCRIPTORS,
  LIST_CHILD_ACTION_IDS,
  TABLE_CHILD_ACTION_IDS,
  childrenDescriptorFor,
  listChildren,
  tableChildren,
} from "../src/components/tiptap/registry/children";
import {
  ELEMENT_INVENTORY,
  inventoryMarkNames,
  inventoryNodeNames,
} from "../src/components/tiptap/registry/inventory";
import { topLevelBlocks } from "../src/components/tiptap/missing";
import { calloutExtension } from "../src/components/tiptap/registry/callout";
import { TURN_INTO } from "../src/components/tiptap/menus/shared";
import { SLASH_ITEMS } from "../src/lib/slash";

const hostRef = fakeHostRef();
const extensions = buildExtensions(hostRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

/** Minimal Editor stand-in: real schema/doc/history, no DOM. */
function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc, plugins: [history()] });
  const editor = {
    schema,
    markdown: manager,
    get state() {
      return state;
    },
    chain() {
      // Descriptor actions park the caret via chain().focus()
      // .setTextSelection(pos).run() before stock commands; the
      // stock commands themselves need a view, so tests assert the
      // action shape and run only the transaction-based actions.
      const chain = {
        focus: () => chain,
        setTextSelection: (pos: number) => {
          state = state.apply(
            state.tr.setSelection(TextSelection.create(state.doc, pos)),
          );
          return chain;
        },
        run: () => true,
      };
      return chain;
    },
    view: {
      dispatch(tr: Transaction) {
        state = state.apply(tr);
      },
      focus() {},
    },
  };
  return editor as unknown as Editor & { state: EditorState };
}

const md = (editor: Editor) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");
const blocks = (editor: Editor): BlockRef[] => topLevelBlocks(editor.state.doc);

function itemAt(editor: Editor, text: string) {
  let pos = -1;
  editor.state.doc.descendants((node, nodePos) => {
    if (pos < 0 && node.isText && node.text === text) pos = nodePos;
    return pos < 0;
  });
  if (pos < 0) throw new Error(`no text ${text}`);
  const item = currentListItem(editor, pos);
  if (!item) throw new Error(`no list item for ${text}`);
  return item;
}

describe("list children operations", () => {
  test("add/delete/move are single document transactions", () => {
    const editor = fakeEditor("- a\n- b\n- c");
    expect(moveListItem(editor, itemAt(editor, "b"), 1)).toBe(true);
    expect(md(editor)).toBe("- a\n- c\n- b");
    expect(moveListItem(editor, itemAt(editor, "b"), -1)).toBe(true);
    expect(md(editor)).toBe("- a\n- b\n- c");
    // Edge moves are no-ops, not errors or wraps.
    expect(moveListItem(editor, itemAt(editor, "a"), -1)).toBe(false);
    expect(moveListItem(editor, itemAt(editor, "c"), 1)).toBe(false);
    expect(md(editor)).toBe("- a\n- b\n- c");

    expect(addListItemAfter(editor, itemAt(editor, "a"))).toBe(true);
    expect(md(editor)).toBe("- a\n-\n- b\n- c");
    const empty = blocks(editor)[0].node.child(1);
    expect(empty.textContent).toBe("");
    expect(deleteListItem(editor, itemAt(editor, "b"))).toBe(true);
    expect(md(editor)).toBe("- a\n-\n- c");
  });

  test("drag boundary moves the item node, own boundaries are no-ops", () => {
    const editor = fakeEditor("- a\n- b\n- c\n- d");
    const b = itemAt(editor, "b");
    expect(moveListItemToBoundary(editor, b, 1)).toBe(false);
    expect(moveListItemToBoundary(editor, b, 2)).toBe(false);
    expect(md(editor)).toBe("- a\n- b\n- c\n- d");
    // Drop at the very end / very start.
    expect(moveListItemToBoundary(editor, itemAt(editor, "b"), 4)).toBe(true);
    expect(md(editor)).toBe("- a\n- c\n- d\n- b");
    expect(moveListItemToBoundary(editor, itemAt(editor, "b"), 0)).toBe(true);
    expect(md(editor)).toBe("- b\n- a\n- c\n- d");
    // One undo per drop (closeHistory on both sides).
    undo(editor.state, (tr) => editor.view.dispatch(tr));
    expect(md(editor)).toBe("- a\n- c\n- d\n- b");
  });

  test("nested items move within their own parent, subtree intact", () => {
    const editor = fakeEditor("- a\n  - a1\n  - a2\n- b");
    expect(moveListItem(editor, itemAt(editor, "a1"), 1)).toBe(true);
    expect(md(editor)).toBe("- a\n  - a2\n  - a1\n- b");
    // Moving the parent carries the whole nested list with it.
    expect(moveListItem(editor, itemAt(editor, "a"), 1)).toBe(true);
    expect(md(editor)).toBe("- b\n- a\n  - a2\n  - a1");
    // A nested item at its parent's edge cannot escape the parent.
    expect(moveListItem(editor, itemAt(editor, "a2"), -1)).toBe(false);
    expect(md(editor)).toBe("- b\n- a\n  - a2\n  - a1");
  });

  test("task items keep checked state; ordered lists renumber by data", () => {
    const tasks = fakeEditor("- [ ] a\n- [x] b");
    expect(moveListItem(tasks, itemAt(tasks, "b"), -1)).toBe(true);
    expect(md(tasks)).toBe("- [x] b\n- [ ] a");
    expect(addListItemAfter(tasks, itemAt(tasks, "b"))).toBe(true);
    expect(md(tasks).replace(/ +$/gm, "")).toBe("- [x] b\n- [ ]\n- [ ] a");

    const ordered = fakeEditor("1. a\n2. b\n3. c");
    expect(moveListItemToBoundary(ordered, itemAt(ordered, "a"), 3)).toBe(true);
    expect(md(ordered)).toBe("1. b\n2. c\n3. a");
  });

  test("deleting the last item removes the list, nested keeps parent", () => {
    const editor = fakeEditor("- only");
    expect(deleteListItem(editor, itemAt(editor, "only"))).toBe(true);
    expect(md(editor)).toBe("");

    const nested = fakeEditor("- a\n  - a1\n- b");
    expect(deleteListItem(nested, itemAt(nested, "a1"))).toBe(true);
    expect(md(nested)).toContain("- a");
    expect(md(nested)).toContain("- b");
    expect(md(nested)).not.toContain("a1");
  });

  test("stale item refs abort instead of editing the wrong item", () => {
    const editor = fakeEditor("- a\n- b\n- c");
    const stale = itemAt(editor, "b");
    // Shift the document under the captured ref.
    expect(addListItemAfter(editor, itemAt(editor, "a"))).toBe(true);
    expect(moveListItem(editor, stale, 1)).toBe(false);
    expect(deleteListItem(editor, stale)).toBe(false);
    expect(md(editor)).toBe("- a\n-\n- b\n- c");
  });

  test("menu resolution targets the nested item under the point", () => {
    const editor = fakeEditor("- a\n  - a1\n  - a2\n- b");
    const block = blocks(editor)[0];
    const nested = itemAt(editor, "a2");
    const resolved = resolveListItem(editor, block, nested.pos + 2);
    expect(resolved?.index).toBe(1);
    expect(resolved?.listPos).toBe(nested.listPos);
  });

  test("drop boundary is pure midpoint geometry", () => {
    const midpoints = [10, 30, 50];
    expect(listItemDropBoundary(midpoints, 0)).toBe(0);
    expect(listItemDropBoundary(midpoints, 10)).toBe(0);
    expect(listItemDropBoundary(midpoints, 11)).toBe(1);
    expect(listItemDropBoundary(midpoints, 49)).toBe(2);
    expect(listItemDropBoundary(midpoints, 999)).toBe(3);
    expect(listItemDropBoundary([], 5)).toBe(0);
  });
});

describe("children descriptors", () => {
  test("list actions match the declared ids, edges disabled", () => {
    const editor = fakeEditor("- a\n- b");
    const block = blocks(editor)[0];
    const actions = listChildren.actions({
      editor,
      block,
      atPos: itemAt(editor, "a").pos + 2,
      surface: "context",
    });
    // No onOrderedStart host callback and not an ordered list:
    // every other declared id is present, in order.
    expect(actions.map((action) => action.id)).toEqual(
      LIST_CHILD_ACTION_IDS.filter((id) => id !== "list.ordered-start"),
    );
    expect(actions.find((a) => a.id === "list.move-item-up")?.disabled).toBe(true);
    expect(actions.find((a) => a.id === "list.move-item-down")?.disabled).toBe(false);
    // Running a descriptor action is the data transaction itself.
    actions.find((a) => a.id === "list.move-item-down")?.run();
    expect(md(editor)).toBe("- b\n- a");

    const ordered = fakeEditor("1. a\n2. b");
    const orderedActions = listChildren.actions({
      editor: ordered,
      block: blocks(ordered)[0],
      surface: "context",
      onOrderedStart: () => undefined,
    });
    expect(orderedActions.map((action) => action.id)).toEqual([
      ...LIST_CHILD_ACTION_IDS,
    ]);
  });

  test("table actions: whole-table, row handle, column handle shapes", () => {
    const editor = fakeEditor("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
    const block = blocks(editor)[0];
    const whole = tableChildren.actions({ editor, block, surface: "context" });
    expect(whole.map((action) => action.id)).toEqual(
      TABLE_CHILD_ACTION_IDS.filter(
        (id) => id !== "table.insert-row-above" && id !== "table.insert-column-left",
      ),
    );
    const align = whole.find((action) => action.id === "table.align-column");
    expect(align?.submenu?.map((action) => action.id)).toEqual([
      "table.align-column-left",
      "table.align-column-center",
      "table.align-column-right",
    ]);
    // Move actions are real transactions on the grid.
    whole.find((action) => action.id === "table.move-row-down")?.run();
    // Header row swapped down: row 1 becomes the header (cell types
    // converted by replaceTable), a/b become a body row.
    expect(md(editor).split("\n")[0]).toContain("1");
    expect(md(editor).split("\n")[2]).toContain("a");

    const rowHandle = tableChildren.actions({
      editor,
      block: blocks(editor)[0],
      surface: "handle",
      axis: "row",
      index: 1,
    });
    expect(rowHandle.map((action) => action.id)).toEqual([
      "table.insert-row-above",
      "table.insert-row-below",
      "table.duplicate-row",
      "table.clear-row",
      "table.delete-row",
    ]);
    const colHandle = tableChildren.actions({
      editor,
      block: blocks(editor)[0],
      surface: "handle",
      axis: "column",
      index: 0,
    });
    expect(colHandle.map((action) => action.id)).toEqual([
      "table.insert-column-left",
      "table.insert-column-right",
      "table.duplicate-column",
      "table.clear-column",
      "table.align-column",
      "table.delete-column",
    ]);
  });

  test("descriptor lookup covers list and table node names", () => {
    expect(childrenDescriptorFor("bulletList")?.id).toBe("list");
    expect(childrenDescriptorFor("taskList")?.id).toBe("list");
    expect(childrenDescriptorFor("table")?.id).toBe("table");
    expect(childrenDescriptorFor("paragraph")).toBeNull();
    for (const descriptor of CHILDREN_DESCRIPTORS) {
      expect(descriptor.draggable).toBe(true);
      expect(descriptor.childNodeNames.length).toBeGreaterThan(0);
    }
  });
});

describe("callout descriptor (self-written parsing exemplar)", () => {
  test("descriptor declares node, turn-into and slash metadata", () => {
    expect(calloutExtension.nodeNames).toEqual(["callout"]);
    expect(calloutExtension.tiptap(hostRef).name).toBe("callout");
    // Turn-into list entry is derived from the descriptor.
    const turnInto = TURN_INTO.find((entry) => entry.id === "callout");
    expect(turnInto?.zh).toBe(calloutExtension.turnInto.label.zh);
    expect(turnInto?.icon).toBe(calloutExtension.turnInto.icon);
    // Slash list is generated from descriptors in step 2; until
    // then this pins lib/slash.ts to the descriptor metadata.
    const slash = SLASH_ITEMS.find((item) => item.id === "callout");
    expect(slash?.group).toBe(calloutExtension.slash.group);
    expect(slash?.zh).toBe(calloutExtension.slash.label.zh);
    expect(slash?.descZh).toBe(calloutExtension.slash.description.zh);
    expect(slash?.kwEn).toBe(calloutExtension.slash.keywords.en);
  });

  test("actions set type / clear emoji as document transactions", () => {
    const editor = fakeEditor("> [!NOTE] Title\n> body");
    const block = blocks(editor)[0];
    expect(block.node.type.name).toBe("callout");
    const actions = calloutExtension.actions({ editor, block, surface: "context" });
    expect(actions.map((action) => action.id)).toEqual(["callout.set-type"]);
    const setType = actions[0];
    expect(setType.submenu?.find((a) => a.id === "callout.set-type-note")?.disabled).toBe(true);
    setType.submenu?.find((a) => a.id === "callout.set-type-warning")?.run();
    expect(md(editor)).toContain("[!warning]");

    const withEmoji = fakeEditor("> [!NOTE] 🔥 Title\n> body");
    const emojiBlock = blocks(withEmoji)[0];
    const emojiActions = calloutExtension.actions({
      editor: withEmoji,
      block: emojiBlock,
      surface: "context",
    });
    expect(emojiActions.map((action) => action.id)).toEqual([
      "callout.set-type",
      "callout.clear-emoji",
    ]);
    emojiActions.find((a) => a.id === "callout.clear-emoji")?.run();
    expect(md(withEmoji)).not.toContain("🔥");
  });

  test("turnInto.insert converts a paragraph through the descriptor", () => {
    const editor = fakeEditor("hello");
    const ok = calloutExtension.turnInto.insert({
      editor,
      block: blocks(editor)[0],
      surface: "slash",
    });
    expect(ok).toBe(true);
    expect(blocks(editor)[0].node.type.name).toBe("callout");
    expect(md(editor)).toContain("[!NOTE]");
  });
});

describe("element inventory completeness", () => {
  test("every PM node and mark type has exactly one inventory entry", () => {
    expect([...inventoryNodeNames()].sort()).toEqual(Object.keys(schema.nodes).sort());
    expect([...inventoryMarkNames()].sort()).toEqual(Object.keys(schema.marks).sort());
    const ids = ELEMENT_INVENTORY.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("action清单 snapshot per element", () => {
    const snapshot = Object.fromEntries(
      ELEMENT_INVENTORY.map((entry) => [entry.id, [...entry.actions]]),
    );
    const generic = [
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
    ];
    expect(snapshot).toEqual({
      doc: [],
      text: [],
      hardBreak: [],
      paragraph: generic,
      heading: generic,
      blockquote: generic,
      callout: [...generic, "callout.set-type", "callout.clear-emoji"],
      horizontalRule: generic,
      tocBlock: generic,
      linkCard: generic,
      blockMath: generic,
      codeBlock: [...generic, "code.copy", "code.language"],
      image: [
        ...generic,
        "image.caption",
        "image.replace",
        "image.download",
        "image.fullscreen",
        "image.reset-width",
      ],
      list: [
        ...generic,
        "list.add-item",
        "list.move-item-up",
        "list.move-item-down",
        "list.indent-item",
        "list.outdent-item",
        "list.ordered-start",
        "list.delete-item",
      ],
      table: [
        ...generic,
        "table.insert-row-above",
        "table.insert-row-below",
        "table.insert-column-left",
        "table.insert-column-right",
        "table.duplicate-row",
        "table.duplicate-column",
        "table.clear-row",
        "table.clear-column",
        "table.move-row-up",
        "table.move-row-down",
        "table.move-column-left",
        "table.move-column-right",
        "table.align-column",
        "table.delete-row",
        "table.delete-column",
      ],
      wikiLink: ["inline.open", "inline.edit"],
      wikiEmbed: [
        "image.caption",
        "image.replace",
        "image.download",
        "image.fullscreen",
        "image.reset-width",
      ],
      inlineMath: ["inline.edit"],
      bold: ["mark.toggle"],
      italic: ["mark.toggle"],
      strike: ["mark.toggle"],
      code: ["mark.toggle"],
      highlight: ["mark.toggle"],
      link: ["inline.open", "inline.edit"],
    });
  });

  test("children entries point at real descriptors with matching ids", () => {
    for (const entry of ELEMENT_INVENTORY) {
      if (!entry.children) continue;
      const descriptor = CHILDREN_DESCRIPTORS.find((d) => d.id === entry.children);
      expect(descriptor).toBeDefined();
      for (const nodeName of descriptor?.nodeNames ?? []) {
        expect(entry.nodeNames).toContain(nodeName);
      }
    }
  });
});
