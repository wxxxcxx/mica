// Markdown round-trip suite for the Tiptap editor (gate G1,
// docs/design/tiptap-migration.md §7). Headless MarkdownManager over the
// real extension set; exact cases must reproduce byte-for-byte (modulo the
// trailing newline), normalized cases pin accepted canonicalisation.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";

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

const manager = new MarkdownManager({
  extensions: buildExtensions(props, ctxRef),
  indentation: { style: "space", size: 2 },
});
const roundTrip = (src: string) => manager.serialize(manager.parse(src)).replace(/\n+$/, "");

const exact: Record<string, string> = {
  "wikilink plain": "See [[Note]] here.",
  "wikilink alias": "See [[Note|alias]] here.",
  "wikilink heading+alias": "See [[Note#Heading|alias]] here.",
  "wiki embed image width": "![[img.png|400]]",
  "wiki embed image caption+width": "![[img.png|my caption|400]]",
  "wiki embed note": "![[Other Note]]",
  "wiki embed pdf": "![[paper.pdf]]",
  "callout title+body": "> [!NOTE] Title\n> body **bold**",
  "callout multi-paragraph": "> [!TIP] T\n> first\n>\n> second",
  "callout single line body": "> [!NOTE] just one line",
  "callout lowercase kind": "> [!note] t\n> body",
  "callout list body": "> [!NOTE] T\n> - a\n> - b",
  highlight: "a ==highlighted== b",
  "mermaid fence": "```mermaid\ngraph TD\n  A-->B\n```",
  "inline math": "inline $x^2$ end",
  "block math": "$$\n\\frac{a}{b}\n$$",
  "task list nested": "- [ ] a\n  - [x] b",
  "ordered list start": "3. three\n4. four",
  "image alt+title": '![caption](Assets/a.png "title")',
  "angle image path": "![a](<Assets/my img.png>)",
  "prices are not math": "costs $5 and $10 total",
  "inline tag stays text": "a #tag and #nested/tag b",
  "wikilink in callout": "> [!NOTE] T\n> see [[Note]]",
  "hard break": "line one  \nline two",
  "indented paragraph (Tab level)": "  indented para",
  "indented quote paragraph": ">   quoted",
};

describe("exact round-trip", () => {
  for (const [name, src] of Object.entries(exact)) {
    test(name, () => {
      expect(roundTrip(src)).toBe(src);
      expect(roundTrip(roundTrip(src))).toBe(src);
    });
  }
  test("table cell <br> and escaped wiki alias survive", () => {
    const out = roundTrip("| A |\n| --- |\n| x<br>y [[Note\\|alias]] |");
    expect(out).toContain("<br>");
    expect(out).toContain("[[Note\\|alias]]");
    expect(roundTrip(out)).toBe(out);
  });
  test("whole-note composite", () => {
    const src = [
      "# Title [[Note]]",
      "",
      "Text ==hi== $x^2$ #tag",
      "",
      "> [!NOTE] T",
      "> body",
      "",
      "- [ ] todo",
      "",
      "![[img.png|cap|400]]",
      "",
      "```mermaid",
      "graph TD",
      "  A-->B",
      "```",
    ].join("\n");
    expect(roundTrip(src)).toBe(src);
  });
});
