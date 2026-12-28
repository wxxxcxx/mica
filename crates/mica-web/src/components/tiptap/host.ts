// EditorHost: the single adapter seam between the block editor and
// whoever hosts it (ADR 0019 editor, hosted by EditorView).
//
// Everything the editor needs from its host — session state, the
// document binding, vault data/capabilities, UI callbacks, and the
// two session commands that used to travel over window events
// (link-editor dialog, source-mode toggle) — is declared here, once,
// grouped by concern. Extensions, menus, overlays and dialogs only
// ever see this interface; they never import the API client.
//
// Two adapters implement it: EditorView's real adapter
// (pages/editorViewHost.ts) and the test fake (tests/fakeHost.ts).
// Extensions receive a ref to the host so callbacks always reach the
// current note's host after a note switch, without rebuilding the
// editor.
//
// Language, preferences and toasts are ambient environment state and
// deliberately not part of this interface: components read them via
// useTranslation/usePreferences/useToast (app/preferences.tsx,
// lib/toast.ts), non-React code via trCurrent/getPrefs/getLang/
// showToast at call time.
import type { AttachmentInfo, NoteSummary } from "@/lib/types";

export type EditorHost = {
  /** Per-note session state, re-read on every render. */
  session: {
    /** Page-level reading mode: view-only, no document edits. */
    readOnly: boolean;
    /** Note path; changing it remounts the editor with the new body. */
    notePath: string;
  };
  /** The document binding: body Markdown in, edited Markdown out.
   *  onChange fires only after an actual document edit. */
  document: {
    value: string;
    onChange: (markdown: string) => void;
  };
  /** Vault data the editor renders from, plus the narrow write/read
   *  capabilities it may invoke. No raw API surface leaks past here. */
  vault: {
    notes: NoteSummary[];
    attachments: AttachmentInfo[];
    templates: { name: string; description?: string }[];
    isWikiResolved: (target: string) => boolean;
    /** Display/download URL for an embed target, resolved against
     *  the known attachments and the current note's directory. */
    resolveAssetUrl: (target: string) => string;
    loadTemplateContent: (name: string) => Promise<string | null>;
    /** Read-only excerpt of an embedded note; null when unresolvable. */
    loadNotePreview: (target: string) => Promise<string | null>;
    /** Upload files, returning the vault paths they landed at. */
    uploadFiles: (files: File[]) => Promise<string[]>;
    /** Create a note (block → page conversion); returns its path. */
    createNote: (input: { title: string; body: string }) => Promise<{ path: string }>;
    deleteNote: (path: string) => Promise<void>;
    /** Append Markdown to the end of another note (move block). */
    appendToNote: (path: string, appended: string) => Promise<void>;
    /** Undo a previous appendToNote of exactly `appended`, when the
     *  target still ends with it. False when it no longer does (or
     *  the rollback request failed) and a copy remains behind. */
    undoAppendToNote: (path: string, appended: string) => Promise<boolean>;
  };
  /** Host UI the editor asks for; the editor owns no navigation. */
  ui: {
    openWiki: (target: string, embed: boolean) => void;
    openTag: (tag: string) => void;
  };
  /** Session commands. toggleSource is provided by the host page;
   *  openLinkEditor is a slot the editor shell registers its
   *  link-dialog opener into (the dialog and its guards live inside
   *  the editor), invoked by the Mod-k keymap. */
  commands: {
    toggleSource: () => void;
    openLinkEditor: () => void;
    registerLinkEditor: (open: (() => void) | null) => void;
  };
};

/** Live host handed to extensions/menus: `current` is replaced on
 *  every host render, so long-lived extension closures stay current. */
export type EditorHostRef = { current: EditorHost };
