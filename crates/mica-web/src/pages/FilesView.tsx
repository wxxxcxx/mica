import { useVaultContext, useNavigationContext, useEditorContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  MoreHorizontal,
  Star,
} from "lucide-react";
import type { FileEntry } from "@/lib/fileActions";
import type { VaultCollection } from "@/lib/vaultStore";
import type { NoteSummary } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { allFolderPaths, buildTree, type DirNode } from "@/lib/fileTree";
import { Dropdown } from "@/components/ui";
import { NewNoteModal } from "@/components/NewNoteModal";
import { FileEntryMenuItems, useFileEntryActions } from "@/components/FileEntryActions";
import { FilesDataSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";

type RenameState = {
  kind: "note" | "dir";
  path?: string;
  value: string;
  isNew: boolean;
  parent?: string;
  template?: string;
};

type DialogState = { kind: "new-note-template"; parent: string; template: string };

export function FilesView({ currentDir }: { currentDir: string | null }) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const editor = useEditorContext();
  const { collectionReady, notes, folders, folderIcons, templates } = vault;
  const { selected } = navigation;
  const { lang, prefs } = usePreferences();
  const dataReady = collectionReady.notes && collectionReady.folders;
  const onCurrentDirChange = navigation.drillDir;
  const onOpenNote = navigation.openNote;
  const onRefresh = (scope?: readonly VaultCollection[]) =>
    void vault.invalidateData(scope);
  const onOpenHistory = editor.setHistoryPath;
  const tree = useMemo(() => buildTree(notes, folders), [notes, folders]);
  const allFolders = useMemo(() => allFolderPaths(tree), [tree]);
  const actions = useFileEntryActions({
    allFolders,
    folderIcons,
    refresh: onRefresh,
    open: onOpenNote,
    openHistory: onOpenHistory,
    // This surface renames in place; the hook hands the entry back and
    // commitRename dispatches the rename intent.
    renameMode: "inline",
    onInlineRename: (entry: FileEntry) => {
      renameDoneRef.current = false;
      setRename({
        kind: entry.isFolder ? "dir" : "note",
        path: entry.path,
        value: entry.isFolder ? (entry.path.split("/").pop() ?? entry.path) : (entry.title ?? ""),
        isNew: false,
      });
    },
  });
  const [renaming, setRename] = useState<RenameState | null>(null);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const longPressRef = useRef<{ timer: number | null; x: number; y: number }>({ timer: null, x: 0, y: 0 });
  const suppressClickRef = useRef(false);
  const renameDoneRef = useRef(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const showSkeleton = useDelayedSkeleton(!dataReady);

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
      void actions.dispatch({ type: "create-folder", path }, { busy: true });
      return;
    }
    if (state.isNew && state.kind === "note") {
      void actions.dispatch(
        { type: "create-note", title: name, folder: state.parent, template: state.template },
        { busy: true },
      );
      return;
    }
    if (state.kind === "dir" && state.path) {
      void actions.dispatch({ type: "rename-folder", path: state.path, name }, { busy: true });
      return;
    }
    if (state.kind === "note" && state.path) {
      void actions.dispatch({ type: "rename-note", path: state.path, title: name }, { busy: true });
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
    const entry: FileEntry = {
      path,
      isFolder: kind === "dir",
      title: note?.title,
      favorite: note?.favorite,
    };
    return (
      <Dropdown open={menuPath === key} onClose={() => setMenuPath(null)} className="context-menu files-menu">
        <FileEntryMenuItems
          entry={entry}
          variant="files"
          onSelect={(action) => {
            setMenuPath(null);
            actions.handleMenuAction(entry, action);
          }}
        />
      </Dropdown>
    );
  }

  return (
    <div className="files-page" ref={pageRef}>
      {!dataReady ? (
        showSkeleton && <FilesDataSkeleton root={!currentDir} />
      ) : (
        <>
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
          <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => startNew("dir", dir?.path ?? "")}>
            <FolderPlus className="size-4" /> {tr(lang, "新建目录", "New folder")}
          </Button>
          <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={() => startNew("note", dir?.path ?? "")}>
            <FilePlus2 className="size-4" /> {tr(lang, "新建笔记", "New note")}
          </Button>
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
                <Button variant="ghost" size="icon"
                  type="button"
                  className="icon-btn fr-more size-[30px] shrink-0 rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto" data-dropdown-trigger aria-haspopup="menu"
                  title={tr(lang, "更多操作", "More actions")}
                  aria-label={tr(lang, "更多操作", "More actions")}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuPath(menuPath === key ? null : key);
                  }}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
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
                <Button variant="ghost" size="icon"
                  type="button"
                  className="icon-btn fr-more size-[30px] shrink-0 rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto" data-dropdown-trigger aria-haspopup="menu"
                  title={tr(lang, "更多操作", "More actions")}
                  aria-label={tr(lang, "更多操作", "More actions")}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuPath(menuPath === key ? null : key);
                  }}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
              {renderMenu("note", path, note)}
            </div>
          );
        })}
        {dirs.length === 0 && dirNotes.length === 0 && !renaming?.isNew && (
          <div className="files-empty">
            {dir ? tr(lang, "这个文件夹还是空的。", "This folder is empty.") : tr(lang, "还没有笔记。", "No notes yet.")}
            <br />
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={() => startNew("note", dir?.path ?? "")}>
              <FilePlus2 className="size-4" /> {tr(lang, "新建笔记", "New note")}
            </Button>
          </div>
        )}
      </div>
        </>
      )}

      <NewNoteModal
        open={dialog?.kind === "new-note-template"}
        folder={dialog?.kind === "new-note-template" ? dialog.parent : ""}
        templates={templates}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onCreate={(template, title) => {
          if (dialog?.kind !== "new-note-template") return;
          const parent = dialog.parent;
          setDialog(null);
          renameDoneRef.current = false;
          setRename({
            kind: "note",
            isNew: true,
            parent,
            template: template || undefined,
            value: title ?? "",
          });
        }}
      />

      {actions.dialogs}
    </div>
  );
}
