import { describe, expect, test } from "bun:test";
import { allFolderPaths, buildTree } from "@/lib/fileTree";
import type { NoteSummary } from "@/lib/types";

function note(path: string, title: string): NoteSummary {
  return {
    id: path,
    path,
    title,
    frontmatter_format: "yaml",
    tags: [],
    dates: [],
    links: [],
  };
}

describe("buildTree", () => {
  test("nests notes by folder, keeps empty folders, sorts dirs and notes", () => {
    const tree = buildTree(
      [note("b/zeta.md", "Zeta"), note("a/alpha.md", "Alpha"), note("root.md", "Root")],
      ["empty", "a"],
    );
    expect(tree.dirs.map((dir) => dir.path)).toEqual(["a", "b", "empty"]);
    expect(tree.notes.map((item) => item.title)).toEqual(["Root"]);
    expect(tree.dirs[0].notes.map((item) => item.title)).toEqual(["Alpha"]);
    expect(allFolderPaths(tree)).toEqual(["a", "b", "empty"]);
  });

  test("creates intermediate folders and lists them depth-first", () => {
    const tree = buildTree([note("a/b/c/deep.md", "Deep")], []);
    expect(allFolderPaths(tree)).toEqual(["a", "a/b", "a/b/c"]);
  });
});
