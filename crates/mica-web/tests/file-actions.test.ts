import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { toast as sonnerToast } from "sonner";
import { getPrefs, setPrefs } from "@/lib/prefs";
import {
  executeFileEntryIntent,
  isMoveTargetAllowed,
  moveDestination,
  moveTargets,
  type FileEntryApi,
  type FileEntryDeps,
  type FileEntryIntent,
} from "@/lib/fileActions";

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

describe("moveTargets", () => {
  const folders = ["a", "a/b", "a/b/c", "a2", "a2/b", "z"];
  test("folder move excludes itself and every descendant", () => {
    expect(moveTargets(folders, "a", true)).toEqual(["a2", "a2/b", "z"]);
    expect(moveTargets(folders, "a/b", true)).toEqual(["a", "a2", "a2/b", "z"]);
  });
  test("prefix-sibling folders are not descendants", () => {
    expect(isMoveTargetAllowed("a", true, "a2")).toBe(true);
    expect(isMoveTargetAllowed("a", true, "a2/b")).toBe(true);
    expect(isMoveTargetAllowed("a", true, "a")).toBe(false);
    expect(isMoveTargetAllowed("a", true, "a/b")).toBe(false);
    expect(isMoveTargetAllowed("a", true, "")).toBe(true);
  });
  test("note move offers every folder", () => {
    expect(moveTargets(folders, "a/note.md", false)).toEqual(folders);
  });
});

// fileActions shows toasts through the lib/toast singleton (sonner);
// spy on sonner so toast ordering lands in the same effect log.
const originalPrefs = getPrefs();
let toastLog: string[] | null = null;
const successSpy = spyOn(sonnerToast, "success").mockImplementation(((text: string) => {
  toastLog?.push(`toast:success:${text}`);
  return "";
}) as never);
const errorSpy = spyOn(sonnerToast, "error").mockImplementation(((text: string) => {
  toastLog?.push(`toast:error:${text}`);
  return "";
}) as never);
afterAll(() => {
  successSpy.mockRestore();
  errorSpy.mockRestore();
  toastLog = null;
  setPrefs(originalPrefs);
});

/** Fake api + effect log, so intent -> api mapping and the
 *  toast/close/refresh ordering are asserted together. */
function harness(failWith?: Error) {
  setPrefs({ ...getPrefs(), language: "en" });
  const calls: string[] = [];
  toastLog = calls;
  const record =
    (name: string, result: unknown = {}) =>
    async (...args: unknown[]) => {
      calls.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
      if (failWith) throw failWith;
      return result;
    };
  const api = {
    renamePath: record("renamePath"),
    renameTitle: record("renameTitle"),
    move: record("move"),
    deleteNote: record("deleteNote"),
    deleteFolder: record("deleteFolder"),
    setFolderIcon: record("setFolderIcon"),
    saveTemplate: record("saveTemplate"),
    favoriteNote: record("favoriteNote"),
    duplicateNote: record("duplicateNote", { path: "a/note copy.md" }),
    createFolder: record("createFolder"),
    createNote: record("createNote", { path: "a/new.md" }),
  } as unknown as FileEntryApi;
  const deps: FileEntryDeps = {
    api,
    refresh: () => calls.push("refresh"),
    open: (path) => calls.push(`open:${path}`),
  };
  const run = (intent: FileEntryIntent) =>
    executeFileEntryIntent(intent, deps, () => calls.push("close"));
  return { calls, run };
}

