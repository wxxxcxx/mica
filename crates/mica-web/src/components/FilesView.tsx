import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Clock,
  Copy,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  History,
  LayoutTemplate,
  MoreHorizontal,
  Move,
  Pencil,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { NoteSummary, TemplateInfo } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Dropdown, Modal } from "./ui";

type DirNode = { name: string; path: string; dirs: DirNode[]; notes: NoteSummary[] };

function buildTree(notes: NoteSummary[], folders: string[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], notes: [] };
  const map = new Map<string, DirNode>([["", root]]);
  const ensure = (path: string): DirNode => {
    const existing = map.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts[parts.length - 1] ?? path;
    const parent = ensure(parts.slice(0, -1).join("/"));
    const node: DirNode = { name, path, dirs: [], notes: [] };
    parent.dirs.push(node);
    map.set(path, node);
    return node;
  };
  for (const folder of folders) {
    if (folder.trim()) ensure(folder);
  }
  for (const note of notes) {
    const path = note.path || note.id;
    const idx = path.lastIndexOf("/");
    const folder = idx === -1 ? "" : path.slice(0, idx);
    ensure(folder).notes.push(note);
  }
  const sortNode = (node: DirNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.notes.sort((a, b) => a.title.localeCompare(b.title));
    node.dirs.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

type RenameState = {
  kind: "note" | "dir";
  path?: string;
  value: string;
  isNew: boolean;
  parent?: string;
  template?: string;
};

type DialogState =
  | { kind: "move"; path: string; isFolder: boolean }
  | { kind: "delete"; path: string; isFolder: boolean; title: string }
  | { kind: "folder-icon"; path: string; value: string }
  | { kind: "save-template"; path: string; value: string }
  | { kind: "new-note-template"; parent: string; template: string };

const EMOJI_PRESETS = ["📁", "📂", "🚀", "📝", "💡", "⭐", "🔒", "🗂️", "📚", "🧪"];

export function FilesView({
  lang,
  prefs,
  notes,
  folders,
  folderIcons,
  templates,
  selected,
  currentDir,
  onCurrentDirChange,
  onOpenNote,
  onRefresh,
  onOpenHistory,
  onToast,
}: {
  lang: Lang;
  prefs: Prefs;
  notes: NoteSummary[];
  folders: string[];
  folderIcons: Record<string, string>;
  templates: TemplateInfo[];
  selected: string | null;
  // Controlled by App so folder drilling lives on the navigation stack.
  currentDir: string | null;
  onCurrentDirChange: (dir: string | null, opts?: { replace?: boolean }) => void;
  onOpenNote: (path: string) => void;
  onRefresh: () => void;
  onOpenHistory: (path: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const tree = useMemo(() => buildTree(notes, folders), [notes, folders]);
  const allFolders = useMemo(() => {
    const out: string[] = [];
    const walk = (node: DirNode) => {
      for (const dir of node.dirs) {
        out.push(dir.path);
        walk(dir);
      }
    };
    walk(tree);
    return out;
  }, [tree]);
  const [renaming, setRename] = useState<RenameState | null>(null);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const longPressRef = useRef<{ timer: number | null; x: number; y: number }>({ timer: null, x: 0, y: 0 });
  const suppressClickRef = useRef(false);
  const renameDoneRef = useRef(false);
  const pageRef = useRef<HTMLDivElement>(null);

  // A directory that vanished (deleted/renamed elsewhere) resets to the
  // root by replacing the current stack entry, not by pushing a new one.
  useEffect(() => {
    if (currentDir && folders.length > 0 && !folders.includes(currentDir)) {
      onCurrentDirChange(null, { replace: true });
    }
  }, [currentDir, folders, onCurrentDirChange]);

  useEffect(() => {
    if (!renaming) return;
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
      renameInputRef.current?.scrollIntoView({ block: "nearest" });
    });
  }, [renaming?.isNew, renaming?.path, renaming?.kind]);

  useEffect(() => {
    const clear = () => {
      if (longPressRef.current.timer !== null) {
        window.clearTimeout(longPressRef.current.timer);
        longPressRef.current.timer = null;
      }
    };
    return clear;
  }, []);

  function currentDirNode(): DirNode | null {
    if (!currentDir) return null;
    let found: DirNode | null = null;
    const walk = (node: DirNode) => {
      if (node.path === currentDir) found = node;
      else node.dirs.forEach(walk);
    };
    walk(tree);
    return found;
  }

  function breadcrumbChain(): DirNode[] {
    const chain: DirNode[] = [];
    if (!currentDir) return chain;
    const parts = currentDir.split("/");
    let path = "";
    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      let node: DirNode | null = null;
      const walk = (item: DirNode) => {
        if (item.path === path) node = item;
        else item.dirs.forEach(walk);
      };
      walk(tree);
      if (node) chain.push(node);
    }
    return chain;
  }

  function dirCounts(node: DirNode): { notes: number; dirs: number } {
    let noteCount = node.notes.length;
    for (const dir of node.dirs) noteCount += dirCounts(dir).notes;
    return { notes: noteCount, dirs: node.dirs.length };
  }

  function startLongPress(event: React.PointerEvent, key: string) {
    if (event.pointerType === "mouse") return;
    const timer = window.setTimeout(() => {
      longPressRef.current.timer = null;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 500);
      setMenuPath(key);
    }, 550);
    longPressRef.current = { timer, x: event.clientX, y: event.clientY };
  }

  function moveLongPress(event: React.PointerEvent) {
    if (longPressRef.current.timer === null) return;
    if (Math.hypot(event.clientX - longPressRef.current.x, event.clientY - longPressRef.current.y) > 10) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current.timer = null;
    }
  }

  function endLongPress() {
    if (longPressRef.current.timer !== null) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current.timer = null;
    }
  }

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true);
    try {
      await action();
      onToast(success, "success");
      setDialog(null);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "操作失败", "Operation failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  function startNew(kind: "note" | "dir", parent: string) {
    setMenuPath(null);
    renameDoneRef.current = false;
    if (kind === "note" && prefs.newNoteTemplatePicker) {
      setDialog({ kind: "new-note-template", parent, template: "" });
      return;
    }
    setRename({
      kind,
      isNew: true,
      parent,
      value: kind === "dir" ? tr(lang, "新建目录", "New folder") : "",
    });
  }

  function commitRename(state: RenameState) {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    const name = state.value.trim();
    setRename(null);
    if (!name) return;
    if (state.isNew && state.kind === "dir") {
      const path = state.parent ? `${state.parent}/${name}` : name;
      void run(() => apiClient.createFolder(path).then(() => undefined), tr(lang, "已创建目录", "Folder created"));
      return;
    }
    if (state.isNew && state.kind === "note") {
      void run(
        async () => {
          const created = await apiClient.createNote({
            title: name,
            folder: state.parent || undefined,
            template: state.template || undefined,
          });
          onOpenNote(created.path);
        },
        tr(lang, "已创建笔记", "Note created"),
      );
      return;
    }
    if (state.kind === "dir" && state.path) {
      const old = state.path;
      const parent = old.includes("/") ? old.slice(0, old.lastIndexOf("/")) : "";
      const target = parent ? `${parent}/${name}` : name;
      if (target === old) return;
      void run(() => apiClient.renamePath(old, target).then(() => undefined), tr(lang, "目录已重命名", "Folder renamed"));
      return;
    }
    if (state.kind === "note" && state.path) {
      void run(() => apiClient.renameTitle(state.path!, name).then(() => undefined), tr(lang, "标题已更新", "Title updated"));
    }
  }

  async function moveToFolder(path: string, isFolder: boolean, targetFolder: string) {
    const basename = path.split("/").pop() ?? path;
    if (isFolder) {
      if (path === targetFolder) return;
      if (targetFolder.startsWith(`${path}/`)) {
        onToast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
        return;
      }
      const destination = targetFolder ? `${targetFolder}/${basename}` : basename;
      void run(() => apiClient.move(path, destination).then(() => undefined), tr(lang, "已移动", "Moved"));
      return;
    }
    const destination = targetFolder || basename;
    void run(() => apiClient.move(path, destination).then(() => undefined), tr(lang, "已移动", "Moved"));
  }

  async function toggleFavorite(note: NoteSummary) {
    try {
      await apiClient.favoriteNote(note.path, !note.favorite);
      onRefresh();
      onToast(
        note.favorite ? tr(lang, "已取消收藏", "Removed from favorites") : tr(lang, "已加入收藏", "Added to favorites"),
        "success",
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "收藏失败", "Favorite failed"), "error");
    }
  }

  async function duplicateNote(path: string) {
    try {
      const created = await apiClient.duplicateNote(path);
      onRefresh();
      onOpenNote(created.path);
      onToast(tr(lang, "已创建副本", "Duplicate created"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "创建副本失败", "Duplicate failed"), "error");
    }
  }

  const dir = currentDirNode();
  const dirs = dir ? dir.dirs : tree.dirs;
  const dirNotes = dir ? dir.notes : tree.notes;
  const favorites = useMemo(
    () => notes.filter((note) => note.favorite),
    [notes],
  );
  const recent = useMemo(
    () =>
      [...notes]
        .sort((a, b) => String(b.updated ?? b.created ?? "").localeCompare(String(a.updated ?? a.created ?? "")))
        .slice(0, 8),
    [notes],
  );
  const chain = breadcrumbChain();

  function renderRenameRow() {
    if (!renaming?.isNew) return null;
    return (
      <div className="file-row file-row-new">
        <span className="fr-tile" aria-hidden="true">
          {renaming.kind === "dir" ? <FolderPlus className="size-5" /> : <FilePlus2 className="size-5" />}
        </span>
        <input
          ref={renameInputRef}
          className="files-rename"
          value={renaming.value}
          aria-label={renaming.kind === "dir" ? tr(lang, "目录名称", "Folder name") : tr(lang, "笔记标题", "Note title")}
          placeholder={
            renaming.kind === "dir"
              ? tr(lang, "目录名称", "Folder name")
              : tr(lang, "笔记标题", "Note title")
          }
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setRename({ ...renaming, value: event.target.value })}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commitRename(renaming);
            } else if (event.key === "Escape") {
              event.preventDefault();
              renameDoneRef.current = true;
              setRename(null);
            }
          }}
          onBlur={() => {
            if (!renameDoneRef.current && renaming) commitRename(renaming);
          }}
        />
      </div>
    );
  }

  function renderMenu(kind: "note" | "dir", path: string, note?: NoteSummary) {
    const key = `${kind}:${path}`;
    return (
      <Dropdown open={menuPath === key} onClose={() => setMenuPath(null)} className="context-menu files-menu">
        {kind === "dir" ? (
          <>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                renameDoneRef.current = false;
                setRename({ kind: "dir", path, value: path.split("/").pop() ?? path, isNew: false });
              }}
            >
              <Pencil className="size-3.5" /> {tr(lang, "重命名目录", "Rename folder")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                startNew("note", path);
                onCurrentDirChange(path);
              }}
            >
              <FilePlus2 className="size-3.5" /> {tr(lang, "新建笔记", "New note")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                startNew("dir", path);
                onCurrentDirChange(path);
              }}
            >
              <FolderPlus className="size-3.5" /> {tr(lang, "新建文件夹", "New folder")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "folder-icon", path, value: folderIcons[path] ?? "" });
              }}
            >
              <Sparkles className="size-3.5" /> {tr(lang, "更换图标", "Change icon")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "move", path, isFolder: true });
              }}
            >
              <Move className="size-3.5" /> {tr(lang, "移动目录到…", "Move folder to…")}
            </button>
            <div className="menu-sep" />
            <button
              type="button"
              className="menu-item danger"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "delete", path, isFolder: true, title: path.split("/").pop() ?? path });
              }}
            >
              <Trash2 className="size-3.5" /> {tr(lang, "删除目录", "Delete folder")}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                renameDoneRef.current = false;
                if (note) setRename({ kind: "note", path, value: note.title, isNew: false });
              }}
            >
              <Pencil className="size-3.5" /> {tr(lang, "重命名", "Rename")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "move", path, isFolder: false });
              }}
            >
              <Move className="size-3.5" /> {tr(lang, "移动到目录…", "Move to folder…")}
            </button>
            {note && (
              <button type="button" className="menu-item" onClick={() => { setMenuPath(null); void toggleFavorite(note); }}>
                <Star className={cn("size-3.5", note.favorite && "fill-current text-[var(--brand3)]")} />
                {note.favorite ? tr(lang, "取消收藏", "Remove favorite") : tr(lang, "加入收藏", "Add favorite")}
              </button>
            )}
            <button type="button" className="menu-item" onClick={() => { setMenuPath(null); void duplicateNote(path); }}>
              <Copy className="size-3.5" /> {tr(lang, "创建副本", "Duplicate")}
            </button>
            <button type="button" className="menu-item" onClick={() => { setMenuPath(null); onOpenHistory(path); }}>
              <History className="size-3.5" /> {tr(lang, "版本历史", "Version history")}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "save-template", path, value: path.split("/").pop()?.replace(/\.md$/i, "") ?? "" });
              }}
            >
              <LayoutTemplate className="size-3.5" /> {tr(lang, "存为模板", "Save as template")}
            </button>
            <div className="menu-sep" />
            <button
              type="button"
              className="menu-item danger"
              onClick={() => {
                setMenuPath(null);
                setDialog({ kind: "delete", path, isFolder: false, title: note?.title ?? path });
              }}
            >
              <Trash2 className="size-3.5" /> {tr(lang, "移到回收站", "Move to trash")}
            </button>
          </>
        )}
      </Dropdown>
    );
  }

  return (
    <div className="files-page" ref={pageRef}>
      {!dir && (
        <>
          <h2 className="files-sec-h">
            <Star className="size-4" /> {tr(lang, "收藏", "Favorites")}
            {favorites.length > 0 && <span className="cnt">{favorites.length}</span>}
          </h2>
          {favorites.length > 0 ? (
            <div className="files-rail">
              {favorites.map((note) => (
                <button key={note.path} type="button" className="rail-card" onClick={() => onOpenNote(note.path)}>
                  <span className="rc-icon" aria-hidden="true">{note.icon ?? "📝"}</span>
                  <span className="rc-t">{note.title || note.path}</span>
                  <span className="rc-m">{note.path}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="files-rail-empty">{tr(lang, "暂无收藏", "No favorites yet")}</p>
          )}
          <h2 className="files-sec-h">
            <Clock className="size-4" /> {tr(lang, "最近编辑", "Recently edited")}
          </h2>
          {recent.length > 0 ? (
            <div className="files-rail">
              {recent.map((note) => (
                <button key={note.path} type="button" className="rail-card" onClick={() => onOpenNote(note.path)}>
                  <span className="rc-icon" aria-hidden="true">{note.icon ?? "📝"}</span>
                  <span className="rc-t">{note.title || note.path}</span>
                  <span className="rc-m">{formatDisplay(note.updated ?? note.created, prefs)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="files-rail-empty">{tr(lang, "还没有笔记", "No notes yet")}</p>
          )}
        </>
      )}

      <div className="files-bar">
        <nav className="files-crumbs" aria-label={tr(lang, "文件夹路径", "Folder path")}>
          <button
            type="button"
            className={cn("fc", !dir && "cur")}
            onClick={() => onCurrentDirChange(null)}
          >
            <Folder className="size-4" /> {tr(lang, "文件", "Files")}
          </button>
          {chain.map((node, index) => (
            <span key={node.path} className="files-crumb-wrap">
              <span className="fc-sep" aria-hidden="true"><ChevronRight className="size-4" /></span>
              <button
                type="button"
                className={cn("fc", index === chain.length - 1 && "cur")}
                aria-current={index === chain.length - 1 ? "page" : undefined}
                onClick={() => onCurrentDirChange(node.path)}
              >
                {folderIcons[node.path] ?? ""} {node.name}
              </button>
            </span>
          ))}
        </nav>
        <span className="files-acts">
          <button type="button" className="btn btn-outline" onClick={() => startNew("dir", dir?.path ?? "")}>
            <FolderPlus className="size-4" /> {tr(lang, "新建目录", "New folder")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => startNew("note", dir?.path ?? "")}>
            <FilePlus2 className="size-4" /> {tr(lang, "新建笔记", "New note")}
          </button>
        </span>
      </div>

      <div className="files-list">
        {renderRenameRow()}
        {dirs.map((node) => {
          const counts = dirCounts(node);
          const key = `dir:${node.path}`;
          const isRenaming = renaming && !renaming.isNew && renaming.kind === "dir" && renaming.path === node.path;
          return (
            <div
              key={key}
              className="file-row"
              role="button"
              tabIndex={0}
              onPointerDown={(event) => startLongPress(event, key)}
              onPointerMove={moveLongPress}
              onPointerUp={endLongPress}
              onPointerCancel={endLongPress}
              onPointerLeave={endLongPress}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuPath(key);
              }}
              onClick={(event) => {
                if ((event.target as Element).closest(".files-menu, .files-rename, .fr-more")) return;
                if (suppressClickRef.current) return;
                if (!isRenaming) onCurrentDirChange(node.path);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onCurrentDirChange(node.path);
                }
              }}
            >
              <span className="fr-tile" aria-hidden="true">
                {folderIcons[node.path] ?? <Folder className="size-5" />}
              </span>
              {isRenaming && renaming ? (
                <input
                  ref={renameInputRef}
                  className="files-rename"
                  value={renaming.value}
                  aria-label={tr(lang, "目录名称", "Folder name")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setRename({ ...renaming, value: event.target.value })}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(renaming);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      renameDoneRef.current = true;
                      setRename(null);
                    }
                  }}
                  onBlur={() => {
                    if (!renameDoneRef.current && renaming) commitRename(renaming);
                  }}
                />
              ) : (
                <>
                  <span className="fr-main">
                    <span className="fr-t">{node.name}</span>
                    <span className="fr-m">
                      {tr(lang, `${counts.notes} 篇`, `${counts.notes} notes`)}
                      {counts.dirs > 0
                        ? tr(lang, ` · ${counts.dirs} 个子目录`, ` · ${counts.dirs} folders`)
                        : ""}
                    </span>
                  </span>
                  <span className="fr-chev" aria-hidden="true"><ChevronRight className="size-4" /></span>
                </>
              )}
              {!(isRenaming && renaming) && (
                <button
                  type="button"
                  className="icon-btn fr-more" data-dropdown-trigger aria-haspopup="menu"
                  title={tr(lang, "更多操作", "More actions")}
                  aria-label={tr(lang, "更多操作", "More actions")}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuPath(menuPath === key ? null : key);
                  }}
                >
                  <MoreHorizontal className="size-4" />
                </button>
              )}
              {renderMenu("dir", node.path)}
            </div>
          );
        })}
        {dirNotes.map((note) => {
          const path = note.path || note.id;
          const key = `note:${path}`;
          const isRenaming = renaming && !renaming.isNew && renaming.kind === "note" && renaming.path === path;
          return (
            <div
              key={key}
              className={cn("file-row", selected === path && "active")}
              role="button"
              tabIndex={0}
              onPointerDown={(event) => startLongPress(event, key)}
              onPointerMove={moveLongPress}
              onPointerUp={endLongPress}
              onPointerCancel={endLongPress}
              onPointerLeave={endLongPress}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuPath(key);
              }}
              onClick={(event) => {
                if ((event.target as Element).closest(".files-menu, .files-rename, .fr-more")) return;
                if (suppressClickRef.current) return;
                if (!isRenaming) onOpenNote(path);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onOpenNote(path);
                }
              }}
            >
              <span className="fr-tile" aria-hidden="true">{note.icon ?? <FileText className="size-5" />}</span>
              {isRenaming && renaming ? (
                <input
                  ref={renameInputRef}
                  className="files-rename"
                  value={renaming.value}
                  aria-label={tr(lang, "笔记名称", "Note title")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setRename({ ...renaming, value: event.target.value })}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(renaming);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      renameDoneRef.current = true;
                      setRename(null);
                    }
                  }}
                  onBlur={() => {
                    if (!renameDoneRef.current && renaming) commitRename(renaming);
                  }}
                />
              ) : (
                <>
                  <span className="fr-main">
                    <span className="fr-t">{note.title || path}</span>
                    <span className="fr-m">
                      {formatDisplay(note.updated ?? note.created, prefs)}
                      {note.tags.length > 0 ? ` · ${note.tags.slice(0, 3).map((tag) => `#${tag}`).join(" ")}` : ""}
                    </span>
                  </span>
                  {note.favorite && <span className="fr-star" aria-label={tr(lang, "已收藏", "Favorite")}><Star className="size-4" /></span>}
                </>
              )}
              {!(isRenaming && renaming) && (
                <button
                  type="button"
                  className="icon-btn fr-more" data-dropdown-trigger aria-haspopup="menu"
                  title={tr(lang, "更多操作", "More actions")}
                  aria-label={tr(lang, "更多操作", "More actions")}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuPath(menuPath === key ? null : key);
                  }}
                >
                  <MoreHorizontal className="size-4" />
                </button>
              )}
              {renderMenu("note", path, note)}
            </div>
          );
        })}
        {dirs.length === 0 && dirNotes.length === 0 && !renaming?.isNew && (
          <div className="files-empty">
            {dir ? tr(lang, "这个文件夹还是空的。", "This folder is empty.") : tr(lang, "还没有笔记。", "No notes yet.")}
            <br />
            <button type="button" className="btn btn-primary" onClick={() => startNew("note", dir?.path ?? "")}>
              <FilePlus2 className="size-4" /> {tr(lang, "新建笔记", "New note")}
            </button>
          </div>
        )}
      </div>
      <p className="files-foot">{tr(lang, "长按或点 ··· 可重命名、移动、删除", "Long-press or tap ··· to rename, move or delete")}</p>

      <Modal
        open={dialog?.kind === "new-note-template"}
        title={tr(lang, "新建笔记", "New note")}
        subtitle={
          dialog?.kind === "new-note-template" && dialog.parent
            ? tr(lang, `位置：${dialog.parent}`, `Location: ${dialog.parent}`)
            : tr(lang, "放在库根目录", "Saved at the vault root")
        }
        onClose={() => setDialog(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (dialog?.kind !== "new-note-template") return;
                const parent = dialog.parent;
                const template = dialog.template || undefined;
                setDialog(null);
                renameDoneRef.current = false;
                setRename({
                  kind: "note",
                  isNew: true,
                  parent,
                  template,
                  value: "",
                });
              }}
            >
              {tr(lang, "继续命名", "Name note")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "模板（可选）", "Template (optional)")}</label>
        <select
          className="setting-input"
          value={dialog?.kind === "new-note-template" ? dialog.template : ""}
          onChange={(event) => {
            if (dialog?.kind === "new-note-template") {
              setDialog({ ...dialog, template: event.target.value });
            }
          }}
        >
          <option value="">{tr(lang, "空白笔记", "Blank note")}</option>
          {templates.map((tpl) => (
            <option key={tpl.name} value={tpl.name}>
              {tpl.name}
              {tpl.description ? ` — ${tpl.description}` : ""}
            </option>
          ))}
        </select>
      </Modal>

      <Modal open={dialog?.kind === "move"} title={tr(lang, "移动到", "Move to")} onClose={() => setDialog(null)}>
        <div className="move-list">
          <button
            type="button"
            className="move-item"
            disabled={busy}
            onClick={() => {
              if (dialog?.kind !== "move") return;
              void moveToFolder(dialog.path, dialog.isFolder, "");
            }}
          >
            <Folder className="size-4" /> {tr(lang, "库根目录", "Vault root")}
          </button>
          {allFolders
            .filter((folder) => {
              if (dialog?.kind !== "move") return false;
              if (dialog.isFolder && (folder === dialog.path || folder.startsWith(`${dialog.path}/`))) return false;
              return true;
            })
            .map((folder) => (
              <button
                key={folder}
                type="button"
                className="move-item"
                disabled={busy}
                onClick={() => {
                  if (dialog?.kind !== "move") return;
                  void moveToFolder(dialog.path, dialog.isFolder, folder);
                }}
              >
                <span>{folderIcons[folder] ?? "📁"}</span> {folder}
              </button>
            ))}
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === "delete"}
        title={tr(lang, "移到回收站", "Move to trash")}
        onClose={() => setDialog(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                if (dialog?.kind !== "delete") return;
                if (dialog.isFolder) {
                  void run(() => apiClient.deleteFolder(dialog.path).then(() => undefined), tr(lang, "已移到回收站", "Moved to trash"));
                } else {
                  void run(() => apiClient.deleteNote(dialog.path).then(() => undefined), tr(lang, "已移到回收站", "Moved to trash"));
                }
              }}
            >
              {tr(lang, "移到回收站", "Move to trash")}
            </button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted-foreground)]">
          {tr(lang, "移到回收站后可以随时恢复。", "You can restore it from the trash at any time.")}
        </p>
      </Modal>

      <Modal
        open={dialog?.kind === "folder-icon"}
        title={tr(lang, "更换目录图标", "Change folder icon")}
        subtitle={dialog?.kind === "folder-icon" ? dialog.path : undefined}
        onClose={() => setDialog(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy}
              onClick={() => {
                if (dialog?.kind !== "folder-icon") return;
                void run(() => apiClient.setFolderIcon(dialog.path, null).then(() => undefined), tr(lang, "已清除目录图标", "Folder icon cleared"));
              }}
            >
              {tr(lang, "清除图标", "Clear")}
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                if (dialog?.kind !== "folder-icon") return;
                const value = dialog.value.trim();
                void run(
                  () => apiClient.setFolderIcon(dialog.path, value || null).then(() => undefined),
                  value ? tr(lang, "目录图标已更新", "Folder icon updated") : tr(lang, "已清除目录图标", "Folder icon cleared"),
                );
              }}
            >
              {tr(lang, "保存", "Save")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "图标（emoji 或短文本）", "Icon (emoji or short text)")}</label>
        <input
          className="setting-input"
          value={dialog?.kind === "folder-icon" ? dialog.value : ""}
          onChange={(event) => {
            if (dialog?.kind === "folder-icon") setDialog({ ...dialog, value: event.target.value });
          }}
          placeholder="📁"
          maxLength={16}
          autoFocus
        />
        <div className="emoji-presets">
          {EMOJI_PRESETS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={cn("emoji-preset", dialog?.kind === "folder-icon" && dialog.value === emoji && "active")}
              onClick={() => {
                if (dialog?.kind === "folder-icon") setDialog({ ...dialog, value: emoji });
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === "save-template"}
        title={tr(lang, "存为模板", "Save as template")}
        onClose={() => setDialog(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !(dialog?.kind === "save-template" && dialog.value.trim())}
              onClick={() => {
                if (dialog?.kind !== "save-template") return;
                void run(() => apiClient.saveTemplate(dialog.path, dialog.value.trim()).then(() => undefined), tr(lang, "已存为模板", "Saved as template"));
              }}
            >
              {tr(lang, "保存", "Save")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "模板名称", "Template name")}</label>
        <input
          className="setting-input"
          value={dialog?.kind === "save-template" ? dialog.value : ""}
          onChange={(event) => {
            if (dialog?.kind === "save-template") setDialog({ ...dialog, value: event.target.value });
          }}
          autoFocus
        />
      </Modal>
    </div>
  );
}
