// Missing-features batch: round-trip for the new Markdown conventions
// (TOC marker, link card, callout emoji, image width) + pure helpers.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  foldablesIn,
  foldedRanges,
  joinCalloutEmoji,
  splitCalloutEmoji,
  tableResizeTarget,
} from "../src/components/tiptap/missing";

const ctxRef = {
  current: {
    lang: "en",
    notePath: "test.md",
    templates: [],
    loadTemplateContent: async () => null,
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

const manager = new MarkdownManager({
  extensions: buildExtensions(props, ctxRef),
  indentation: { style: "space", size: 2 },
});
const roundTrip = (src: string) =>
  manager.serialize(manager.parse(src)).replace(/\n+$/, "");

const exact: Record<string, string> = {
  toc: "[[toc]]",
  "link card titled": "[Example](https://example.com/page)",
  "link card bare": "https://example.com/page",
  "callout emoji title+body": "> [!NOTE] 💡 Title\n> body",
  "callout emoji single line": "> [!TIP] 🚀 just one line",
  "md image width": "![caption](Assets/a.png =400x)",
  "md image width+title": '![caption](Assets/a.png =400x "title")',
  "file embed": "![[report.zip]]",
  "inline link stays inline": "see [Example](https://example.com) inline",
  "ordered start": "5. five\n6. six",
};

describe("missing-features round-trip", () => {
  for (const [name, src] of Object.entries(exact)) {
    test(name, () => {
      expect(roundTrip(src)).toBe(src);
      expect(roundTrip(roundTrip(src))).toBe(src);
    });
  }
  test("toc between headings", () => {
    const src = "# A\n\n[[toc]]\n\n## B\n\ntext";
    expect(roundTrip(src)).toBe(src);
  });
  test("code caption italic line", () => {
    const src = "```python\nprint(1)\n```\n\n*figure 1*";
    expect(roundTrip(src)).toBe(src);
  });
});

describe("pure helpers", () => {
  test("table corner resize target", () => {
    expect(tableResizeTarget(3, 3, 90, 40, 80, 36)).toEqual({ rows: 4, cols: 4 });
    expect(tableResizeTarget(3, 3, -500, -500, 80, 36)).toEqual({ rows: 1, cols: 1 });
    expect(tableResizeTarget(3, 3, 10, 5, 80, 36)).toEqual({ rows: 3, cols: 3 });
  });
  test("callout emoji split/join", () => {
    expect(splitCalloutEmoji("💡 Title")).toEqual({ emoji: "💡", rest: "Title" });
    expect(splitCalloutEmoji("Title")).toEqual({ emoji: "", rest: "Title" });
    expect(joinCalloutEmoji("💡", "Title")).toBe("💡 Title");
    expect(joinCalloutEmoji("", "Title")).toBe("Title");
  });
  test("heading fold hides until same-level heading", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    const doc = schema.nodeFromJSON(
      manager.parse("# A\n\none\n\n## B\n\ntwo\n\n# C\n\nthree") as never,
    );
    const foldables = foldablesIn(doc);
    const a = foldables.find((f) => f.key.startsWith("h1:A"));
    expect(a).toBeTruthy();
    const ranges = foldedRanges(doc, new Set([a!.key]));
    // one, ## B, two hidden; # C and three stay visible.
    expect(ranges.length).toBe(3);
  });
  test("list fold hides nested list only", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    const doc = schema.nodeFromJSON(
      manager.parse("- parent\n  - child\n- sibling") as never,
    );
    const foldables = foldablesIn(doc);
    expect(foldables.length).toBe(1);
    const ranges = foldedRanges(doc, new Set([foldables[0].key]));
    expect(ranges.length).toBe(1);
  });
});
