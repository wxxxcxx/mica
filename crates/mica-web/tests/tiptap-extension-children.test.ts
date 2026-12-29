// Element definitions (docs/design/extension-points.md): list
// item add/delete/move/drag-reorder as data-driven transactions,
// table row/column actions, the callout definition, and the
// element-inventory completeness snapshot. The snapshot is
// deliberately literal: adding a PM node/mark or an action must
// fail here until the inventory (and this list) is updated on
// purpose, so extension points cannot scatter again.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHost, fakeHostRef } from "./fakeHost";
import {
  addListItemAfter,
  currentListItem,
  deleteListItem,
  listItemDropBoundary,
  moveListItem,
  moveListItemToBoundary,
  resolveListItem,
  turnInto,
  type BlockRef,
} from "../src/components/tiptap/blockops";
import {
  ELEMENTS,
  elementForType,
  elementsForBlock,
  turnIntoEntries,
} from "../src/components/tiptap/element-framework/registry";
import type { ElementContext } from "../src/components/tiptap/element-framework/definition";
import { listElement, LIST_CHILD_ACTION_IDS } from "../src/components/tiptap/elements/list";
import { tableElement, TABLE_CHILD_ACTION_IDS } from "../src/components/tiptap/elements/table";
import {
  ELEMENT_INVENTORY,
  inventoryMarkNames,
  inventoryNodeNames,
} from "../src/components/tiptap/element-framework/inventory";
import { topLevelBlocks } from "../src/components/tiptap/missing";
import { calloutElement } from "../src/components/tiptap/elements/callout";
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
      // Element actions park the caret via chain().focus()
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

/** Minimal element context for action-shape tests. */
function ctx(
  editor: Editor,
  block: BlockRef,
  extra: Partial<ElementContext> = {},
): ElementContext {
  return {
    editor,
    host: fakeHost(),
    block,
    blocks: [block],
    surface: "context",
    ...extra,
  };
}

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

