// Block selection as a first-class state (AFFiNE interaction spec
// §1/§3): two-stage Escape, Enter split by block kind, arrow stepping
// across top-level blocks, Shift+Arrow range extension, and
// Delete/duplicate on the selected range. Pure-logic tests over a
// real schema/doc with a DOM-free editor stand-in (same pattern as
// tiptap-p1-interact.test.ts).
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import type { BlockRef } from "../src/components/tiptap/blockops";
import {
  blockSelectionEnterKind,
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  enterBlockSelection,
  escapeBlockSelection,
  selectBlockRange,
  selectedBlocks,
  setBlockRangeSelection,
  shiftBlockRangeSelection,
  stepBlockSelection,
} from "../src/components/tiptap/selection";
import { topLevelBlocks } from "../src/components/tiptap/missing";

const ctxRef = {
  current: {
    lang: "en",
    allNotes: [],
    attachments: [],
    onWiki: () => undefined,
    onOpenTag: () => undefined,
    isWikiResolved: () => true,
    wikiComplete: true,
    uploadFiles: async () => [],
    onToast: () => undefined,
    loadNotePreview: async () => null,
  },
} as unknown as CtxRef;

const props = {
  lang: "en",
  prefs: { spellcheck: false, wikiComplete: true },
  notePath: "test.md",
  value: "",
  allNotes: [],
  attachments: [],
  onChange: () => undefined,
  onWiki: () => undefined,
  onOpenTag: () => undefined,
  isWikiResolved: () => true,
  uploadFiles: async () => [],
  onToast: () => undefined,
} as unknown as TiptapEditorProps;

const extensions = buildExtensions(props, ctxRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc, plugins: [history()] });
  const view = {
    blurred: false,
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
    focus() {
      view.blurred = false;
    },
    dom: {
      blur() {
        view.blurred = true;
      },
    },
  };
  const editor = {
    schema,
    markdown: manager,
    get state() {
      return state;
    },
    view,
  };
  return editor as unknown as Editor & { state: EditorState; view: typeof view };
}

const md = (editor: Editor) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");
const blocks = (editor: Editor): BlockRef[] => topLevelBlocks(editor.state.doc);
const selectedTexts = (editor: Editor) =>
  selectedBlocks(editor).map((block) => block.node.textContent);
const isBlockSelection = (editor: Editor) =>
  isNodeRangeSelection(editor.state.selection);

function setCaret(editor: Editor, pos: number) {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)),
  );
}

function textEnd(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text === text) {
      found = pos + text.length;
    }
    return found < 0;
  });
  if (found < 0) throw new Error(`text not found: ${text}`);
  return found;
}

describe("two-stage Escape", () => {
  test("caret -> block selection -> cleared and blurred", () => {
    const editor = fakeEditor("alpha\n\nbeta");
    setCaret(editor, 3);
    expect(escapeBlockSelection(editor)).toBe(true);
    expect(isBlockSelection(editor)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["alpha"]);

    expect(escapeBlockSelection(editor)).toBe(true);
    expect(isBlockSelection(editor)).toBe(false);
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.view.blurred).toBe(true);
    // Document untouched by either stage.
    expect(md(editor)).toBe("alpha\n\nbeta");
  });

  test("text range selects its block; multi-block range clears in one Escape", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    const [a, b] = blocks(editor);
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, a.pos + 1, a.pos + 4),
      ),
    );
    escapeBlockSelection(editor);
    expect(selectedTexts(editor)).toEqual(["alpha"]);

    setBlockRangeSelection(editor, a.pos, b.pos + b.node.nodeSize);
    expect(selectedTexts(editor)).toEqual(["alpha", "beta"]);
    escapeBlockSelection(editor);
    expect(isBlockSelection(editor)).toBe(false);
    expect(editor.view.blurred).toBe(true);
  });

  test("Escape inside a nested list selects the whole list block", () => {
    const editor = fakeEditor("- one\n  - nested\n- two\n\nafter");
    setCaret(editor, textEnd(editor, "nested"));
    escapeBlockSelection(editor);
    expect(selectedBlocks(editor).length).toBe(1);
    expect(selectedBlocks(editor)[0].node.type.name).toBe("bulletList");
  });
});

