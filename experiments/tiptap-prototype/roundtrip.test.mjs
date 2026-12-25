// Markdown round-trip validation for the Tiptap migration prototype.
// Run: npm test   (node --test, headless MarkdownManager, no DOM)
//
// "exact" cases must reproduce the input byte-for-byte (modulo the trailing
// newline the serializer does not emit). "normalized" cases pin the exact
// canonical form so every lossy/normalising behaviour is a reviewed,
// documented decision instead of a surprise. See
// docs/design/tiptap-migration.md for the verdict table behind these cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MarkdownManager } from "@tiptap/markdown";
import { prototypeExtensions } from "./extensions.mjs";

const manager = new MarkdownManager({
  extensions: prototypeExtensions(),
  indentation: { style: "space", size: 2 },
});

const roundTrip = (src) => manager.serialize(manager.parse(src)).replace(/\n+$/, "");
const stable = (src) => roundTrip(roundTrip(src)) === roundTrip(src);

const exact = {
  "wikilink plain": "See [[Note]] here.",
  "wikilink alias": "See [[Note|alias]] here.",
  "wikilink heading+alias": "See [[Note#Heading|alias]] here.",
  "wikilink heading only": "See [[Note#Heading]] here.",
  "wiki embed image width": "![[img.png|400]]",
  "wiki embed image caption+width": "![[img.png|my caption|400]]",
  "wiki embed image caption only": "![[img.png|my caption]]",
  "wiki embed note": "![[Other Note]]",
  "wiki embed note heading+alias": "![[Other Note#Section|see this]]",
  "wiki embed pdf": "![[paper.pdf]]",
  "callout title+body": "> [!NOTE] Title\n> body **bold**",
  "callout no title": "> [!WARNING]\n> careful",
  "callout multi-paragraph": "> [!TIP] T\n> first\n>\n> second",
  "callout single line body": "> [!NOTE] just one line",
  "callout lowercase kind": "> [!note] t\n> body",
  "callout list body": "> [!NOTE] T\n> - a\n> - b",
  "callout nested quote": "> [!NOTE] T\n> > inner quote",
  "highlight": "a ==highlighted== b",
  "highlight with bold inside": "a ==hi **b**== c",
  "mermaid fence": "```mermaid\ngraph TD\n  A-->B\n```",
  "code fence language": "```python\nprint(1)\n```",
  "inline math": "inline $x^2$ end",
  "block math": "$$\n\\frac{a}{b}\n$$",
  "task list": "- [ ] todo\n- [x] done",
  "task list nested": "- [ ] a\n  - [x] b",
  "bullet list nested": "- a\n  - b\n- c",
  "ordered list": "1. one\n2. two",
  "ordered list start": "3. three\n4. four",
  "image alt+title": '![caption](Assets/a.png "title")',
  "image plain": "![caption](Assets/a.png)",
  "link title": '[x](https://example.com "t")',
  "relative md link": "[x](other-note.md)",
  "blockquote": "> quote\n> more",
  "nested blockquote": "> outer\n>\n> > inner",
  "heading levels": "# H1\n\n## H2\n\n### H3",
  "inline marks": "**bold** *italic* ~~strike~~ `code`",
  "hard break two spaces": "line one  \nline two",
  "horizontal rule": "a\n\n---\n\nb",
  "inline tag stays text": "a #tag and #nested/tag b",
  "empty paragraphs preserved": "a\n\n\n\nb",
  "wikilink in heading": "# About [[Note]]",
  "wikilink in list": "- see [[Note|alias]]",
  "wikilink in callout": "> [!NOTE] T\n> see [[Note]]",
  "prices are not math": "costs $5 and $10 total",
  "angle-bracket image path with space": "![a](<Assets/my img.png>)",
  "angle-bracket link path with space": "[x](<https://e.com/a b>)",
  "callout code body": "> [!NOTE] T\n> ```python\n> print(1)\n> ```",
  "callout task body": "> [!NOTE] T\n> - [ ] todo",
  "empty callout": "> [!NOTE]",
  "callout formatted title": "> [!NOTE] **Bold** title\n> body",
};

