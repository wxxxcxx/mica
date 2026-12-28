// P2 paste-link + surround (2026-12-28): a single URL pasted over a
// text selection links the selection instead of replacing it, and
// typing an opening bracket/quote/backtick over a selection wraps it
// (`[[选中]]` converts to a wiki link). Code contexts never trigger.
import { describe, expect, test } from "bun:test";
import { getSchema, type Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/build";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { insertPaste, singlePastedUrl } from "../src/components/tiptap/paste";
import { surroundTransaction } from "../src/components/tiptap/surround";

const ctxRef = {
  current: {
    lang: "zh",
    notePath: "当前.md",
    templates: [],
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
  lang: "zh",
  prefs: { spellcheck: false, wikiComplete: true },
  notePath: "当前.md",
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

const paragraph = (content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

function stateOf(docJson: JSONContent, from: number, to = from) {
  const doc = schema.nodeFromJSON(docJson);
  return EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, from, to),
  });
}

const md = (state: EditorState) =>
  manager.serialize(state.doc.toJSON()).replace(/\n+$/, "");

function fakeEditor(docJson: JSONContent, from: number, to = from) {
  const state = stateOf(docJson, from, to);
  const dispatched: Transaction[] = [];
  const inserted: unknown[] = [];
  const chain: Record<string, unknown> = {};
  chain.focus = () => chain;
  chain.insertContent = (content: unknown) => {
    inserted.push(content);
    return chain;
  };
  chain.run = () => true;
  const editor = {
    state,
    schema,
    markdown: manager,
    isDestroyed: false,
    chain: () => chain,
    view: {
      dispatch: (tr: Transaction) => dispatched.push(tr),
      focus: () => undefined,
    },
  } as unknown as Editor;
  return { editor, state, dispatched, inserted };
}

// ---------------------------------------------------------- URL paste

describe("singlePastedUrl", () => {
  test("accepts one URL, rejects prose and unsafe schemes", () => {
    expect(singlePastedUrl("https://example.com/a?b=1")).toBe(
      "https://example.com/a?b=1",
    );
    expect(singlePastedUrl("  http://example.com  ")).toBe("http://example.com");
    expect(singlePastedUrl("www.example.com/x")).toBe("https://www.example.com/x");
    expect(singlePastedUrl("<https://example.com>")).toBe("https://example.com");
    expect(singlePastedUrl("mailto:a@example.com")).toBe("mailto:a@example.com");
    expect(singlePastedUrl("看 https://example.com 一下")).toBeNull();
    expect(singlePastedUrl("https://example.com\nhttps://other.com")).toBeNull();
    expect(singlePastedUrl("javascript:alert(1)")).toBeNull();
    expect(singlePastedUrl("example.com")).toBeNull();
    expect(singlePastedUrl("[x](https://example.com)")).toBeNull();
    expect(singlePastedUrl("")).toBeNull();
  });
});

describe("paste URL over selection", () => {
  test("keeps the selected text and adds the link mark", () => {
    const doc = { type: "doc", content: [paragraph([text("见文档说明")])] };
    const { editor, state, dispatched } = fakeEditor(doc, 2, 4); // 文档
    expect(insertPaste(editor, "https://example.com/docs")).toBe(true);
    const next = state.apply(dispatched[0]);
    expect(md(next)).toBe("见[文档](https://example.com/docs)说明");
    // Selection stays on the linked text.
    expect([next.selection.from, next.selection.to]).toEqual([2, 4]);
  });

  test("HTML flavour of a copied link does not shadow it", () => {
    const doc = { type: "doc", content: [paragraph([text("文档")])] };
    const { editor, state, dispatched, inserted } = fakeEditor(doc, 1, 3);
    const html = '<a href="https://example.com">example.com</a>';
    expect(insertPaste(editor, "https://example.com", html)).toBe(true);
    expect(inserted).toEqual([]);
    expect(md(state.apply(dispatched[0]))).toBe("[文档](https://example.com)");
  });

  test("re-pasting a URL replaces the existing href", () => {
    const doc = {
      type: "doc",
      content: [
        paragraph([
          text("文档", [{ type: "link", attrs: { href: "https://old.example.com" } }]),
        ]),
      ],
    };
    const { editor, state, dispatched } = fakeEditor(doc, 1, 3);
    expect(insertPaste(editor, "https://new.example.com")).toBe(true);
    expect(md(state.apply(dispatched[0]))).toBe("[文档](https://new.example.com)");
  });

  test("collapsed caret keeps the existing paste path (no link-the-caret)", () => {
    const doc = { type: "doc", content: [paragraph([text("前")])] };
    const { editor, dispatched } = fakeEditor(doc, 2);
    // Ordinary plain text: falls through to ProseMirror's default.
    expect(insertPaste(editor, "https://example.com")).toBe(false);
    expect(dispatched).toEqual([]);
  });

  test("code block and inline code paste the URL literally", () => {
    const codeDoc = {
      type: "doc",
      content: [{ type: "codeBlock", content: [text("x = 1")] }],
    };
    const code = fakeEditor(codeDoc, 1, 6);
    expect(insertPaste(code.editor, "https://example.com")).toBe(true);
    expect(code.state.apply(code.dispatched[0]).doc.textContent).toBe(
      "https://example.com",
    );

    const inlineDoc = {
      type: "doc",
      content: [paragraph([text("code", [{ type: "code" }])])],
    };
    const inline = fakeEditor(inlineDoc, 1, 5);
    expect(insertPaste(inline.editor, "https://example.com")).toBe(true);
    const next = inline.state.apply(inline.dispatched[0]);
    expect(next.doc.textContent).toBe("https://example.com");
    expect(md(next)).not.toContain("](");
  });

  test("cross-block and atom selections do not link", () => {
    const twoBlocks = {
      type: "doc",
      content: [paragraph([text("甲")]), paragraph([text("乙")])],
    };
    const cross = fakeEditor(twoBlocks, 1, 5);
    expect(insertPaste(cross.editor, "https://example.com")).toBe(false);
    expect(cross.dispatched).toEqual([]);

    const atomDoc = {
      type: "doc",
      content: [
        paragraph([
          text("见"),
          { type: "wikiLink", attrs: { target: "笔记", heading: null, alias: null } },
        ]),
      ],
    };
    const atom = fakeEditor(atomDoc, 1, 3);
    expect(insertPaste(atom.editor, "https://example.com")).toBe(false);
    expect(atom.dispatched).toEqual([]);
  });

  test("non-URL paste over a selection is unchanged", () => {
    const doc = { type: "doc", content: [paragraph([text("文档")])] };
    const { editor, dispatched } = fakeEditor(doc, 1, 3);
    expect(insertPaste(editor, "普通文字")).toBe(false);
    expect(dispatched).toEqual([]);
  });
});

// -------------------------------------------------------------- surround

describe("surround on type", () => {
  const wrap = (docJson: JSONContent, from: number, to: number, ch: string) => {
    const state = stateOf(docJson, from, to);
    const tr = surroundTransaction(state, ch);
    return tr ? state.apply(tr) : null;
  };

  test("brackets, quotes and backtick wrap, selection stays inner", () => {
    const doc = { type: "doc", content: [paragraph([text("见文档说明")])] };
    for (const [ch, expected] of [
      ["(", "见(文档)说明"],
      ["[", "见\\[文档\\]说明"],
      ["{", "见{文档}说明"],
      ['"', '见"文档"说明'],
      ["'", "见'文档'说明"],
      ["`", "见`文档`说明"],
      ["（", "见（文档）说明"],
      ["《", "见《文档》说明"],
      ["“", "见“文档”说明"],
      ["「", "见「文档」说明"],
    ] as const) {
      const next = wrap(doc, 2, 4, ch);
      expect(next && md(next)).toBe(expected);
      // Backtick becomes a code mark in place; pairs shift the range.
      expect(next && [next.selection.from, next.selection.to]).toEqual(
        ch === "`" ? [2, 4] : [3, 5],
      );
    }
  });

  test("typing [ twice converts the selection to a wiki link", () => {
    const doc = { type: "doc", content: [paragraph([text("见笔记页")])] };
    const once = wrap(doc, 2, 4, "[");
    expect(once && md(once)).toBe("见\\[笔记\\]页");
    const twice =
      once && surroundTransaction(once, "[") && once.apply(surroundTransaction(once, "[")!);
    expect(twice && md(twice)).toBe("见[[笔记]]页");
    // Caret lands after the link node.
    expect(twice && twice.selection.empty).toBe(true);
    expect(twice && twice.selection.from).toBe(3);
  });

  test("invalid wiki target wraps literally instead of converting", () => {
    const doc = { type: "doc", content: [paragraph([text("[a|b]")])] };
    const next = wrap(doc, 2, 5, "["); // selects a|b inside existing []
    expect(next && next.doc.textContent).toBe("[[a|b]]");
    expect(next && next.doc.firstChild?.firstChild?.type.name).toBe("text");
  });

  test("pair does not inherit the selection's marks", () => {
    const doc = {
      type: "doc",
      content: [
        paragraph([
          text("文档", [{ type: "link", attrs: { href: "https://example.com" } }]),
        ]),
      ],
    };
    const next = wrap(doc, 1, 3, "(");
    expect(next && md(next)).toBe("([文档](https://example.com))");
  });

  test("collapsed caret, closing chars and ordinary typing fall through", () => {
    const doc = { type: "doc", content: [paragraph([text("文档")])] };
    expect(wrap(doc, 2, 2, "(")).toBeNull();
    expect(wrap(doc, 1, 3, ")")).toBeNull();
    expect(wrap(doc, 1, 3, "x")).toBeNull();
  });

  test("code block and inline code never wrap", () => {
    const codeDoc = {
      type: "doc",
      content: [{ type: "codeBlock", content: [text("x = 1")] }],
    };
    expect(wrap(codeDoc, 1, 6, "(")).toBeNull();

    const inlineDoc = {
      type: "doc",
      content: [paragraph([text("code", [{ type: "code" }])])],
    };
    expect(wrap(inlineDoc, 1, 5, "(")).toBeNull();
    expect(wrap(inlineDoc, 1, 5, "`")).toBeNull();
  });

  test("backtick inside the selection does not code-wrap", () => {
    const doc = { type: "doc", content: [paragraph([text("a`b")])] };
    expect(wrap(doc, 1, 4, "`")).toBeNull();
    expect(wrap(doc, 1, 4, "(")).not.toBeNull();
  });

  test("cross-block selection falls through", () => {
    const doc = {
      type: "doc",
      content: [paragraph([text("甲")]), paragraph([text("乙")])],
    };
    expect(wrap(doc, 1, 5, "(")).toBeNull();
  });
});
