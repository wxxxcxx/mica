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
    expect(split.body).toBe("Body\n");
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
