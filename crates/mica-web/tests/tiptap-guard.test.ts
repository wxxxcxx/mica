import { describe, expect, test } from "bun:test";
import { joinFrontmatter, scanGuard, splitFrontmatter } from "../src/components/tiptap/guard";

describe("frontmatter split/join", () => {
  test("yaml round-trips verbatim", () => {
    const content = "---\ntitle: Hi\ntags: [a]\n---\n\nBody\n";
    const split = splitFrontmatter(content);
    expect(split.format).toBe("yaml");
    expect(split.body).toBe("\nBody\n");
    expect(joinFrontmatter(split.prefix, split.body)).toBe(content);
  });
  test("toml round-trips verbatim", () => {
    const content = '+++\ntitle = "Hi"\n+++\nBody\n';
    const split = splitFrontmatter(content);
    expect(split.format).toBe("toml");
    expect(joinFrontmatter(split.prefix, split.body)).toBe(content);
  });
  test("json round-trips verbatim", () => {
    const content = '{"title":"Hi","nested":{"a":1}}\n\nBody\n';
    const split = splitFrontmatter(content);
    expect(split.format).toBe("json");
    // Core body_offset is right after the object + one newline, so
    // the blank line belongs to the body (join stays verbatim).
    expect(split.body).toBe("\nBody\n");
    expect(joinFrontmatter(split.prefix, split.body)).toBe(content);
  });
  test("no frontmatter passes through", () => {
    const split = splitFrontmatter("# Title\n\ntext\n");
    expect(split.format).toBeNull();
    expect(split.body).toBe("# Title\n\ntext\n");
  });
  test("thematic break is not frontmatter", () => {
    const split = splitFrontmatter("text\n\n---\n\nmore\n");
    expect(split.format).toBeNull();
  });
});

describe("corruption guard", () => {
  test("clean body passes", () => {
    expect(scanGuard("# Hi\n\n[[Note]] ==hi== $x^2$ #tag\n")).toEqual([]);
  });
  test("footnote, details, raw html, underline hit", () => {
    const ids = scanGuard("a[^1]\n\n<details>x</details>\n\n<span>y</span> <u>z</u>\n").map((h) => h.id);
    expect(ids).toContain("footnote");
    expect(ids).toContain("details");
    expect(ids).toContain("underline");
  });
  test("bold wikilink hits; =400x image width now round-trips", () => {
    const ids = scanGuard("**[[Note]]** ![a](x.png =400x)\n").map((h) => h.id);
    expect(ids).toContain("bold-wikilink");
    expect(ids).not.toContain("image-size-suffix");
  });
  test("<br> in tables and code examples do not hit", () => {
    expect(scanGuard("| a |\n| --- |\n| x<br>y |\n\n```html\n<div>raw</div>\n```\n\n`<span>`\n")).toEqual([]);
  });
});

describe("corruption guard missed constructs", () => {
  const ids = (body: string) => scanGuard(body).map((h) => h.id);
  test("emphasis-wrapped wikilinks in all forms", () => {
    expect(ids("*[[Note]]*")).toContain("bold-wikilink");
    expect(ids("_[[Note]]_")).toContain("bold-wikilink");
    expect(ids("__[[Note]]__")).toContain("bold-wikilink");
    expect(ids("***[[Note]]***")).toContain("bold-wikilink");
    expect(ids("**bold** [[Note]]")).toEqual([]);
  });
  test("image size variants", () => {
    expect(ids("![a](x.png =400x300)")).toContain("image-size-suffix");
    expect(ids("![a](x.png =x300)")).toContain("image-size-suffix");
  });
  test("attached single-tilde subscript, strike exempt", () => {
    expect(ids("H~2~O")).toContain("single-tilde");
    expect(ids("a ~~gone~~ b")).toEqual([]);
  });
  test("foldable callout", () => {
    expect(ids("> [!NOTE]- Title\n> body")).toContain("foldable-callout");
    expect(ids("> [!NOTE]+ Title\n> body")).toContain("foldable-callout");
    expect(ids("> [!NOTE] Title\n> body")).toEqual([]);
  });
  test("heading wikilinks and embeds are guarded", () => {
    expect(ids("[[#Heading]]")).toContain("heading-wikilink");
    expect(ids("![[#Heading]]")).toContain("heading-wikilink");
    expect(ids("[[Note#Heading]]")).toContain("heading-wikilink");
    expect(ids("[[Note|alias]]")).toEqual([]);
  });
  test("inline footnote and reference links", () => {
    expect(ids("text ^[inline note]")).toContain("inline-footnote");
    expect(ids("[text][ref]\n\n[ref]: https://example.com")).toContain("reference-link");
    expect(ids("text\n\n[ref]: https://example.com")).toContain("reference-link");
  });
  test("image inside link", () => {
    expect(ids("[![alt](x.png)](https://example.com)")).toContain("image-in-link");
    expect(ids("![alt](x.png) [text](https://example.com)")).toEqual([]);
  });
  test("html entities, xml entities exempt", () => {
    expect(ids("a &copy; b")).toContain("html-entity");
    expect(ids("a &#169; b &nbsp; c")).toContain("html-entity");
    expect(ids("a &amp; b &lt;tag&gt;")).toEqual([]);
  });
  test("latex paren delimiters", () => {
    expect(ids("inline \\(x^2\\) end")).toContain("latex-delimiters");
  });
  test("code examples and angle destinations do not hit", () => {
    expect(ids("``a ` <span> b``")).toEqual([]);
    expect(ids("![a](<Assets/my img.png> \"t\")")).toEqual([]);
    expect(ids("```html\n<div>raw</div>\n```")).toEqual([]);
  });
});
