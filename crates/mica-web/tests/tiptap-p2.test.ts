// P2 editor regressions (2026-12-27 review): slash ranking, bare
// filename asset resolution, blank-line round-trip stability, CJK
// inline math, ordered-list start 0, numeric captions, blockAt
// boundaries / duplicate-block revalidation, atom Enter, link
// safety, debounce, and wikilink trim normalisation.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import {
  EditorState,
  NodeSelection,
  TextSelection,
  type Plugin,
  type Transaction,
} from "@tiptap/pm/state";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import {
  INLINE_MATH_INPUT_RE,
  isInlineMathLatex,
  parseWikiEmbedAlias,
  scanTagDecorations,
  wikiEmbedAliasParts,
  type CtxRef,
} from "../src/components/tiptap/extensions";
import {
  blockAt,
  clampOrderedStart,
  revalidateBlock,
  type BlockRef,
} from "../src/components/tiptap/blockops";
import { handleNodeSelectionEnter } from "../src/components/tiptap/keymap";
import {
  makeMermaidGuard,
  registerMermaidPreview,
} from "../src/components/tiptap/codeview";
import { topLevelBlocks } from "../src/components/tiptap/missing";
import { filterSlashItems } from "../src/lib/slash";
import { normalizeAssetTarget, resolveAssetPath } from "../src/lib/assetResolve";
import { normalizeLinkHref } from "../src/lib/linkSafety";
import { createDebounced } from "../src/lib/debounce";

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

const roundTrip = (markdown: string) =>
  manager.serialize(manager.parse(markdown)).replace(/\n+$/, "");

function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc });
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

// ------------------------------------------------------------------ P2-1
describe("slash ranking", () => {
  test("/tab puts Table first, not Quote", () => {
    expect(filterSlashItems("tab", "en")[0]?.id).toBe("table");
    expect(filterSlashItems("table", "en")[0]?.id).toBe("table");
  });

  test("empty query keeps catalogue group order", () => {
    const items = filterSlashItems("", "en");
    expect(items[0]?.group).toBe("basic");
    const groups = items.map((item) => item.group);
    expect(groups.indexOf("insert")).toBeGreaterThan(groups.lastIndexOf("basic"));
  });

  test("exact title match wins", () => {
    expect(filterSlashItems("quote", "en")[0]?.id).toBe("quote");
  });
});

// ------------------------------------------------------------------ P2-2
describe("bare filename asset resolution", () => {
  const known = [
    "Assets/pic.png",
    "notes/deep/pic.png",
    "notes/pic.png",
    "other/sub/pic.png",
    "images/logo.svg",
  ];

  test("exact vault path wins", () => {
    expect(resolveAssetPath("Assets/pic.png", "notes/a.md", known)).toBe("Assets/pic.png");
  });

  test("same directory first, then nearest", () => {
    expect(resolveAssetPath("pic.png", "notes/a.md", known)).toBe("notes/pic.png");
    expect(resolveAssetPath("pic.png", "notes/deep/a.md", known)).toBe("notes/deep/pic.png");
    expect(resolveAssetPath("pic.png", "elsewhere/a.md", known)).toBe("Assets/pic.png");
  });

  test("partial path matches by suffix, never by basename guess", () => {
    expect(resolveAssetPath("sub/pic.png", "a.md", known)).toBe("other/sub/pic.png");
    expect(resolveAssetPath("missing/pic.png", "a.md", known)).toBeNull();
  });

  test("case-insensitive and unknown names", () => {
    expect(resolveAssetPath("PIC.PNG", "notes/a.md", known)).toBe("notes/pic.png");
    expect(resolveAssetPath("nope.png", "a.md", known)).toBeNull();
  });

  test("relative targets normalise against the note", () => {
    expect(normalizeAssetTarget("./pic.png", "notes/a.md")).toBe("notes/pic.png");
    expect(normalizeAssetTarget("../Assets/pic.png", "notes/a.md")).toBe("Assets/pic.png");
    expect(normalizeAssetTarget("pic.png", "notes/a.md")).toBe("pic.png");
  });
});

