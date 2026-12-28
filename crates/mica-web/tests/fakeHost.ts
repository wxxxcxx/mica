// Test adapter for the EditorHost seam (src/components/tiptap/host.ts):
// a complete, inert host so editor tests build the real extension set
// with one fake object instead of hand-assembling props + ctx casts.
// Override only the group fields a test actually exercises.
import type { EditorHost, EditorHostRef } from "../src/components/tiptap/host";

export type FakeHostOverrides = {
  session?: Partial<EditorHost["session"]>;
  document?: Partial<EditorHost["document"]>;
  vault?: Partial<EditorHost["vault"]>;
  ui?: Partial<EditorHost["ui"]>;
  commands?: Partial<EditorHost["commands"]>;
};

export function fakeHost(overrides: FakeHostOverrides = {}): EditorHost {
  let linkEditor: (() => void) | null = null;
  const base: EditorHost = {
    session: {
      readOnly: false,
      notePath: "test.md",
    },
    document: {
      value: "",
      onChange: () => undefined,
    },
    vault: {
      notes: [],
      attachments: [],
      templates: [],
      isWikiResolved: () => true,
      resolveAssetUrl: (target) => `/api/asset/${target}`,
      loadTemplateContent: async () => null,
      loadNotePreview: async () => null,
      uploadFiles: async () => [],
      createNote: async () => ({ path: "created.md" }),
      deleteNote: async () => undefined,
      appendToNote: async () => undefined,
      undoAppendToNote: async () => true,
    },
    ui: {
      openWiki: () => undefined,
      openTag: () => undefined,
    },
    commands: {
      toggleSource: () => undefined,
      openLinkEditor: () => linkEditor?.(),
      registerLinkEditor: (open) => {
        linkEditor = open;
      },
    },
  };
  return {
    session: { ...base.session, ...overrides.session },
    document: { ...base.document, ...overrides.document },
    vault: { ...base.vault, ...overrides.vault },
    ui: { ...base.ui, ...overrides.ui },
    commands: { ...base.commands, ...overrides.commands },
  };
}

export function fakeHostRef(overrides: FakeHostOverrides = {}): EditorHostRef {
  return { current: fakeHost(overrides) };
}