describe("Enter split by block kind", () => {
  const textCases: [string, string, string][] = [
    ["paragraph", "alpha\n\nbeta", "alpha"],
    ["heading", "# Title\n\nbeta", "Title"],
    ["list", "- one\n- two\n\nbeta", "two"],
    ["quote", "> quoted\n\nbeta", "quoted"],
    ["callout", "> [!NOTE]\n> body\n\nbeta", "body"],
    ["code", "```js\nconst x = 1;\n```\n\nbeta", "const x = 1;"],
  ];
  for (const [name, src, lastText] of textCases) {
    test(`${name}: caret lands at the end of its text, no new block`, () => {
      const editor = fakeEditor(src);
      const before = blocks(editor).length;
      selectBlockRange(editor, blocks(editor)[0]);
      expect(blockSelectionEnterKind(blocks(editor)[0].node)).toBe("text");
      expect(enterBlockSelection(editor)).toBe(true);
      expect(isBlockSelection(editor)).toBe(false);
      expect(editor.state.selection.from).toBe(textEnd(editor, lastText));
      expect(blocks(editor).length).toBe(before);
    });
  }

  const mediaCases: [string, string][] = [
    ["image-only paragraph", "![alt](a.png)\n\nbeta"],
    ["divider", "alpha\n\n---\n\nbeta"],
    ["table", "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nbeta"],
    ["mermaid", "```mermaid\ngraph TD\n```\n\nbeta"],
    ["block math", "$$\nx^2\n$$\n\nbeta"],
  ];
  for (const [name, src] of mediaCases) {
    test(`${name}: Enter opens a fresh paragraph below`, () => {
      const editor = fakeEditor(src);
      const targetIndex = name === "divider" ? 1 : 0;
      const target = blocks(editor)[targetIndex];
      const before = blocks(editor).length;
      selectBlockRange(editor, target);
      expect(blockSelectionEnterKind(target.node)).toBe("new-paragraph");
      expect(enterBlockSelection(editor)).toBe(true);
      expect(blocks(editor).length).toBe(before + 1);
      const inserted = blocks(editor)[targetIndex + 1];
      expect(inserted.node.type.name).toBe("paragraph");
      expect(inserted.node.content.size).toBe(0);
      expect(editor.state.selection.from).toBe(inserted.pos + 1);
      expect(isBlockSelection(editor)).toBe(false);
    });
  }

  test("multi-block Enter acts on the last selected block", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    const [a, b] = blocks(editor);
    setBlockRangeSelection(editor, a.pos, b.pos + b.node.nodeSize);
    enterBlockSelection(editor);
    expect(editor.state.selection.from).toBe(textEnd(editor, "beta"));
    expect(blocks(editor).length).toBe(3);
  });
});

describe("arrow stepping and Shift extension", () => {
  test("single selection steps across blocks and stays at the edges", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    selectBlockRange(editor, blocks(editor)[0]);
    expect(stepBlockSelection(editor, -1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["alpha"]);
    expect(stepBlockSelection(editor, 1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["beta"]);
    expect(stepBlockSelection(editor, 1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["gamma"]);
    expect(stepBlockSelection(editor, 1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["gamma"]);
    expect(stepBlockSelection(editor, -1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["beta"]);
  });

  test("multi-block range collapses to the block beyond the range", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma\n\ndelta");
    const [, b, c] = blocks(editor);
    setBlockRangeSelection(editor, b.pos, c.pos + c.node.nodeSize);
    expect(stepBlockSelection(editor, 1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["delta"]);
    setBlockRangeSelection(editor, b.pos, c.pos + c.node.nodeSize);
    expect(stepBlockSelection(editor, -1)).toBe(true);
    expect(selectedTexts(editor)).toEqual(["alpha"]);
  });

  test("Shift+Arrow extends and shrinks around the anchor", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    selectBlockRange(editor, blocks(editor)[1]);
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["beta", "gamma"]);
    shiftBlockRangeSelection(editor, -1);
    expect(selectedTexts(editor)).toEqual(["beta"]);
    shiftBlockRangeSelection(editor, -1);
    expect(selectedTexts(editor)).toEqual(["alpha", "beta"]);
  });

  test("arrows do nothing without a block selection", () => {
    const editor = fakeEditor("alpha\n\nbeta");
    setCaret(editor, 2);
    expect(stepBlockSelection(editor, 1)).toBe(false);
    expect(editor.state.selection.from).toBe(2);
  });
});

describe("delete and duplicate on the selection", () => {
  test("Delete removes the selected blocks only", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    const [, b] = blocks(editor);
    selectBlockRange(editor, b);
    expect(deleteSelectedBlocks(editor)).toBe(true);
    expect(md(editor)).toBe("alpha\n\ngamma");
  });

  test("deleting every block leaves one empty paragraph", () => {
    const editor = fakeEditor("alpha\n\nbeta");
    setBlockRangeSelection(editor, 0, editor.state.doc.content.size);
    expect(deleteSelectedBlocks(editor)).toBe(true);
    expect(blocks(editor).length).toBe(1);
    expect(blocks(editor)[0].node.type.name).toBe("paragraph");
    expect(blocks(editor)[0].node.content.size).toBe(0);
  });

  test("duplicate copies the range below and selects the copy", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    const [a, b] = blocks(editor);
    setBlockRangeSelection(editor, a.pos, b.pos + b.node.nodeSize);
    expect(duplicateSelectedBlocks(editor)).toBe(true);
    expect(md(editor)).toBe("alpha\n\nbeta\n\nalpha\n\nbeta\n\ngamma");
    expect(selectedTexts(editor)).toEqual(["alpha", "beta"]);
  });
});