// ------------------------------------------------------------------ P2-3
describe("blank-line round-trip stability", () => {
  const cases = [
    "a\n\n\nb",
    "a\n\n\n\nb",
    "a\n\n\n\n\n\nb",
    "\n\na",
    "a\n\n\n\n",
    "- [ ] x\n\n\n\na",
    "a\n\n\n\n- [ ] x",
    "1. x\n\n\n\n- [ ] x",
    "- a\n\n\n- b",
    "- x\n\n\n\n\n- x",
    "| a |\n| --- |\n| 1 |\n\n\n| b |\n| --- |\n| 2 |",
    "# H\n\n\n\nx",
  ];

  test("converges after at most one save and never grows", () => {
    for (const source of cases) {
      const once = roundTrip(source);
      const twice = roundTrip(once);
      expect(twice).toBe(once);
      expect(once).not.toContain("&nbsp;");
    }
  });

  test("adjacent tables do not gain a blank line per save", () => {
    const source = "| a |\n| --- |\n| 1 |\n\n| b |\n| --- |\n| 2 |";
    const once = roundTrip(source);
    expect(once).toContain("|\n\n|");
    expect(roundTrip(once)).toBe(once);
  });
});

// ------------------------------------------------------------------ P2-6
describe("inline math CJK input rule", () => {
  test("CJK text and punctuation may touch the opening $", () => {
    expect(INLINE_MATH_INPUT_RE.exec("公式$x^2$")?.[1]).toBe("x^2");
    expect(INLINE_MATH_INPUT_RE.exec("如下：$x$")?.[1]).toBe("x");
    expect(INLINE_MATH_INPUT_RE.exec(" $x$")?.[1]).toBe("x");
    expect(INLINE_MATH_INPUT_RE.exec("$x$")?.[1]).toBe("x");
  });

  test("ASCII word characters still block", () => {
    expect(INLINE_MATH_INPUT_RE.exec("a$b$c")).toBeNull();
  });

  test("prices are not formulas", () => {
    expect(isInlineMathLatex("5")).toBe(false);
    expect(isInlineMathLatex("5和")).toBe(false);
    expect(isInlineMathLatex("x^2")).toBe(true);
    expect(isInlineMathLatex("\\text{中文}")).toBe(true);
  });
});

// ------------------------------------------------------------------ P2-7
describe("ordered list start 0", () => {
  test("round-trips", () => {
    expect(roundTrip("0. zero\n1. one")).toBe("0. zero\n1. one");
    expect(roundTrip("0. zero\n0. also")).toBe("0. zero\n1. also");
  });

  test("clamp allows 0", () => {
    expect(clampOrderedStart(0)).toBe(0);
    expect(clampOrderedStart(-3)).toBe(0);
    expect(clampOrderedStart(Number.NaN)).toBe(1);
    expect(clampOrderedStart(100000)).toBe(9999);
  });
});

// ------------------------------------------------------------------ P2-8
describe("numeric caption vs width", () => {
  test("alias parsing", () => {
    expect(parseWikiEmbedAlias(["400"])).toEqual({ caption: "", width: 400, height: null });
    expect(parseWikiEmbedAlias(["图注", "400"])).toEqual({
      caption: "图注",
      width: 400,
      height: null,
    });
    expect(parseWikiEmbedAlias(["2024", ""])).toEqual({
      caption: "2024",
      width: null,
      height: null,
    });
    expect(parseWikiEmbedAlias(["400x300"])).toEqual({
      caption: "",
      width: 400,
      height: 300,
    });
  });

  test("pure numeric caption renders with the terminator", () => {
    expect(wikiEmbedAliasParts("2024", null, null)).toEqual(["2024", ""]);
    expect(wikiEmbedAliasParts("图注", 400, null)).toEqual(["图注", "400"]);
    expect(roundTrip("![[pic.png|2024|]]")).toBe("![[pic.png|2024|]]");
    expect(roundTrip("![[pic.png|400]]")).toBe("![[pic.png|400]]");
    expect(roundTrip("![[pic.png|图注|400]]")).toBe("![[pic.png|图注|400]]");
    expect(roundTrip("![[pic.png|400x300]]")).toBe("![[pic.png|400x300]]");
  });
});