// Pinned canonicalisations: input -> expected output. Each is a fidelity
// trade-off recorded in docs/design/tiptap-migration.md.
const normalized = {
  "table is padded and gets a leading blank line": [
    "| A | B |\n| :--- | ---: |\n| 1 | 2 |",
    "\n| A   | B   |\n| :--- | ---: |\n| 1   | 2   |",
  ],
  "table cell <br> survives via hardBreak": [
    "| A |\n| --- |\n| x<br>y |",
    "\n| A      |\n| ------ |\n| x<br>y |",
  ],
  "table cell pipe escape": [
    "| A |\n| --- |\n| a \\| b |",
    "\n| A      |\n| ------ |\n| a \\| b |",
  ],
  "mixed task+plain list splits": [
    "- [ ] todo\n- plain",
    "- [ ] todo\n\n- plain",
  ],
  "setext heading becomes ATX": ["Title\n=====", "# Title"],
  "star list and underscore emphasis canonicalise": [
    "* item _em_ __bold__",
    "- item *em* **bold**",
  ],
  "loose list tightens": ["- a\n\n- b", "- a\n- b"],
  "reference link inlines": ["[x][id]\n\n[id]: https://example.com", "[x](https://example.com)"],
  "autolink expands": ["<https://a.b>", "[https://a.b](https://a.b)"],
  "bare www becomes link": ["www.example.com", "[www.example.com](http://www.example.com)"],
  "one-line block math expands": ["$$x^2$$", "$$\nx^2\n$$"],
  "task uppercase X lowercases": ["- [X] done", "- [x] done"],
  "fence info string kept as language": [
    '```python title="x"\nprint(1)\n```',
    '```python title="x"\nprint(1)\n```',
  ],
  "<br> outside table becomes two-space break": ["a<br>b", "a  \nb"],
  "highlight in table cell": [
    "| A |\n| --- |\n| ==hi== |",
    "\n| A      |\n| ------ |\n| ==hi== |",
  ],
};

for (const [name, src] of Object.entries(exact)) {
  test(`exact: ${name}`, () => {
    assert.equal(roundTrip(src), src);
    assert.ok(stable(src), "second round-trip must be stable");
  });
}

for (const [name, [src, expected]] of Object.entries(normalized)) {
  test(`normalized: ${name}`, () => {
    assert.equal(roundTrip(src), expected);
    assert.ok(stable(src), "second round-trip must be stable");
  });
}

// Known-lossy inputs: pinned so the damage is explicit and regression-tested.
// These need a mitigation (custom extension or source-mode guard) before any
// migration; they must never silently get worse.
const lossy = {
  "frontmatter is destroyed if fed to the editor": [
    "---\ntitle: Hi\ntags: [a]\n---\n\n# Head",
    "---\n\n## title: Hi\ntags: \\[a\\]\n\n# Head",
  ],
  "footnote becomes a bogus link": ["text[^1]\n\n[^1]: note", "text[^1](note)"],
  "details block is escaped": [
    "<details><summary>T</summary>\n\nbody\n\n</details>",
    "&lt;details&gt;&lt;summary&gt;T&lt;/summary&gt;\n\nbody\n\n&lt;/details&gt;",
  ],
  "underline html is escaped (extension disabled)": [
    "a <u>under</u> b",
    "a &lt;u&gt;under&lt;/u&gt; b",
  ],
  "bold wikilink loses bold (atom marks dropped)": ["**[[Note]]**", "[[Note]]"],
  "single-tilde becomes strikethrough": ["H~2~O", "H~~2~~O"],
  "markdown image width syntax unrecognised": [
    "![alt](a.png =400x)",
    "!\\[alt\\](a.png =400x)",
  ],
};

for (const [name, [src, expected]] of Object.entries(lossy)) {
  test(`lossy (pinned): ${name}`, () => {
    assert.equal(roundTrip(src), expected);
  });
}

test("full note: every Mica construct in one document", () => {
  const src = [
    "# Title",
    "",
    "Intro with [[Note|alias]], ==highlight==, $x^2$ and #tag.",
    "",
    "> [!NOTE] Heads up",
    "> Callout body with [[Other]] and **bold**.",
    "",
    "- [ ] todo",
    "- [x] done",
    "",
    "![[img.png|diagram|400]]",
    "",
    "```mermaid",
    "graph TD",
    "  A-->B",
    "```",
    "",
    "$$",
    "\\frac{a}{b}",
    "$$",
  ].join("\n");
  assert.equal(roundTrip(src), src);
});

test("table inside a document keeps surrounding blocks intact", () => {
  const src = "before\n\n| A |\n| --- |\n| 1 |\n\nafter";
  const out = roundTrip(src);
  assert.ok(out.startsWith("before"), out);
  assert.ok(out.endsWith("after"), out);
  assert.ok(out.includes("| A   |"), out);
  assert.ok(stable(src));
});

test("wikilink with alias inside table cell needs escaped pipe", () => {
  // Unescaped | splits the cell (GFM rule); the escaped form is what
  // Obsidian writes. Pin whatever the prototype does with each form.
  const escaped = "| A |\n| --- |\n| [[Note\\|alias]] |";
  const out = roundTrip(escaped);
  assert.ok(stable(escaped), out);
});
