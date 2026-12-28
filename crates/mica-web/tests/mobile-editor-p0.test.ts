// Mobile editor P0s (2026-12-27 review): slash/completion menus must
// select on touch, and the mobile toolbar must carry inline format
// for selections that can hold marks (§5.1/§13). The tap itself is
// verified in headless Chromium; these pin the pure logic behind it:
// tap-vs-drag, pointerup/click dedupe, and the selection range rules
// shared by the desktop bubble and the mobile toolbar.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import {
  selectionAllowsInlineFormat,
  selectionHidesBlockHandle,
} from "../src/components/tiptap/menus";
import { NodeRangeSelection } from "@tiptap/extension-node-range";
import { isPointerTap, shouldRunSelect } from "../src/components/tiptap/official";

const hostRef = fakeHostRef();

const extensions = buildExtensions(hostRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

function stateWith(
  markdown: string,
  selection: (doc: PMNode) => TextSelection | NodeSelection | NodeRangeSelection,
) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  return EditorState.create({ schema, doc, selection: selection(doc) });
}

/** Position range of the first occurrence of `text` in the doc. */
function rangeOf(doc: PMNode, text: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && node.text?.includes(text)) {
      const offset = node.text.indexOf(text);
      found = { from: pos + offset, to: pos + offset + text.length };
      return false;
    }
    return true;
  });
  if (!found) throw new Error(`text not found: ${text}`);
  return found;
}

function nodePos(doc: PMNode, typeName: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === typeName) {
      found = pos;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`node not found: ${typeName}`);
  return found;
}

describe("pointer tap selection (slash/completion menus)", () => {
  test("a tap within a few px selects; a scroll drag does not", () => {
    expect(isPointerTap({ x: 100, y: 200 }, { x: 103, y: 205 })).toBe(true);
    expect(isPointerTap({ x: 100, y: 200 }, { x: 100, y: 260 })).toBe(false);
    expect(isPointerTap({ x: 100, y: 200 }, { x: 180, y: 200 })).toBe(false);
  });

  test("pointerup + trailing click run the command once", () => {
    const last = { key: "quote", time: 1000 };
    expect(shouldRunSelect(null, "quote", 1000)).toBe(true);
    // Compatibility click right after pointerup: deduped.
    expect(shouldRunSelect(last, "quote", 1010)).toBe(false);
    // A different item is never deduped.
    expect(shouldRunSelect(last, "table", 1010)).toBe(true);
    // Deliberate re-tap after the window (menu still open): allowed.
    expect(shouldRunSelect(last, "quote", 2000)).toBe(true);
  });
});

describe("selectionAllowsInlineFormat (§5.1 range rules)", () => {
  test("plain paragraph, heading, list item and table cell selections allow marks", () => {
    for (const [markdown, text] of [
      ["Hello brave world\n", "brave"],
      ["# Heading text here\n", "text"],
      ["- list item text\n", "item"],
      ["> quoted text here\n", "text"],
      ["| A | B |\n| --- | --- |\n| cell text | x |\n", "cell"],
    ] as const) {
      const state = stateWith(markdown, (doc) => {
        const { from, to } = rangeOf(doc, text);
        return TextSelection.create(doc, from, to);
      });
      expect(selectionAllowsInlineFormat(state)).toBe(true);
    }
  });

  test("code block selection gets no inline format", () => {
    const state = stateWith("```js\nconst answer = 42;\n```\n", (doc) => {
      const { from, to } = rangeOf(doc, "answer");
      return TextSelection.create(doc, from, to);
    });
    expect(selectionAllowsInlineFormat(state)).toBe(false);
  });

  test("empty, cross-block and atom (inline math) selections get no inline format", () => {
    const empty = stateWith("Hello world\n", (doc) => {
      const { from } = rangeOf(doc, "world");
      return TextSelection.create(doc, from, from);
    });
    expect(selectionAllowsInlineFormat(empty)).toBe(false);

    const crossBlock = stateWith("First para\n\nSecond para\n", (doc) => {
      const from = rangeOf(doc, "First").from;
      const to = rangeOf(doc, "Second").to;
      return TextSelection.create(doc, from, to);
    });
    expect(selectionAllowsInlineFormat(crossBlock)).toBe(false);

    const math = stateWith("Math $E = mc^2$ here\n", (doc) =>
      NodeSelection.create(doc, nodePos(doc, "inlineMath")),
    );
    expect(selectionAllowsInlineFormat(math)).toBe(false);
  });
});

describe("selectionHidesBlockHandle (bubble menu vs block handle)", () => {
  test("live text selection hides the handle, collapsed restores it", () => {
    const selected = stateWith("Hello brave world\n", (doc) => {
      const { from, to } = rangeOf(doc, "brave");
      return TextSelection.create(doc, from, to);
    });
    expect(selectionHidesBlockHandle(selected)).toBe(true);
    const collapsed = stateWith("Hello brave world\n", (doc) => {
      const { from } = rangeOf(doc, "brave");
      return TextSelection.create(doc, from, from);
    });
    expect(selectionHidesBlockHandle(collapsed)).toBe(false);
  });

  test("block-range and node selections keep the handle", () => {
    const blocks = stateWith("First para\n\nSecond para\n", (doc) =>
      NodeRangeSelection.create(doc, 0, doc.firstChild?.nodeSize ?? 0),
    );
    expect(selectionHidesBlockHandle(blocks)).toBe(false);
    // And the bubble menu must not appear for a block selection.
    expect(selectionAllowsInlineFormat(blocks)).toBe(false);
    const math = stateWith("Math $E = mc^2$ here\n", (doc) =>
      NodeSelection.create(doc, nodePos(doc, "inlineMath")),
    );
    expect(selectionHidesBlockHandle(math)).toBe(false);
  });
});