// ------------------------------------------------------------------ P2-9
describe("blockAt boundaries and duplicate revalidation", () => {
  test("seam belongs to the block above by default", () => {
    const editor = fakeEditor("a\n\nb");
    const seam = blocks(editor)[1].pos;
    expect(blockAt(editor, seam)?.node.textContent).toBe("a");
    expect(blockAt(editor, seam, "after")?.node.textContent).toBe("b");
    expect(blockAt(editor, 0)?.node.textContent).toBe("a");
  });

  test("duplicate blocks revalidate by neighbour context", () => {
    const editor = fakeEditor("x\n\nsame\n\ny\n\nsame\n\nz");
    const second = blockAt(editor, blocks(editor)[3].pos, "after");
    expect(second?.node.textContent).toBe("same");
    const found = revalidateBlock(editor, second as BlockRef);
    expect(found?.pos).toBe(blocks(editor)[3].pos);
  });

  test("edited original is not mistaken for its duplicate", () => {
    const before = fakeEditor("x\n\nsame\n\ny\n\nsame\n\nz");
    const captured = blockAt(before, blocks(before)[1].pos, "after") as BlockRef;
    // The captured block was edited away; the other "same" has
    // different neighbours and must not be adopted.
    const after = fakeEditor("x\n\nchanged\n\ny\n\nsame\n\nz");
    expect(revalidateBlock(after, captured)).toBeNull();
  });
});

// ----------------------------------------------------------------- P2-10
describe("Enter on atoms", () => {
  const selectNode = (editor: Editor & { state: EditorState }, type: string) => {
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (pos < 0 && node.type.name === type) pos = at;
      return pos < 0;
    });
    expect(pos).toBeGreaterThanOrEqual(0);
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
    );
  };

  test("block atom opens a paragraph below", () => {
    const editor = fakeEditor("[[toc]]");
    selectNode(editor, "tocBlock");
    expect(handleNodeSelectionEnter(editor)).toBe(true);
    expect(blocks(editor).map((block) => block.node.type.name)).toEqual([
      "tocBlock",
      "paragraph",
    ]);
  });

  test("inline atom moves the caret past it", () => {
    const editor = fakeEditor("a [[note]] b");
    selectNode(editor, "wikiLink");
    expect(handleNodeSelectionEnter(editor)).toBe(true);
    expect(editor.state.selection.empty).toBe(true);
  });

  test("horizontal rule does not throw", () => {
    const editor = fakeEditor("a\n\n---\n\nb");
    selectNode(editor, "horizontalRule");
    expect(handleNodeSelectionEnter(editor)).toBe(true);
  });

  // fakeEditor has no plugins, so the Mermaid guard's
  // appendTransaction never runs there; this variant installs it.
  const guardedEditor = (markdown: string) => {
    const doc = schema.nodeFromJSON(manager.parse(markdown));
    const plugins =
      (
        makeMermaidGuard().config.addProseMirrorPlugins as
          | (() => Plugin[])
          | undefined
      )?.() ?? [];
    let state = EditorState.create({ schema, doc, plugins });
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
  };

  test("Enter on a Mermaid preview enters source via enterSource", () => {
    const editor = guardedEditor("```mermaid\ngraph TD\n```\n\nbeta");
    selectNode(editor, "codeBlock");
    const { from: pos, node } = editor.state.selection as NodeSelection;
    let entered = false;
    let unregister = () => undefined;
    // Mimic the NodeView's enterSource: unregister from the guard
    // before placing the caret at the end of the source.
    unregister = registerMermaidPreview(node, () => {
      entered = true;
      unregister();
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, pos + 1 + node.textContent.length),
        ),
      );
    });
    try {
      expect(handleNodeSelectionEnter(editor)).toBe(true);
      expect(entered).toBe(true);
      // The guard must not bounce this explicit entry back.
      expect(editor.state.selection instanceof TextSelection).toBe(true);
      expect(editor.state.selection.from).toBe(pos + 1 + node.textContent.length);
    } finally {
      unregister();
    }
  });

  test("guard still bounces a stray caret out of a Mermaid preview", () => {
    const editor = guardedEditor("```mermaid\ngraph TD\n```\n\nbeta");
    selectNode(editor, "codeBlock");
    const { from: pos, node } = editor.state.selection as NodeSelection;
    let entered = false;
    const unregister = registerMermaidPreview(node, () => {
      entered = true;
    });
    try {
      // Ordinary caret movement into the hidden source (no explicit
      // enter) is bounced back to the NodeSelection.
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 1)),
      );
      expect(entered).toBe(false);
      expect(editor.state.selection instanceof NodeSelection).toBe(true);
      expect(editor.state.selection.from).toBe(pos);
    } finally {
      unregister();
    }
  });

  test("Enter on a Mermaid block already in source mode takes the caret inside", () => {
    const editor = guardedEditor("```mermaid\ngraph TD\n```\n\nbeta");
    selectNode(editor, "codeBlock");
    const pos = editor.state.selection.from;
    expect(handleNodeSelectionEnter(editor)).toBe(true);
    expect(editor.state.selection instanceof TextSelection).toBe(true);
    expect(editor.state.selection.from).toBe(pos + 1);
  });

  test("Enter on block math opens a paragraph below (block atom)", () => {
    const editor = fakeEditor("$$E = mc^2$$\n\nbeta");
    selectNode(editor, "blockMath");
    expect(handleNodeSelectionEnter(editor)).toBe(true);
    expect(blocks(editor).map((block) => block.node.type.name)).toEqual([
      "blockMath",
      "paragraph",
      "paragraph",
    ]);
    expect(editor.state.selection instanceof TextSelection).toBe(true);
  });
});

