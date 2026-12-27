// Missing-features batch: round-trip for the new Markdown conventions
// (TOC marker, link card, callout emoji, image width) + pure helpers.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  foldablesIn,
  foldedKeysContaining,
  foldedRanges,
  joinCalloutEmoji,
  splitCalloutEmoji,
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
  test("callout emoji split/join", () => {
    expect(splitCalloutEmoji("💡 Title")).toEqual({ emoji: "💡", rest: "Title" });
    expect(splitCalloutEmoji("Title")).toEqual({ emoji: "", rest: "Title" });
    expect(joinCalloutEmoji("💡", "Title")).toBe("💡 Title");
    expect(joinCalloutEmoji("", "Title")).toBe("Title");
  });
  test("toggle headings fold their section", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    const doc = schema.nodeFromJSON(
      manager.parse("# A\n\none\n\n## B\n\ntwo\n\n# C\n\nthree") as never,
    );
    const foldables = foldablesIn(doc);
    // A folds [one, ## B, two], B folds [two], C folds [three].
    expect(foldables.map((f) => f.kind)).toEqual(["heading", "heading", "heading"]);
    const rangesA = foldedRanges(doc, new Set([foldables[0].key]));
    expect(rangesA.length).toBe(3);
    const rangesB = foldedRanges(doc, new Set([foldables[1].key]));
    expect(rangesB.length).toBe(1);
    expect(doc.textBetween(rangesB[0].from, rangesB[0].to)).toBe("two");
  });
  test("fold keys survive renaming the title / first line", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    const keysOf = (src: string) =>
      foldablesIn(schema.nodeFromJSON(manager.parse(src) as never))
        .map((f) => f.key)
        .sort();
    // Heading rename + a block inserted above: same key.
    expect(keysOf("intro\n\n## Renamed\n\nbody")).toEqual(
      keysOf("## Title\n\nbody"),
    );
    // List item first-line rename: same key.
    expect(keysOf("- renamed parent\n  - child")).toEqual(
      keysOf("- parent\n  - child"),
    );
    // Different children: different key (fold lapses, never串位).
    expect(keysOf("## Title\n\nother body")).not.toEqual(
      keysOf("## Title\n\nbody"),
    );
  });
  test("cursor inside a folded range reports the fold to expand", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    const doc = schema.nodeFromJSON(
      manager.parse("## T\n\nsecret body\n\n## U\n\nother") as never,
    );
    const foldables = foldablesIn(doc);
    const folded = new Set([foldables[0].key]);
    const inside = foldables[0].ranges[0].from + 2;
    expect(foldedKeysContaining(doc, folded, inside)).toEqual([foldables[0].key]);
    // On the title itself: no forced expand.
    expect(foldedKeysContaining(doc, folded, foldables[0].pos + 1)).toEqual([]);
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
