// EditorHost seam: the fake adapter's command slot and overrides, and
// the EditorView adapter's pure capabilities (asset URL resolution,
// note-preview misses) without a server.
import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFS } from "../src/lib/prefs";
import { createEditorViewHost } from "../src/pages/editorViewHost";
import { fakeHost, fakeHostRef } from "./fakeHost";

describe("fakeHost", () => {
  test("link-editor command slot registers, fires, and clears", () => {
    const host = fakeHost();
    let opened = 0;
    host.commands.openLinkEditor(); // nothing registered: no-op
    host.commands.registerLinkEditor(() => {
      opened += 1;
    });
    host.commands.openLinkEditor();
    host.commands.registerLinkEditor(null);
    host.commands.openLinkEditor();
    expect(opened).toBe(1);
  });

  test("group overrides replace only their fields", () => {
    const hostRef = fakeHostRef({
      session: { lang: "zh", readOnly: true },
      commands: { toggleSource: () => undefined },
    });
    expect(hostRef.current.session.lang).toBe("zh");
    expect(hostRef.current.session.readOnly).toBe(true);
    expect(hostRef.current.session.notePath).toBe("test.md");
    expect(hostRef.current.vault.notes).toEqual([]);
  });
});

describe("createEditorViewHost", () => {
  const host = createEditorViewHost({
    lang: "en",
    readOnly: false,
    notePath: "notes/current.md",
    prefs: { ...DEFAULT_PREFS },
    value: "",
    onChange: () => undefined,
    notes: [
      {
        id: "1",
        path: "notes/current.md",
        title: "Current",
        frontmatter_format: "yaml",
        tags: [],
        dates: [],
        links: [],
      },
    ],
    attachments: [
      {
        path: "assets/pic.png",
        size: 1,
        kind: "image",
        referenced_by: [],
        is_orphan: false,
      },
    ],
    templates: [],
    isWikiResolved: () => false,
    toast: () => undefined,
    openWiki: () => undefined,
    openTag: () => undefined,
    toggleSource: () => undefined,
    linkEditorRef: { current: null },
  });

  test("resolveAssetUrl resolves bare names, falls back to ?from=, passes remote through", () => {
    expect(host.vault.resolveAssetUrl("pic.png")).toBe("/api/asset/assets/pic.png");
    expect(host.vault.resolveAssetUrl("missing.png")).toBe(
      "/api/asset/missing.png?from=notes%2Fcurrent.md",
    );
    expect(host.vault.resolveAssetUrl("https://example.com/x.png")).toBe(
      "https://example.com/x.png",
    );
  });

  test("loadNotePreview misses self and unknown targets without fetching", async () => {
    expect(await host.vault.loadNotePreview("Current")).toBeNull();
    expect(await host.vault.loadNotePreview("nope")).toBeNull();
  });

  test("link-editor slot is shared through the ref across host rebuilds", () => {
    const linkEditorRef: { current: (() => void) | null } = { current: null };
    const deps = {
      lang: "en" as const,
      readOnly: false,
      notePath: "a.md",
      prefs: { ...DEFAULT_PREFS },
      value: "",
      onChange: () => undefined,
      notes: [],
      attachments: [],
      templates: [],
      isWikiResolved: () => false,
      toast: () => undefined,
      openWiki: () => undefined,
      openTag: () => undefined,
      toggleSource: () => undefined,
      linkEditorRef,
    };
    let opened = 0;
    createEditorViewHost(deps).commands.registerLinkEditor(() => {
      opened += 1;
    });
    // A rebuilt host (next EditorView render) reaches the same slot.
    createEditorViewHost(deps).commands.openLinkEditor();
    expect(opened).toBe(1);
  });
});