// ----------------------------------------------------------------- P2-13
describe("link safety", () => {
  test("dangerous schemes are rejected, including obfuscated ones", () => {
    expect(normalizeLinkHref("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkHref(" java\tscript:alert(1)")).toBeNull();
    expect(normalizeLinkHref("data:text/html,<b>x</b>")).toBeNull();
    expect(normalizeLinkHref("vbscript:x")).toBeNull();
  });

  test("safe links pass, bare domains gain https", () => {
    expect(normalizeLinkHref("https://example.com/x")).toBe("https://example.com/x");
    expect(normalizeLinkHref("example.com/x")).toBe("https://example.com/x");
    expect(normalizeLinkHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(normalizeLinkHref("folder/note.md")).toBe("folder/note.md");
    expect(normalizeLinkHref("#heading")).toBe("#heading");
  });
});

// ----------------------------------------------------------------- P2-15
describe("debounce", () => {
  test("trailing edge, max wait, flush, cancel", () => {
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { fn: () => void; at: number }>();
    const fakeTimers = {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { fn, at: now + ms });
        return id;
      },
      clearTimeout: (id: number) => {
        timers.delete(id);
      },
      now: () => now,
    };
    const advance = (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    };
    let runs = 0;
    const debounced = createDebounced(() => { runs += 1; }, 250, 1000, fakeTimers);

    debounced.schedule();
    advance(200);
    debounced.schedule();
    advance(200);
    expect(runs).toBe(0);
    advance(100);
    expect(runs).toBe(1);

    // Continuous typing still runs at the max wait.
    for (let i = 0; i < 6; i += 1) {
      debounced.schedule();
      advance(200);
    }
    expect(runs).toBe(2);

    debounced.schedule();
    debounced.flush();
    expect(runs).toBe(3);
    debounced.schedule();
    debounced.cancel();
    advance(2000);
    expect(runs).toBe(3);
    expect(debounced.pending()).toBe(false);
  });

  test("tag scan is range-limited", () => {
    const editor = fakeEditor("a #one\n\nb #two");
    const doc = editor.state.doc;
    const all = scanTagDecorations(doc, 0, doc.content.size);
    expect(all).toHaveLength(2);
    const firstBlockEnd = blocks(editor)[0].node.nodeSize;
    expect(scanTagDecorations(doc, 0, firstBlockEnd)).toHaveLength(1);
  });
});

// ----------------------------------------------------------------- P2-16
describe("wikilink trim normalisation", () => {
  test("spaces inside brackets converge", () => {
    expect(roundTrip("[[ 笔记 ]]")).toBe("[[笔记]]");
    expect(roundTrip("[[笔记 | 别名]]")).toBe("[[笔记|别名]]");
    expect(roundTrip("[[ 笔记# 标题 | 别名 ]]")).toBe("[[笔记#标题|别名]]");
    expect(roundTrip("![[ pic.png ]]")).toBe("![[pic.png]]");
  });
});