describe("element definitions", () => {
  test("list actions match the declared ids, edges disabled", () => {
    const editor = fakeEditor("- a\n- b");
    const block = blocks(editor)[0];
    const actions = listElement.actions?.(
      ctx(editor, block, { atPos: itemAt(editor, "a").pos + 2 }),
    ) ?? [];
    // Not an ordered list: every other declared id is present,
    // in order.
    expect(actions.map((action) => action.id)).toEqual(
      LIST_CHILD_ACTION_IDS.filter((id) => id !== "list.ordered-start"),
    );
    expect(actions.find((a) => a.id === "list.move-item-up")?.disabled?.(ctx(editor, block))).toBe(true);
    expect(actions.find((a) => a.id === "list.move-item-down")?.disabled?.(ctx(editor, block))).toBe(false);
    // Running an element action is the data transaction itself.
    actions.find((a) => a.id === "list.move-item-down")?.run?.(ctx(editor, block));
    expect(md(editor)).toBe("- b\n- a");

    const ordered = fakeEditor("1. a\n2. b");
    const orderedActions =
      listElement.actions?.(ctx(ordered, blocks(ordered)[0])) ?? [];
    expect(orderedActions.map((action) => action.id)).toEqual([
      ...LIST_CHILD_ACTION_IDS,
    ]);
  });

  test("table actions: whole-table, row handle, column handle shapes", () => {
    const editor = fakeEditor("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
    const block = blocks(editor)[0];
    const whole = tableElement.actions?.(ctx(editor, block)) ?? [];
    expect(whole.map((action) => action.id)).toEqual(
      TABLE_CHILD_ACTION_IDS.filter(
        (id) => id !== "table.insert-row-above" && id !== "table.insert-column-left",
      ),
    );
    const align = whole.find((action) => action.id === "table.align-column");
    expect(align?.submenu?.(ctx(editor, block)).map((action) => action.id)).toEqual([
      "table.align-column-left",
      "table.align-column-center",
      "table.align-column-right",
    ]);
    // Move actions are real transactions on the grid.
    whole.find((action) => action.id === "table.move-row-down")?.run?.(ctx(editor, block));
    // Header row swapped down: row 1 becomes the header (cell types
    // converted by replaceTable), a/b become a body row.
    expect(md(editor).split("\n")[0]).toContain("1");
    expect(md(editor).split("\n")[2]).toContain("a");

    const rowHandle =
      tableElement.actions?.(
        ctx(editor, blocks(editor)[0], { axis: "row", index: 1 }),
      ) ?? [];
    expect(rowHandle.map((action) => action.id)).toEqual([
      "table.insert-row-above",
      "table.insert-row-below",
      "table.duplicate-row",
      "table.clear-row",
      "table.delete-row",
    ]);
    const colHandle =
      tableElement.actions?.(
        ctx(editor, blocks(editor)[0], { axis: "column", index: 0 }),
      ) ?? [];
    expect(colHandle.map((action) => action.id)).toEqual([
      "table.insert-column-left",
      "table.insert-column-right",
      "table.duplicate-column",
      "table.clear-column",
      "table.align-column",
      "table.delete-column",
    ]);
  });

  test("registration lookup covers callout, list and table node types", () => {
    expect(elementForType("callout")).toBe(calloutElement);
    expect(elementForType("list")).toBe(listElement);
    expect(elementForType("table")).toBe(tableElement);
    // The three list nodes match the one list element by block.
    const editor = fakeEditor("- a\n\n1. b\n\n- [ ] c");
    for (const block of blocks(editor)) {
      expect(elementsForBlock(ctx(editor, block))).toContain(listElement);
    }
    // One registration per element, no type claimed twice.
    const types = ELEMENTS.map((element) => element.type);
    expect(new Set(types).size).toBe(types.length);
  });
});

describe("callout element (self-written parsing exemplar)", () => {
  test("definition declares type, click, turn-into and slash metadata", () => {
    expect(calloutElement.type).toBe("callout");
    // Body/title edit in place; the icon opens the editor popover.
    expect(calloutElement.click).toBe("edit-first");
    expect(typeof calloutElement.editor).toBe("function");
    // Turn-into list entry is derived from the definition.
    const turnInto = turnIntoEntries().find((entry) => entry.id === "callout");
    expect(turnInto?.label.zh).toBe(calloutElement.turnInto?.[0].label.zh);
    expect(turnInto?.icon).toBe(calloutElement.turnInto?.[0].icon);
    // The slash catalogue is generated from definitions; this
    // pins lib/slash.ts to the declared slash spec.
    const slash = SLASH_ITEMS.find((item) => item.id === "callout");
    expect(slash?.group).toBe(calloutElement.slash?.[0].group);
    expect(slash?.zh).toBe(calloutElement.slash?.[0].label.zh);
    expect(slash?.descZh).toBe(calloutElement.slash?.[0].desc.zh);
    expect(slash?.kwEn).toBe(calloutElement.slash?.[0].kwEn);
  });

  test("actions set type / clear emoji as document transactions", () => {
    const editor = fakeEditor("> [!NOTE] Title\n> body");
    const block = blocks(editor)[0];
    expect(block.node.type.name).toBe("callout");
    const actions = calloutElement.actions?.(ctx(editor, block)) ?? [];
    expect(actions.map((action) => action.id)).toEqual(["callout.set-type"]);
    const setType = actions[0];
    expect(setType.submenu?.(ctx(editor, block)).find((a) => a.id === "callout.set-type-note")?.disabled?.(ctx(editor, block))).toBe(true);
    setType.submenu?.(ctx(editor, block)).find((a) => a.id === "callout.set-type-warning")?.run?.(ctx(editor, block));
    expect(md(editor)).toContain("[!warning]");

    const withEmoji = fakeEditor("> [!NOTE] 🔥 Title\n> body");
    const emojiBlock = blocks(withEmoji)[0];
    const emojiActions =
      calloutElement.actions?.(ctx(withEmoji, emojiBlock)) ?? [];
    expect(emojiActions.map((action) => action.id)).toEqual([
      "callout.set-type",
      "callout.clear-emoji",
    ]);
    emojiActions.find((a) => a.id === "callout.clear-emoji")?.run?.(ctx(withEmoji, emojiBlock));
    expect(md(withEmoji)).not.toContain("🔥");
  });

  test("turn-into entry converts a paragraph through blockops", () => {
    const editor = fakeEditor("hello");
    expect(turnIntoEntries().map((entry) => entry.id)).toContain("callout");
    const ok = turnInto(editor, blocks(editor)[0], "callout");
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
      "turn-into",
      "convert-to-page",
      "insert-below",
      "copy",
      "cut",
      "paste",
      "copy-markdown",
      "duplicate",
      "move-up",
      "move-down",
      "move-to",
      "source-edit",
      "delete",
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
      wikiLink: ["open", "edit"],
      tag: ["open", "edit"],
      wikiEmbed: [
        "image.caption",
        "image.replace",
        "image.download",
        "image.fullscreen",
        "image.reset-width",
      ],
      inlineMath: [],
      bold: ["mark.bold"],
      italic: ["mark.italic"],
      strike: ["mark.strike"],
      codeMark: ["mark.code"],
      highlight: ["mark.highlight"],
      link: ["open", "edit", "copy", "remove"],
    });
  });

  test("registered elements are inventoried with their action ids", () => {
    const actionIdsByType: Record<string, readonly string[]> = {
      callout: ["callout.set-type", "callout.clear-emoji"],
      list: [...LIST_CHILD_ACTION_IDS],
      table: [...TABLE_CHILD_ACTION_IDS],
    };
    // Variants share their base node's inventory entry.
    const inventoryIdByType: Record<string, string> = {
      mermaid: "codeBlock",
      toggleHeading: "heading",
    };
    for (const element of ELEMENTS) {
      const entry = ELEMENT_INVENTORY.find(
        (candidate) =>
          candidate.id === (inventoryIdByType[element.type] ?? element.type),
      );
      expect(entry).toBeDefined();
      for (const id of actionIdsByType[element.type] ?? []) {
        expect(entry?.actions).toContain(id);
      }
    }
  });
});
