// P0 data-corruption regressions (2026-12-27 review): frontmatter
// split vs core, code fences, guard bypasses/misses and false
// positives, empty task/list items, list-internal rules, and block
// atoms inside list items. Each case either round-trips stably or is
// guard-hit into source mode.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { joinFrontmatter, noteBodyAndGuard, scanGuard, splitFrontmatter } from "../src/components/tiptap/guard";
import { stripFrontmatter } from "../src/lib/markdown";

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
const rt = (src: string) => manager.serialize(manager.parse(src)).replace(/\n+$/, "");
const ids = (body: string) => scanGuard(body).map((hit) => hit.id);

// ------------------------------------------------------------------ P0-1
describe("P0-1 frontmatter split matches core", () => {
  const valid: [string, string, string][] = [
    // [content, format, body]
    ["\uFEFF---\ntitle: Hi\n---\nBody\n", "yaml", "Body\n"],
    ["---\ntitle: Hi\n...\nBody\n", "yaml", "Body\n"],
    ["  ---  \ntitle: Hi\n---\nBody\n", "yaml", "Body\n"],
    ["---\n---\nBody\n", "yaml", "Body\n"],
    ["---\r\ntitle: Hi\r\n---\r\nBody\r\n", "yaml", "Body\r\n"],
    ['+++\ntitle = "Hi"\n+++\nBody\n', "toml", "Body\n"],
    ['{"title":"Hi"}\nBody\n', "json", "Body\n"],
    ['{"title":"Hi"}\n\nBody\n', "json", "\nBody\n"],
    ['  {"title":"Hi"}\nBody\n', "json", "Body\n"],
    ['{"title":"a } b"}\nBody\n', "json", "Body\n"],
  ];
  for (const [content, format, body] of valid) {
    test(`${format} ${JSON.stringify(content.slice(0, 24))}`, () => {
      const split = splitFrontmatter(content);
      expect(split.format).toBe(format as never);
      expect(split.body).toBe(body);
      expect(split.malformed).toBe(false);
      expect(joinFrontmatter(split.prefix, split.body)).toBe(content);
      expect(stripFrontmatter(content)).toBe(body);
    });
  }

  const malformed = [
    "---\n: bad: [\n---\nBody\n",
    "---\ntitle: [unclosed\n---\nBody\n",
    "---\n- a\n- b\n---\nBody\n",
    "---\njust text\n---\nBody\n",
    "---\n# comment only\n---\nBody\n",
    "+++\ntitle = \n+++\nBody\n",
    '{"title": }\n\nBody\n',
    "---\ntitle: Hi\nBody without closer\n",
    '{"title": "x"\nBody\n',
  ];
  for (const content of malformed) {
    test(`malformed stays whole + guarded: ${JSON.stringify(content.slice(0, 24))}`, () => {
      const split = splitFrontmatter(content);
      expect(split.format).toBeNull();
      expect(split.body).toBe(content);
      expect(split.malformed).toBe(true);
      expect(ids(content)).toContain("invalid-frontmatter");
    });
  }

  test("not frontmatter: ---- and --- title are body, unguarded", () => {
    for (const content of ["----\ntext\n---\nBody\n", "--- title\ntext\n---\nBody\n"]) {
      const split = splitFrontmatter(content);
      expect(split.format).toBeNull();
      expect(split.body).toBe(content);
      expect(split.malformed).toBe(false);
    }
  });

  test("thematic-break usage at the top is not guarded", () => {
    const content = "---\n\ntext\n\n---\n\nmore\n";
    expect(splitFrontmatter(content).malformed).toBe(false);
    expect(ids(content)).toEqual([]);
    expect(rt(content.trim())).toBe(content.trim());
  });

  test("backend format hint is authoritative", () => {
    // Payload the heuristic rejects but the core accepted (hint Yaml):
    // strip exactly like the core, or the block duplicates on save.
    const exotic = "---\ntitle: [unclosed\n---\nBody\n";
    expect(splitFrontmatter(exotic, "Yaml").body).toBe("Body\n");
    expect(splitFrontmatter(exotic, "Yaml").malformed).toBe(false);
    // Payload that looks fine but the core rejected (hint None):
    // never strip, or the block disappears on save; guard instead.
    const rejected = "---\ntitle: Hi\n---\nBody\n";
    const split = splitFrontmatter(rejected, "None");
    expect(split.body).toBe(rejected);
    expect(split.malformed).toBe(true);
    expect(noteBodyAndGuard(rejected, "None").hits.map((h) => h.id)).toContain(
      "invalid-frontmatter",
    );
    expect(noteBodyAndGuard(rejected, "Yaml")).toEqual({ body: "Body\n", hits: [] });
  });
});

