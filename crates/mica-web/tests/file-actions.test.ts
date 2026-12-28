import { describe, expect, test } from "bun:test";
import { moveDestination } from "@/lib/fileActions";

describe("moveDestination", () => {
  test("note into folder passes the folder (backend appends file name)", () => {
    expect(moveDestination("a/note.md", false, "b")).toBe("b");
    expect(moveDestination("a/note.md", false, "")).toBe("note.md");
  });
  test("folder into folder passes the full new path", () => {
    expect(moveDestination("a/dir", true, "b")).toBe("b/dir");
    expect(moveDestination("a/dir", true, "")).toBe("dir");
  });
});
