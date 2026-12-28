// Mobile tap model: rendered blocks select on first tap and edit
// on second; desktop keeps its behaviour except block math, which
// is two-stage on every pointer (AFFiNE desktop and mobile alike).
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { NodeRangeSelection } from "@tiptap/extension-node-range";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  decideTap,
  isNodeSelected,
  selectRenderedNode,
  selectionSuppressesKeyboard,
  type TapKind,
} from "../src/components/tiptap/tapmodel";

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
  let state = EditorState.create({ schema, doc });
  const editor = {
    schema,
    markdown: manager,
    isDestroyed: false,
    isFocused: false,
    get state() {
      return state;
    },
    view: {
      dom: { setAttribute() {}, removeAttribute() {}, getAttribute: () => null, focus() {}, blur() {} },
      dispatch(tr: Transaction) {
        state = state.apply(tr);
      },
      focus() {},
    },
  };
  return editor as unknown as Editor & { state: EditorState };
}

describe("decideTap", () => {
  const kinds: TapKind[] = [
    "image", "math", "mermaid", "linkCard", "attachment", "noteEmbed", "mediaEmbed", "toc",
  ];
  test("touch: first tap selects, second tap edits, for every rendered kind", () => {
    for (const kind of kinds) {
      expect(decideTap(kind, false, true)).toBe("select");
      expect(decideTap(kind, true, true)).toBe("edit");
    }
  });
  test("desktop: unchanged except block math two-stage", () => {
    for (const kind of [...kinds, "divider" as TapKind]) {
      if (kind === "math") continue;
      expect(decideTap(kind, false, false)).toBe("default");
      expect(decideTap(kind, true, false)).toBe("default");
    }
    expect(decideTap("math", false, false)).toBe("select");
    expect(decideTap("math", true, false)).toBe("edit");
  });
  test("divider: first tap selects, second tap explicitly re-selects (no edit UI)", () => {
    expect(decideTap("divider", false, true)).toBe("select");
    expect(decideTap("divider", true, true)).toBe("reselect");
  });
});

describe("selectionSuppressesKeyboard", () => {
  test("rendered node selection and block range suppress; text does not", () => {
    const editor = fakeEditor("hello\n\n$$\nx^2\n$$\n\nworld");
    const { doc } = editor.state;
    let mathPos = -1;
    doc.forEach((child, offset) => {
      if (child.type.name === "blockMath") mathPos = offset;
    });
    expect(mathPos).toBeGreaterThan(0);
    expect(selectionSuppressesKeyboard(NodeSelection.create(doc, mathPos))).toBe(true);
    expect(selectionSuppressesKeyboard(TextSelection.create(doc, 1))).toBe(false);
    expect(
      selectionSuppressesKeyboard(NodeRangeSelection.create(doc, mathPos, mathPos + doc.nodeAt(mathPos)!.nodeSize, 0)),
    ).toBe(true);
  });
});

describe("selectRenderedNode", () => {
  test("makes a NodeSelection on the rendered node", () => {
    const editor = fakeEditor("hello\n\n---\n\nworld");
    const { doc } = editor.state;
    let hrPos = -1;
    doc.forEach((child, offset) => {
      if (child.type.name === "horizontalRule") hrPos = offset;
    });
    expect(hrPos).toBeGreaterThan(0);
    expect(selectRenderedNode(editor, hrPos)).toBe(true);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(isNodeSelected(editor, hrPos)).toBe(true);
    expect(selectionSuppressesKeyboard(editor.state.selection)).toBe(true);
  });
  test("refuses text blocks and bad positions", () => {
    const editor = fakeEditor("hello");
    expect(selectRenderedNode(editor, 0)).toBe(false);
    expect(selectRenderedNode(editor, null)).toBe(false);
    expect(selectRenderedNode(editor, 999)).toBe(false);
  });
});