// ------------------------------------------------------------------ P0-3
describe("P0-3 code fence length", () => {
  test("inner ``` line survives via longer fence", () => {
    const src = "````md\n```\ninner\n```\n````";
    expect(rt(src)).toBe(src);
    expect(rt(rt(src))).toBe(src);
  });
  test("inner ```` line survives", () => {
    const src = "`````\n````\nx\n````\n`````";
    expect(rt(src)).toBe(src);
  });
  test("plain code keeps three backticks", () => {
    expect(rt("```js\nconst a = 1;\n```")).toBe("```js\nconst a = 1;\n```");
    expect(rt("```\n`` not a fence\n```")).toBe("```\n`` not a fence\n```");
  });
});

// ------------------------------------------------------------------ P0-4
describe("P0-4 guard bypasses and misses", () => {
  test("stray backtick does not swallow later paragraphs", () => {
    expect(ids("a ` stray\n\n<div>x</div> and `code`")).toContain("raw-html");
    expect(ids("a ` stray\n\nb[^1] and `code` end\n\n[^1]: note")).toContain("footnote");
    expect(ids("`a[^1]` literal")).toEqual([]);
    expect(ids("```\na[^1] <div>\n```")).toEqual([]);
    expect(ids("````\n```\na[^1]\n```\n````")).toEqual([]);
  });
  test("emphasis/highlight/strike wrapped atoms hit", () => {
    for (const src of [
      "==[[Note]]==",
      "~~[[Note]]~~",
      "**![a](x.png)**",
      "**$x^2$**",
      "*$x^2$*",
      "==![[img.png]]==",
      "**bold [[Note]] end**",
      "==hi [[Note]] there==",
    ]) {
      expect(ids(src)).toContain("bold-wikilink");
    }
    expect(ids("**bold** [[Note]] **end**")).toEqual([]);
    expect(ids("==hi== [[Note]] ==there==")).toEqual([]);
    expect(ids("[[Note]] ==hi== $x^2$")).toEqual([]);
  });
  test("wikilink inside link hits", () => {
    expect(ids("[see [[Note]]](https://example.com)")).toContain("link-wikilink");
    expect(ids("[![[img.png]]](https://example.com)")).toContain("link-wikilink");
    expect(ids("[[Note]](https://example.com)")).toContain("link-wikilink");
    expect(ids("[[Note]] and [x](https://e.com)")).toEqual([]);
  });
  test("abbreviation definition, XML markup, autolink hit", () => {
    expect(ids("HTML text.\n\n*[HTML]: HyperText")).toContain("abbreviation-def");
    expect(ids('<?xml version="1.0"?>\n\ntext')).toContain("xml-markup");
    expect(ids("<!DOCTYPE html>\n\ntext")).toContain("xml-markup");
    expect(ids("<![CDATA[raw]]>\n\ntext")).toContain("xml-markup");
    expect(ids("see <https://example.com> end")).toContain("autolink");
    expect(ids("[x](<https://example.com>)")).toEqual([]);
  });
  test("ordered task and bare ordered marker hit", () => {
    expect(ids("1. [ ] todo")).toContain("ordered-task");
    expect(ids("1. a\n2.\n3. b")).toContain("empty-ordered-item");
    expect(ids("1. a\n2. \n3. b")).toEqual([]);
  });
  test("false positives fixed: math <, URL ~", () => {
    expect(ids("$a <b> c$ end")).toEqual([]);
    expect(ids("https://a.com/~u https://b.com/~v")).toEqual([]);
    expect(ids("[a](https://e.com/~u) [b](https://e.com/~v)")).toEqual([]);
    expect(ids("costs $5 and $10 <div>x</div>")).toContain("raw-html");
    expect(ids("[x](https://example.com/~user) and ~sub~")).toContain("single-tilde");
    expect(rt("$a <b> c$ end")).toBe("$a <b> c$ end");
  });
});

