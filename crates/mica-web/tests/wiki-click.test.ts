// Wikilink / embed / link-card click behaviour: one resolver for
// resolved styling, navigation, and embed preview; reading mode
// activates every embed kind on the first tap; link-card URL
// commits accept bare domains and refuse non-web schemes.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import {
  findWikiAttachment,
  findWikiNote,
  missingNoteDraft,
  isAttachmentLikeTarget,
  normalizeWikiTarget,
  wikiClickAction,
  wikiNoteKeys,
} from "../src/lib/wikiResolve";
import { decideEmbedTap, type EmbedTapKind } from "../src/components/tiptap/tapmodel";
import { normalizeLinkCardUrl } from "../src/lib/linkSafety";

const notes = [
  { path: "folder/笔记.md", title: "笔记", aliases: [] as string[] },
  { path: "other/笔记.md", title: "另一篇", aliases: ["别名"] },
  { path: "日记/2024.01.md", title: "一月", aliases: [] as string[] },
];
const attachments = [{ path: "Assets/paper.pdf" }, { path: "img.png" }];

describe("wiki target resolution", () => {
  test("full-path target disambiguates same-stem notes", () => {
    // Completion inserts `folder/笔记` for ambiguous stems; the
    // click must open that note, not create a duplicate.
    expect(findWikiNote(notes, "folder/笔记")?.path).toBe("folder/笔记.md");
    expect(findWikiNote(notes, "other/笔记")?.path).toBe("other/笔记.md");
    expect(findWikiNote(notes, "OTHER/笔记.MD")?.path).toBe("other/笔记.md");
    expect(findWikiNote(notes, "./folder/笔记.md")?.path).toBe("folder/笔记.md");
  });
  test("stem, title, and alias all resolve, case-insensitively", () => {
    expect(findWikiNote(notes, "笔记")?.path).toBe("folder/笔记.md");
    expect(findWikiNote(notes, "另一篇")?.path).toBe("other/笔记.md");
    expect(findWikiNote(notes, "别名")?.path).toBe("other/笔记.md");
    expect(findWikiNote(notes, " 不存在 ")).toBeNull();
  });
  test("resolved-styling keys agree with click resolution", () => {
    const keys = new Set(notes.flatMap(wikiNoteKeys));
    for (const target of ["folder/笔记", "笔记.md", "另一篇", "别名", "./other/笔记"]) {
      expect(keys.has(normalizeWikiTarget(target))).toBe(true);
      expect(findWikiNote(notes, target)).not.toBeNull();
    }
    expect(keys.has(normalizeWikiTarget("不存在"))).toBe(false);
  });
  test("attachments resolve by path, then basename", () => {
    expect(findWikiAttachment(attachments, "Assets/paper.pdf")?.path).toBe("Assets/paper.pdf");
    expect(findWikiAttachment(attachments, "paper.pdf")?.path).toBe("Assets/paper.pdf");
    expect(findWikiAttachment(attachments, "missing.pdf")).toBeNull();
  });
});

describe("wikiClickAction", () => {
  const action = (target: string) => wikiClickAction({ notes, attachments, target });
  test("existing note and attachment open", () => {
    expect(action("folder/笔记")).toEqual({ kind: "note", path: "folder/笔记.md" });
    expect(action("paper.pdf")).toEqual({ kind: "asset", path: "Assets/paper.pdf" });
  });
  test("unresolved note-like target prompts, never creates silently", () => {
    expect(action("新笔记")).toEqual({ kind: "missing-note", title: "新笔记" });
    expect(action("新笔记.md")).toEqual({ kind: "missing-note", title: "新笔记" });
    // A numeric suffix is a note title, not a file extension.
    expect(action("2025.02")).toEqual({ kind: "missing-note", title: "2025.02" });
  });
  test("missing-note draft preselects the target folder or the fallback", () => {
    expect(missingNoteDraft("folder/新笔记", "")).toEqual({
      title: "新笔记",
      defaultFolder: "folder",
    });
    expect(missingNoteDraft("新笔记", "当前目录")).toEqual({
      title: "新笔记",
      defaultFolder: "当前目录",
    });
    expect(missingNoteDraft("新笔记", "")).toEqual({
      title: "新笔记",
      defaultFolder: "",
    });
  });
  test("unresolved file-like target reports missing instead of creating/opening dead URL", () => {
    expect(action("missing.pdf")).toEqual({ kind: "missing-asset", target: "missing.pdf" });
    expect(action("missing.png").kind).toBe("missing-asset");
    expect(isAttachmentLikeTarget("a.md")).toBe(false);
    expect(isAttachmentLikeTarget("2024.01")).toBe(false);
  });
});

describe("decideEmbedTap", () => {
  const kinds: EmbedTapKind[] = ["image", "mediaEmbed", "noteEmbed", "attachment"];
  test("reading activates every embed kind on the first tap", () => {
    for (const kind of kinds) {
      expect(decideEmbedTap(kind, true, true, false)).toBe("activate");
      expect(decideEmbedTap(kind, true, false, false)).toBe("activate");
      expect(decideEmbedTap(kind, true, true, true)).toBe("activate");
    }
  });
  test("editing keeps touch two-stage and desktop default", () => {
    for (const kind of kinds) {
      expect(decideEmbedTap(kind, false, true, false)).toBe("select");
      expect(decideEmbedTap(kind, false, true, true)).toBe("edit");
      expect(decideEmbedTap(kind, false, false, false)).toBe("default");
      expect(decideEmbedTap(kind, false, false, true)).toBe("default");
    }
  });
});

describe("normalizeLinkCardUrl", () => {
  test("web URLs and bare domains commit", () => {
    expect(normalizeLinkCardUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(normalizeLinkCardUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeLinkCardUrl(" www.example.com ")).toBe("https://www.example.com");
  });
  test("non-web schemes and relatives refuse", () => {
    expect(normalizeLinkCardUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkCardUrl("data:text/html,x")).toBeNull();
    expect(normalizeLinkCardUrl("mailto:a@b.c")).toBeNull();
    expect(normalizeLinkCardUrl("/local/path")).toBeNull();
    expect(normalizeLinkCardUrl("")).toBeNull();
  });
});

describe("wikilink alias parsing (display text vs target)", () => {
  const manager = new MarkdownManager({
    extensions: buildExtensions(fakeHostRef()),
    indentation: { style: "space", size: 2 },
  });
  const firstInline = (src: string) => {
    const doc = manager.parse(src) as {
      content: { content?: { type: string; attrs?: Record<string, unknown> }[] }[];
    };
    return doc.content[0].content?.find((node) => node.type.startsWith("wiki"));
  };
  test("[[笔记|显示文本]] keeps target and alias apart", () => {
    const node = firstInline("见 [[folder/笔记|显示文本]] 尾");
    expect(node?.type).toBe("wikiLink");
    expect(node?.attrs?.target).toBe("folder/笔记");
    expect(node?.attrs?.alias).toBe("显示文本");
  });
  test("![[附件|说明]] keeps target and alias apart", () => {
    const node = firstInline("![[paper.pdf|说明]]");
    expect(node?.type).toBe("wikiEmbed");
    expect(node?.attrs?.target).toBe("paper.pdf");
    expect(node?.attrs?.alias).toBe("说明");
  });
});
