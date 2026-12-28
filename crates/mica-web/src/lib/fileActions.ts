import { tr, type Lang } from "@/lib/i18n";
import { errorMessage } from "./errorMessage";
import type { VaultCollection } from "./vaultStore";

/**
 * File-entry actions: the single seam behind the sidebar tree and the
 * files page. Surfaces describe *what* the user asked for as an intent;
 * this module owns the api mapping, guards, toast wording and the
 * toast/refresh ordering, so the two surfaces cannot drift apart again.
 */

export type Toast = (text: string, tone?: "info" | "error" | "success") => void;

/** A note or folder a menu/dialog acts on. */
export type FileEntry = {
  path: string;
  isFolder: boolean;
  /** Note title (rename seed); folders derive it from the path. */
  title?: string;
  favorite?: boolean;
};

export type FileEntryIntent =
  | { type: "rename-folder"; path: string; name: string }
  | { type: "rename-note"; path: string; title: string }
  | { type: "move"; path: string; isFolder: boolean; targetFolder: string }
  | { type: "delete"; path: string; isFolder: boolean }
  | { type: "folder-icon"; path: string; icon: string | null }
  | { type: "save-template"; path: string; name: string }
  | { type: "favorite"; path: string; favorite: boolean }
  | { type: "duplicate"; path: string }
  | { type: "create-folder"; path: string }
  | { type: "create-note"; title?: string; folder?: string; template?: string };

/** The slice of the api client these intents need (fakeable in tests). */
export type FileEntryApi = {
  renamePath: (from: string, to: string) => Promise<unknown>;
  renameTitle: (path: string, title: string) => Promise<unknown>;
  move: (from: string, to: string) => Promise<unknown>;
  deleteNote: (path: string) => Promise<unknown>;
  deleteFolder: (path: string) => Promise<unknown>;
  setFolderIcon: (path: string, icon: string | null) => Promise<unknown>;
  saveTemplate: (fromNote: string, name: string) => Promise<unknown>;
  favoriteNote: (path: string, favorite: boolean) => Promise<unknown>;
  duplicateNote: (path: string) => Promise<{ path: string }>;
  createFolder: (path: string) => Promise<unknown>;
  createNote: (body: { title?: string; folder?: string; template?: string }) => Promise<{ path: string }>;
};

export type FileEntryDeps = {
  api: FileEntryApi;
  lang: Lang;
  toast: Toast;
  /** Invalidate vault collections after a mutation; no scope = all. */
  refresh: (scope?: readonly VaultCollection[]) => void;
  /** Open a note (duplicate / create-note land on the new note). */
  open: (path: string) => void;
};

/** done: applied. noop: guard rejected it silently (nothing to toast).
 *  failed: api error already toasted; callers keep their dialog open. */
export type FileEntryResult = "done" | "noop" | "failed";

/** Destination path for moving an entry into a folder ("" = root).
 *  Notes may pass the folder itself (the backend appends the file
 *  name); folders must pass the full new path. */
export function moveDestination(path: string, isFolder: boolean, targetFolder: string): string {
  const basename = path.split("/").pop() ?? path;
  if (isFolder) return targetFolder ? `${targetFolder}/${basename}` : basename;
  return targetFolder || basename;
}

/** Folders a move dialog may offer: a folder can never move into
 *  itself or one of its descendants. Notes may move anywhere. */
export function moveTargets(allFolders: string[], path: string, isFolder: boolean): string[] {
  if (!isFolder) return allFolders;
  return allFolders.filter((folder) => folder !== path && !folder.startsWith(`${path}/`));
}

export function isMoveTargetAllowed(path: string, isFolder: boolean, targetFolder: string): boolean {
  return !isFolder || (targetFolder !== path && !targetFolder.startsWith(`${path}/`));
}

function parentOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/**
 * Execute one intent. `onCommitted` fires after the success toast and
 * before the refresh for dialog-backed intents, so the surface can
 * close its dialog at the same point the old per-surface run() did.
 */
export async function executeFileEntryIntent(
  intent: FileEntryIntent,
  deps: FileEntryDeps,
  onCommitted?: () => void,
): Promise<FileEntryResult> {
  const { api, lang, toast, refresh, open } = deps;
  // Dialog-backed intents: toast -> close -> refresh (the old run()).
  const committed = (success: string, scope?: readonly VaultCollection[]) => {
    toast(success, "success");
    onCommitted?.();
    refresh(scope);
  };
  try {
    switch (intent.type) {
      case "rename-folder": {
        const name = intent.name.trim();
        if (!name) return "noop";
        const parent = parentOf(intent.path);
        const target = parent ? `${parent}/${name}` : name;
        if (target === intent.path) return "noop";
        await api.renamePath(intent.path, target);
        committed(tr(lang, "目录已重命名", "Folder renamed"));
        return "done";
      }
      case "rename-note": {
        const title = intent.title.trim();
        if (!title) return "noop";
        await api.renameTitle(intent.path, title);
        committed(tr(lang, "标题已更新", "Title updated"));
        return "done";
      }
      case "move": {
        if (intent.path === intent.targetFolder) return "noop";
        if (!isMoveTargetAllowed(intent.path, intent.isFolder, intent.targetFolder)) {
          toast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
          return "failed";
        }
        await api.move(intent.path, moveDestination(intent.path, intent.isFolder, intent.targetFolder));
        committed(tr(lang, "已移动", "Moved"));
        return "done";
      }
      case "delete": {
        if (intent.isFolder) await api.deleteFolder(intent.path);
        else await api.deleteNote(intent.path);
        committed(tr(lang, "已移到回收站", "Moved to trash"));
        return "done";
      }
      case "folder-icon": {
        const icon = intent.icon?.trim() || null;
        await api.setFolderIcon(intent.path, icon);
        committed(
          icon
            ? tr(lang, "目录图标已更新", "Folder icon updated")
            : tr(lang, "已清除目录图标", "Folder icon cleared"),
        );
        return "done";
      }
      case "save-template": {
        const name = intent.name.trim();
        if (!name) return "noop";
        await api.saveTemplate(intent.path, name);
        committed(tr(lang, "已存为模板", "Saved as template"), ["templates"]);
        return "done";
      }
      case "favorite": {
        await api.favoriteNote(intent.path, intent.favorite);
        refresh(["notes"]);
        toast(
          intent.favorite
            ? tr(lang, "已加入收藏", "Added to favorites")
            : tr(lang, "已取消收藏", "Removed from favorites"),
          "success",
        );
        return "done";
      }
      case "duplicate": {
        const created = await api.duplicateNote(intent.path);
        refresh();
        open(created.path);
        toast(tr(lang, "已创建副本", "Duplicate created"), "success");
        return "done";
      }
      case "create-folder": {
        await api.createFolder(intent.path);
        committed(tr(lang, "已创建目录", "Folder created"));
        return "done";
      }
      case "create-note": {
        const created = await api.createNote({
          title: intent.title || undefined,
          folder: intent.folder || undefined,
          template: intent.template || undefined,
        });
        open(created.path);
        committed(tr(lang, "已创建笔记", "Note created"));
        return "done";
      }
    }
  } catch (err) {
    toast(errorMessage(err, fallbackFor(intent, lang)), "error");
    return "failed";
  }
}

function fallbackFor(intent: FileEntryIntent, lang: Lang): string {
  switch (intent.type) {
    case "move":
      return "Move failed";
    case "favorite":
      return "Favorite failed";
    case "duplicate":
      return "Duplicate failed";
    default:
      return tr(lang, "操作失败", "Operation failed");
  }
}