describe("executeFileEntryIntent", () => {
  test("rename-folder joins the parent path, toast -> close -> refresh", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "rename-folder", path: "a/dir", name: " renamed " })).toBe("done");
    expect(calls).toEqual([
      'renamePath("a/dir","a/renamed")',
      "toast:success:Folder renamed",
      "close",
      "refresh",
    ]);
  });

  test("rename-folder at root and unchanged/blank names are no-ops", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "rename-folder", path: "dir", name: "dir" })).toBe("noop");
    expect(await run({ type: "rename-folder", path: "a/dir", name: "  " })).toBe("noop");
    expect(calls).toEqual([]);
    expect(await run({ type: "rename-folder", path: "dir", name: "new" })).toBe("done");
    expect(calls[0]).toBe('renamePath("dir","new")');
  });

  test("rename-note renames the title only", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "rename-note", path: "a/note.md", title: "New title" })).toBe("done");
    expect(calls).toEqual([
      'renameTitle("a/note.md","New title")',
      "toast:success:Title updated",
      "close",
      "refresh",
    ]);
    expect(await run({ type: "rename-note", path: "a/note.md", title: " " })).toBe("noop");
  });

  test("move folder passes the full destination (the old tree bug)", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "move", path: "a/dir", isFolder: true, targetFolder: "b" })).toBe("done");
    expect(calls[0]).toBe('move("a/dir","b/dir")');
    expect(await run({ type: "move", path: "a/dir", isFolder: true, targetFolder: "" })).toBe("done");
    expect(calls).toContain('move("a/dir","dir")');
  });

  test("move note passes the target folder", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "move", path: "a/note.md", isFolder: false, targetFolder: "b" })).toBe("done");
    expect(calls[0]).toBe('move("a/note.md","b")');
  });

  test("move into own descendant is rejected before the api", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "move", path: "a", isFolder: true, targetFolder: "a/b" })).toBe("failed");
    expect(calls).toEqual(["toast:error:Cannot move a folder into itself"]);
    expect(await run({ type: "move", path: "a", isFolder: true, targetFolder: "a" })).toBe("noop");
    expect(calls).toHaveLength(1);
  });

  test("delete maps folder/note to their endpoints", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "delete", path: "a/dir", isFolder: true })).toBe("done");
    expect(await run({ type: "delete", path: "a/note.md", isFolder: false })).toBe("done");
    expect(calls).toEqual([
      'deleteFolder("a/dir")',
      "toast:success:Moved to trash",
      "close",
      "refresh",
      'deleteNote("a/note.md")',
      "toast:success:Moved to trash",
      "close",
      "refresh",
    ]);
  });

  test("folder-icon sets, and blank/null clears", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "folder-icon", path: "a", icon: " 🚀 " })).toBe("done");
    expect(await run({ type: "folder-icon", path: "a", icon: "" })).toBe("done");
    expect(await run({ type: "folder-icon", path: "a", icon: null })).toBe("done");
    expect(calls).toEqual([
      'setFolderIcon("a","🚀")',
      "toast:success:Folder icon updated",
      "close",
      "refresh",
      'setFolderIcon("a",null)',
      "toast:success:Folder icon cleared",
      "close",
      "refresh",
      'setFolderIcon("a",null)',
      "toast:success:Folder icon cleared",
      "close",
      "refresh",
    ]);
  });

  test("save-template trims and rejects blank", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "save-template", path: "a/note.md", name: " daily " })).toBe("done");
    expect(calls[0]).toBe('saveTemplate("a/note.md","daily")');
    expect(await run({ type: "save-template", path: "a/note.md", name: "" })).toBe("noop");
  });

  test("favorite refreshes before its toast (unchanged ordering)", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "favorite", path: "a/note.md", favorite: true })).toBe("done");
    expect(calls).toEqual(['favoriteNote("a/note.md",true)', "refresh", "toast:success:Added to favorites"]);
  });

  test("duplicate refreshes, opens the copy, then toasts", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "duplicate", path: "a/note.md" })).toBe("done");
    expect(calls).toEqual([
      'duplicateNote("a/note.md")',
      "refresh",
      "open:a/note copy.md",
      "toast:success:Duplicate created",
    ]);
  });

  test("create-folder / create-note (note opens before toast)", async () => {
    const { calls, run } = harness();
    expect(await run({ type: "create-folder", path: "a/new" })).toBe("done");
    expect(
      await run({ type: "create-note", title: "", folder: "a", template: "daily" }),
    ).toBe("done");
    expect(calls).toEqual([
      'createFolder("a/new")',
      "toast:success:Folder created",
      "close",
      "refresh",
      'createNote({"folder":"a","template":"daily"})',
      "open:a/new.md",
      "toast:success:Note created",
      "close",
      "refresh",
    ]);
  });

  test("api failure toasts the error, skips close/refresh, reports failed", async () => {
    const { calls, run } = harness(new Error("disk full"));
    expect(await run({ type: "delete", path: "a/note.md", isFolder: false })).toBe("failed");
    expect(calls).toEqual(['deleteNote("a/note.md")', "toast:error:disk full"]);
  });

  test("rename failure keeps the dialog open (no close, no refresh)", async () => {
    const { calls, run } = harness(new Error("exists"));
    expect(await run({ type: "rename-folder", path: "a/dir", name: "b" })).toBe("failed");
    expect(calls).toEqual(['renamePath("a/dir","a/b")', "toast:error:exists"]);
  });
});
