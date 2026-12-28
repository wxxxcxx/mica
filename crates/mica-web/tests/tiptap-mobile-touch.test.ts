// Mobile touch drag (2026-12-27 review): the grip's pointer drag
// commits through moveBlockToBoundary. Boundary inside the dragged
// block is a no-op; boundaries elsewhere move exactly one block.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import { moveBlockToBoundary, type BlockRef } from "../src/components/tiptap/blockops";
import { topLevelBlocks } from "../src/components/tiptap/missing";

const hostRef = fakeHostRef();

const extensions = buildExtensions(hostRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc, plugins: [history()] });
  const editor = {
    schema,
    markdown: manager,
    get state() {
      return state;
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

const blocks = (editor: Editor): BlockRef[] => topLevelBlocks(editor.state.doc);
const texts = (editor: Editor) => blocks(editor).map((block) => block.node.textContent);

describe("moveBlockToBoundary (touch drag drop)", () => {
  test("moves a block down past two neighbours", () => {
    const editor = fakeEditor("a\n\nb\n\nc\n\nd");
    const [a, , , d] = blocks(editor);
    expect(moveBlockToBoundary(editor, a, d.pos + d.node.nodeSize)).toBe(true);
    expect(texts(editor)).toEqual(["b", "c", "d", "a"]);
  });

  test("moves a block up to the document start", () => {
    const editor = fakeEditor("a\n\nb\n\nc");
    const c = blocks(editor)[2];
    expect(moveBlockToBoundary(editor, c, 0)).toBe(true);
    expect(texts(editor)).toEqual(["c", "a", "b"]);
  });

  test("dropping on its own start/end is a no-op", () => {
    const editor = fakeEditor("a\n\nb\n\nc");
    const b = blocks(editor)[1];
    const before = editor.state.doc;
    expect(moveBlockToBoundary(editor, b, b.pos)).toBe(false);
    expect(moveBlockToBoundary(editor, b, b.pos + b.node.nodeSize)).toBe(false);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(texts(editor)).toEqual(["a", "b", "c"]);
  });

  test("adjacent swap down and up", () => {
    const editor = fakeEditor("a\n\nb\n\nc");
    const [a, b] = blocks(editor);
    expect(moveBlockToBoundary(editor, a, b.pos + b.node.nodeSize)).toBe(true);
    expect(texts(editor)).toEqual(["b", "a", "c"]);
    const moved = blocks(editor)[1];
    expect(moveBlockToBoundary(editor, moved, 0)).toBe(true);
    expect(texts(editor)).toEqual(["a", "b", "c"]);
  });
});
