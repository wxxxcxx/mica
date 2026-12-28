import { describe, expect, test } from "bun:test";
import { findNoteSummary, isNotePending, noteTitleFromPath } from "../src/lib/noteLoading";
import type { NoteSummary } from "../src/lib/types";

// Progressive note open: whatever the local note-list cache already
// holds (title/tags/icon/cover/excerpt/updated) placeholders the
// editor immediately on switch; only the body waits for the detail
// request. These pin the pure decisions behind that; the rendered
// timing is verified in headless Chromium with a delayed detail API.

const summary = (path: string): NoteSummary => ({
  id: path,
  path,
  title: path,
  frontmatter_format: "yaml",
  tags: ["t"],
  dates: [],
  links: [],
  excerpt: "body start",
});

describe("findNoteSummary", () => {
  test("returns the cached summary for the target path", () => {
    const notes = [summary("a.md"), summary("dir/b.md")];
    expect(findNoteSummary(notes, "dir/b.md")?.excerpt).toBe("body start");
  });

  test("null when the list has not loaded the note yet (cold deep link)", () => {
    expect(findNoteSummary([], "a.md")).toBeNull();
    expect(findNoteSummary([summary("a.md")], "missing.md")).toBeNull();
  });
});

describe("noteTitleFromPath", () => {
  test("file stem placeholders the title before any data arrives", () => {
    expect(noteTitleFromPath("研究/bm25 检索.md")).toBe("bm25 检索");
    expect(noteTitleFromPath("plain.md")).toBe("plain");
    expect(noteTitleFromPath("no-ext")).toBe("no-ext");
  });
});

describe("isNotePending", () => {
  test("switching: previous detail loaded, new one in flight", () => {
    expect(
      isNotePending({ targetPath: "b.md", loadedPath: "a.md", noteLoading: true }),
    ).toBe(true);
  });

  test("switching frame before the fetch effect flips loading", () => {
    // The previous note must never flash under the new URL.
    expect(
      isNotePending({ targetPath: "b.md", loadedPath: "a.md", noteLoading: false }),
    ).toBe(true);
  });

  test("first open while fetching", () => {
    expect(
      isNotePending({ targetPath: "a.md", loadedPath: null, noteLoading: true }),
    ).toBe(true);
  });

  test("loaded note matching the URL is not pending, even refetching", () => {
    expect(
      isNotePending({ targetPath: "a.md", loadedPath: "a.md", noteLoading: true }),
    ).toBe(false);
    expect(
      isNotePending({ targetPath: "a.md", loadedPath: "a.md", noteLoading: false }),
    ).toBe(false);
  });

  test("settled failure keeps the empty state, not a forever preview", () => {
    expect(
      isNotePending({ targetPath: "a.md", loadedPath: null, noteLoading: false }),
    ).toBe(false);
  });
});