// ------------------------------------------------------------------ P0-5
describe("P0-5 empty task/list items and list rules", () => {
  const stable: Record<string, string> = {
    "empty task before task": "- [ ]\n- [ ] b",
    "empty task alone": "- [ ]",
    "empty checked before task": "- [x]\n- [ ] b",
    "empty task after task": "- [ ] b\n- [ ]",
    "empty task star marker": "* [ ]\n* [ ] b",
    "nested empty task": "- [ ] a\n  - [ ]\n  - [ ] b",
    "empty task under plain item": "- a\n  - [ ]\n  - [ ] b",
    "empty task in quote": "> - [ ]\n> - [ ] b",
    "empty list item mid": "- a\n-\n- b",
    "empty list item first": "-\n- b",
    "empty ordered item with space": "1. a\n2. \n3. b",
    "rule inside list item": "- a\n\n  ---\n\n- b",
    "rule inside ordered item": "1. a\n\n   ---\n\n2. b",
    "rule then paragraph in item": "- a\n\n  ---\n\n  second\n\n- b",
  };
  for (const [name, src] of Object.entries(stable)) {
    test(name, () => {
      const once = rt(src);
      expect(once).not.toContain("\\[");
      expect(rt(once)).toBe(once);
    });
  }
  test("empty task serializes as a task, not literal text", () => {
    expect(rt("- [ ]\n- [ ] b")).toBe("- [ ] \n- [ ] b");
    expect(rt("- plain\n- [ ]")).toBe("- plain\n\n- [ ] ");
    const doc = manager.parse("- [ ]\n- [ ] b");
    expect(doc.content?.[0].type).toBe("taskList");
  });
  test("nested empty list item survives", () => {
    const once = rt("- a\n\n  -\n\n  - b");
    expect(rt(once)).toBe(once);
    expect(once).toContain("- b");
  });
});

// ------------------------------------------------------------------ P0-6
describe("P0-6 block atoms only at top level", () => {
  const exact: Record<string, string> = {
    "list link alone": "- [title](https://example.com)\n- b",
    "list toc": "- [[toc]]\n- b",
    "nested list link": "- a\n  - [title](https://example.com)",
    "top link alone": "[title](https://example.com)",
    "top bare url": "https://example.com",
    "top toc": "[[toc]]",
    "quote link alone": "> [title](https://example.com)",
    "task link alone": "- [ ] [title](https://example.com)",
  };
  for (const [name, src] of Object.entries(exact)) {
    test(name, () => {
      expect(rt(src)).toBe(src);
      expect(rt(rt(src))).toBe(src);
    });
  }
  test("list bare url becomes inline link, stable", () => {
    const once = rt("- https://example.com\n- b");
    expect(once).toBe("- [https://example.com](https://example.com)\n- b");
    expect(rt(once)).toBe(once);
  });
  test("list link is a paragraph, not a linkCard atom", () => {
    const doc = manager.parse("- [title](https://example.com)\n- b");
    const item = doc.content?.[0].content?.[0];
    expect(item?.content?.map((node) => node.type)).toEqual(["paragraph"]);
    const top = manager.parse("[title](https://example.com)");
    expect(top.content?.[0].type).toBe("linkCard");
  });
});

describe("constructed docs are schema-valid", () => {
  test("empty tasks, demoted atoms and regrouped lists load in the editor", () => {
    const schema = getSchema(buildExtensions(props, ctxRef));
    for (const src of [
      "- [ ]\n- [ ] b",
      "- plain\n- [ ]",
      "- [title](https://example.com)\n- b",
      "- a\n  - [ ]\n  - [ ] b",
      "- a\n\n  ---\n\n- b",
    ]) {
      const doc = schema.nodeFromJSON(manager.parse(src));
      expect(() => doc.check()).not.toThrow();
    }
  });
});
