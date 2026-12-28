// EditorView's adapter for the EditorHost seam
// (components/tiptap/host.ts): the one place where editor-facing
// capabilities are bound to the API client and app state. The editor
// itself never imports apiClient; everything it may ask of the vault
// or the page is a narrow capability declared on EditorHost.
import { apiClient, encodePath } from "@/lib/api";
import { normalizeAssetTarget, resolveAssetPath } from "@/lib/assetResolve";
import { isRemoteUrl } from "@/lib/blockTools";
import type { Lang } from "@/lib/i18n";
import { stripFrontmatter } from "@/lib/markdown";
import type { Prefs } from "@/lib/prefs";
import type { AttachmentInfo, NoteSummary, TemplateInfo } from "@/lib/types";
import type { EditorHost } from "@/components/tiptap/host";

export type EditorViewHostDeps = {
  lang: Lang;
  readOnly: boolean;
  notePath: string;
  prefs: Prefs;
  value: string;
  onChange: (markdown: string) => void;
  notes: NoteSummary[];
  attachments: AttachmentInfo[];
  templates: TemplateInfo[];
  isWikiResolved: (target: string) => boolean;
  toast: EditorHost["ui"]["toast"];
  openWiki: EditorHost["ui"]["openWiki"];
  openTag: EditorHost["ui"]["openTag"];
  toggleSource: () => void;
  /** Stable slot for the editor shell's link-dialog opener; survives
   *  the host object being rebuilt on every EditorView render. */
  linkEditorRef: { current: (() => void) | null };
};

export function createEditorViewHost(deps: EditorViewHostDeps): EditorHost {
  const { notePath, notes, attachments, linkEditorRef } = deps;
  return {
    session: {
      lang: deps.lang,
      readOnly: deps.readOnly,
      notePath,
      prefs: deps.prefs,
    },
    document: {
      value: deps.value,
      onChange: deps.onChange,
    },
    vault: {
      notes,
      attachments,
      templates: deps.templates.map((t) => ({
        name: t.name,
        description: t.description,
      })),
      isWikiResolved: deps.isWikiResolved,
      resolveAssetUrl: (target) => {
        // A bare filename (`![[pic.png]]`, Obsidian style) or partial
        // path is resolved against the known attachments first; when
        // that misses (the file may live outside the attachments
        // directory), the note path rides along as `?from=` so the
        // backend can rank same-basename candidates across the whole
        // vault, nearest directory first. The Markdown target itself
        // is never rewritten.
        if (isRemoteUrl(target)) return target;
        const normalized = normalizeAssetTarget(target, notePath);
        const resolved = resolveAssetPath(
          normalized,
          notePath,
          attachments.map((attachment) => attachment.path),
        );
        if (resolved) return `/api/asset/${encodePath(resolved)}`;
        return `/api/asset/${encodePath(normalized)}?from=${encodeURIComponent(notePath)}`;
      },
      loadTemplateContent: async (name) => {
        try {
          const detail = await apiClient.template(name);
          return detail.content;
        } catch {
          return null;
        }
      },
      loadNotePreview: async (target) => {
        const wanted = target.trim().toLowerCase();
        const note = notes.find((entry) => {
          const stem = (entry.path.split("/").pop() ?? "").replace(/\.md$/i, "");
          return (
            stem.toLowerCase() === wanted ||
            entry.title.toLowerCase() === wanted ||
            (entry.aliases ?? []).some((alias) => alias.toLowerCase() === wanted)
          );
        });
        if (!note || note.path === notePath) return null;
        try {
          const detail = await apiClient.note(note.path);
          const body = stripFrontmatter(detail.content, detail.frontmatter_format).trim();
          return body.length > 600 ? `${body.slice(0, 600)}…` : body;
        } catch {
          return null;
        }
      },
      uploadFiles: async (files) => {
        const result = await apiClient.uploadAttachments(files);
        return result.files?.map((file) => file.path) ?? [result.path];
      },
      createNote: async ({ title, body }) => {
        const created = await apiClient.createNote({ title, body });
        return { path: created.path };
      },
      deleteNote: async (path) => {
        await apiClient.deleteNote(path);
      },
      appendToNote: async (path, appended) => {
        await apiClient.patchNote(path, { append: appended });
      },
      undoAppendToNote: async (path, appended) => {
        try {
          const detail = await apiClient.note(path);
          if (!detail.content.endsWith(appended)) return false;
          const restored = detail.content.slice(
            0,
            detail.content.length - appended.length,
          );
          await apiClient.patchNote(path, {
            body: stripFrontmatter(restored, detail.frontmatter_format),
            expected_hash: detail.content_hash,
          });
          return true;
        } catch {
          return false;
        }
      },
    },
    ui: {
      toast: deps.toast,
      openWiki: deps.openWiki,
      openTag: deps.openTag,
    },
    commands: {
      toggleSource: deps.toggleSource,
      openLinkEditor: () => linkEditorRef.current?.(),
      registerLinkEditor: (open) => {
        linkEditorRef.current = open;
      },
    },
  };
}
