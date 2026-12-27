import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Trash2,
  Move,
  Copy,
  LayoutTemplate,
  History,
  ListCollapse,
  ListTree,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { NoteSummary, TemplateInfo } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BodyPortal, Dropdown, IconButton, Modal, Tip } from "./ui";
import { NewNoteModal } from "./NewNoteModal";
import { Input } from "./ui/input";

type DirNode = {
  name: string;
  path: string;
  dirs: DirNode[];
  notes: NoteSummary[];
};

function buildTree(notes: NoteSummary[], folders: string[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], notes: [] };
  const dirMap = new Map<string, DirNode>([["", root]]);
  const ensureDir = (path: string): DirNode => {
    const existing = dirMap.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts[parts.length - 1] ?? path;
    const parentPath = parts.slice(0, -1).join("/");
    const parent = ensureDir(parentPath);
    const node: DirNode = { name, path, dirs: [], notes: [] };
    parent.dirs.push(node);
    dirMap.set(path, node);
    return node;
  };
  for (const folder of folders) {
    if (folder.trim()) ensureDir(folder);
  }
  for (const note of notes) {
    const path = note.path || note.id;
    const idx = path.lastIndexOf("/");
    const folder = idx === -1 ? "" : path.slice(0, idx);
    ensureDir(folder).notes.push(note);
  }
  const sortNode = (node: DirNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.notes.sort((a, b) => a.title.localeCompare(b.title));
    node.dirs.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

type DialogState =
  | { kind: "new-note"; folder: string }
  | { kind: "rename-folder"; path: string; value: string }
  | { kind: "move"; path: string; isFolder: boolean }
  | { kind: "rename-note"; path: string; value: string }
  | { kind: "save-template"; path: string; value: string }
  | { kind: "folder-icon"; path: string; value: string }
  | { kind: "delete"; path: string; isFolder: boolean };

// Inline creation in the tree (design: 新建后内联命名): the row appears
// in the target folder, Enter/blur confirms, Escape cancels.
type InlineState =
  | { kind: "new-folder"; parent: string; value: string }
  | { kind: "new-note"; parent: string; template: string; value: string };

type DragState = {
  path: string;
  isFolder: boolean;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  active: boolean;
  pointerId: number;
};

type DragPreview = {
  path: string;
  isFolder: boolean;
  x: number;
  y: number;
  originX: number;
  originY: number;
  canceling: boolean;
};

const EMOJI_PRESETS = ["📁", "📂", "🚀", "📝", "💡", "⭐", "🔒", "🗂️", "📚", "🧪"];

export function FileTree({
  lang,
  templatePicker,
  notes,
  folders,
  folderIcons,
  selected,
  onOpen,
  onRefresh,
  onOpenHistory,
  onToast,
}: {
  lang: Lang;
  /** Same new-note template preference as the other creation entries. */
  templatePicker: boolean;
  notes: NoteSummary[];
  folders: string[];
  folderIcons: Record<string, string>;
  selected: string | null;
  onOpen: (path: string) => void;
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
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allFolders));
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [inline, setInline] = useState<InlineState | null>(null);
  const inlineDoneRef = useRef(false);
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragTarget, setDragTarget] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const dragActive = dragPreview !== null && !dragPreview.canceling;
  const dragRef = useRef<DragState | null>(null);
  const dragTimer = useRef<number | null>(null);
  const dragTargetRef = useRef<string | null>(null);
  const lastPointer = useRef({ x: 0, y: 0 });
  const suppressClick = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Expand newly discovered folders without collapsing what the user closed.
    setExpanded((current) => {
      const next = new Set(current);
      for (const folder of allFolders) {
        if (!current.has(folder) && !next.has(folder) && current.size === 0 && allFolders.length <= 3) {
          next.add(folder);
        }
      }
      return next.size === current.size ? current : next;
    });
  }, [allFolders]);

  // Reveal the selected note: entering via URL (or search/link) must expand
  // its ancestor folders so the sidebar shows where the note lives.
  useEffect(() => {
    if (!selected) return;
    const parts = selected.split("/");
    if (parts.length < 2) return;
    setExpanded((current) => {
      const next = new Set(current);
      for (let i = 1; i < parts.length; i += 1) {
        next.add(parts.slice(0, i).join("/"));
      }
      return next.size === current.size ? current : next;
    });
  }, [selected]);

  const revealedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selected || revealedRef.current === selected) return;
    const row = scrollRef.current?.querySelector<HTMLElement>(
      `[data-note-path="${CSS.escape(selected)}"]`,
    );
    if (!row) return;
    revealedRef.current = selected;
    // Wait for the expand height animation, then bring the row into view.
    const timer = window.setTimeout(() => {
      row.scrollIntoView({ block: "nearest" });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [selected, expanded, notes]);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .templates()
      .then((items) => {
        if (!cancelled) setTemplates(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [dialog?.kind === "new-note"]);

  useEffect(() => {
    if (!inline) return;
    requestAnimationFrame(() => {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select();
      inlineInputRef.current?.scrollIntoView({ block: "nearest" });
    });
  }, [inline?.kind, inline?.parent]);

  useEffect(() => {
    if (!dragActive) return;
    const container = scrollRef.current?.closest<HTMLElement>(".sb-scroll") ?? scrollRef.current;
    const previousTouchAction = container?.style.touchAction ?? "";
    if (container) container.style.touchAction = "none";
    document.body.style.userSelect = "none";
    const timer = window.setInterval(() => {
      const container = scrollRef.current?.closest<HTMLElement>(".sb-scroll") ?? scrollRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const { y } = lastPointer.current;
      if (y < rect.top + 38) container.scrollBy({ top: -12 });
      else if (y > rect.bottom - 38) container.scrollBy({ top: 12 });
    }, 60);
    return () => {
      window.clearInterval(timer);
      if (container) container.style.touchAction = previousTouchAction;
      document.body.style.userSelect = "";
    };
  }, [dragActive]);

  useEffect(() => {
    const finishDrag = (drop: boolean) => {
      if (dragTimer.current !== null) {
        window.clearTimeout(dragTimer.current);
        dragTimer.current = null;
      }
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;
      if (!drag.active) {
        setDragPreview(null);
        setDragTarget(null);
        return;
      }
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 80);
      const target = drop ? dragTargetRef.current : null;
      setDragTarget(null);
      dragTargetRef.current = null;
      if (target !== null && target !== undefined && target !== drag.path && !(drag.isFolder && target.startsWith(`${drag.path}/`))) {
        setDragPreview(null);
        void moveToFolder(drag.path, drag.isFolder, target);
      } else {
        if (drop && target !== null && target !== undefined && drag.isFolder && target.startsWith(`${drag.path}/`)) {
          onToast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
        }
        setDragPreview((current) =>
          current ? { ...current, canceling: true, x: current.originX, y: current.originY } : null,
        );
        window.setTimeout(() => setDragPreview(null), 180);
      }
    };

    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      lastPointer.current = { x: event.clientX, y: event.clientY };
      if (!drag.active) {
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (Math.hypot(dx, dy) > 8) {
          if (dragTimer.current !== null) window.clearTimeout(dragTimer.current);
          dragTimer.current = null;
          dragRef.current = null;
          setDragPreview(null);
        }
        return;
      }
      event.preventDefault();
      setDragPreview((current) =>
        current && !current.canceling ? { ...current, x: event.clientX, y: event.clientY } : current,
      );
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const dropElement = element?.closest("[data-folder-drop]");
      const target = dropElement?.getAttribute("data-folder-drop") ?? null;
      dragTargetRef.current = target;
      setDragTarget(target);
    };
    const onUp = () => finishDrag(true);
    const onCancel = () => finishDrag(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dragRef.current?.active) {
        event.preventDefault();
        finishDrag(false);
      }
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      if (dragTimer.current !== null) window.clearTimeout(dragTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, onToast]);

  function startPointerDrag(event: React.PointerEvent, path: string, isFolder: boolean) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest(".tree-row-actions") || target.closest(".tree-twist")) return;
    if (dragPreview) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dragRef.current = {
      path,
      isFolder,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      active: false,
      pointerId: event.pointerId,
    };
    lastPointer.current = { x: event.clientX, y: event.clientY };
    if (dragTimer.current !== null) window.clearTimeout(dragTimer.current);
    dragTimer.current = window.setTimeout(() => {
      const drag = dragRef.current;
      if (!drag) return;
      drag.active = true;
      dragTargetRef.current = null;
      setMenuPath(null);
      setDragTarget(null);
      setDragPreview({
        path: drag.path,
        isFolder: drag.isFolder,
        x: lastPointer.current.x,
        y: lastPointer.current.y,
        originX: drag.originX,
        originY: drag.originY,
        canceling: false,
      });
    }, 320);
  }

  function entryClickCapture(event: React.MouseEvent) {
    if (suppressClick.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const toggle = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true);
    try {
      await action();
      onToast(success, "success");
      setDialog(null);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Operation failed", "error");
    } finally {
      setBusy(false);
    }
  }

  async function moveToFolder(path: string, isFolder: boolean, targetFolder: string) {
    if (path === targetFolder) return;
    if (isFolder && targetFolder.startsWith(`${path}/`)) {
      onToast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
      return;
    }
    const basename = path.split("/").pop() ?? path;
    const destination = targetFolder || basename;
    try {
      await apiClient.move(path, destination);
      onToast(tr(lang, "已移动", "Moved"), "success");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Move failed", "error");
    }
  }

  async function toggleFavorite(path: string, favorite: boolean) {
    try {
      await apiClient.favoriteNote(path, favorite);
      onRefresh();
      onToast(favorite ? tr(lang, "已加入收藏", "Added to favorites") : tr(lang, "已取消收藏", "Removed from favorites"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Favorite failed", "error");
    }
  }

  async function duplicateNote(path: string) {
    try {
      const created = await apiClient.duplicateNote(path);
      onRefresh();
      onOpen(created.path);
      onToast(tr(lang, "已创建副本", "Duplicate created"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Duplicate failed", "error");
    }
  }

  function openNewNote(folder: string) {
    setDialog({ kind: "new-note", folder });
  }

  function expandAncestors(folder: string) {
    if (!folder) return;
    setExpanded((current) => {
      const next = new Set(current);
      const parts = folder.split("/");
      for (let i = 1; i <= parts.length; i += 1) next.add(parts.slice(0, i).join("/"));
      return next;
    });
  }

  function startInlineFolder(parent: string) {
    inlineDoneRef.current = false;
    expandAncestors(parent);
    setInline({ kind: "new-folder", parent, value: tr(lang, "新建目录", "New folder") });
  }

  function commitInline() {
    if (!inline || inlineDoneRef.current) return;
    inlineDoneRef.current = true;
    const state = inline;
    setInline(null);
    const name = state.value.trim().replace(/^\/+|\/+$/g, "");
    if (state.kind === "new-folder") {
      if (!name) return;
      const path = state.parent ? `${state.parent}/${name}` : name;
      void run(async () => {
        await apiClient.createFolder(path);
        expandAncestors(path);
      }, tr(lang, "已创建目录", "Folder created"));
      return;
    }
    void run(async () => {
      const created = await apiClient.createNote({
        title: name || undefined,
        folder: state.parent || undefined,
        template: state.template || undefined,
      });
      onOpen(created.path);
    }, tr(lang, "已创建笔记", "Note created"));
  }

  function renderInlineRow(depth: number) {
    if (!inline) return null;
    return (
      <div className="tree-row tree-inline-row" style={{ paddingLeft: depth * 12 + 20 }}>
        {inline.kind === "new-folder" ? <FolderPlus className="size-4" /> : <FilePlus2 className="size-4" />}
        <input
          ref={inlineInputRef}
          className="tree-inline-input"
          value={inline.value}
          aria-label={
            inline.kind === "new-folder"
              ? tr(lang, "目录名称", "Folder name")
              : tr(lang, "笔记标题", "Note title")
          }
          placeholder={
            inline.kind === "new-folder"
              ? tr(lang, "目录名称", "Folder name")
              : tr(lang, "笔记标题（留空按模板生成）", "Note title (blank uses the template title)")
          }
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setInline({ ...inline, value: event.target.value })}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commitInline();
            } else if (event.key === "Escape") {
              event.preventDefault();
              inlineDoneRef.current = true;
              setInline(null);
            }
          }}
          onBlur={commitInline}
        />
      </div>
    );
  }

  const activeDialog = dialog;
  const inputValue =
    activeDialog?.kind === "rename-folder" ||
    activeDialog?.kind === "rename-note" ||
    activeDialog?.kind === "save-template" ||
    activeDialog?.kind === "folder-icon"
      ? activeDialog.value
      : "";

  function updateDialogValue(value: string) {
    if (!dialog) return;
    if (
      dialog.kind === "rename-folder" ||
      dialog.kind === "rename-note" ||
      dialog.kind === "save-template" ||
      dialog.kind === "folder-icon"
    ) {
      setDialog({ ...dialog, value });
    }
  }

  const startDragProps = {
    onPointerDown: startPointerDrag,
    onClickCapture: entryClickCapture,
  };

  return (
    <div className="tree-wrap">
      <div
        className={cn("tree-head", dragTarget === "" && "drag-over")}
        data-folder-drop=""
      >
        <span>{tr(lang, "笔记", "Notes")}</span>
        <div className="tree-actions">
          <IconButton title={tr(lang, "在根目录新建笔记", "New note in root")} onClick={() => openNewNote("")}>
            <FilePlus2 className="size-3.5" />
          </IconButton>
          <IconButton
            title={tr(lang, "在根目录新建目录", "New folder in root")}
            onClick={() => startInlineFolder("")}
          >
            <FolderPlus className="size-3.5" />
          </IconButton>
          <IconButton
            title={tr(lang, "展开全部", "Expand all")}
            onClick={() => setExpanded(new Set(allFolders))}
          >
            <ListTree className="size-3.5" />
          </IconButton>
          <IconButton
            title={tr(lang, "收起全部", "Collapse all")}
            onClick={() => setExpanded(new Set())}
          >
            <ListCollapse className="size-3.5" />
          </IconButton>
        </div>
      </div>

      <div
        ref={scrollRef}
        className={cn("tree-scroll", dragActive && "dragging")}
      >
        {tree.dirs.map((dir) => (
          <TreeDir
            key={dir.path}
            node={dir}
            depth={0}
            lang={lang}
            selected={selected}
            expanded={expanded}
            menuPath={menuPath}
            folderIcons={folderIcons}
            dragTarget={dragTarget}
            startDragProps={startDragProps}
            onMenu={setMenuPath}
            onToggle={toggle}
            onOpen={onOpen}
            onNewNote={openNewNote}
            onNewFolder={startInlineFolder}
            onRenameFolder={(path) => setDialog({ kind: "rename-folder", path, value: path.split("/").pop() ?? path })}
            onMove={(path, isFolder) => setDialog({ kind: "move", path, isFolder })}
            onDelete={(path, isFolder) => setDialog({ kind: "delete", path, isFolder })}
            onRenameNote={(path, title) => setDialog({ kind: "rename-note", path, value: title })}
            onSaveTemplate={(path) => setDialog({ kind: "save-template", path, value: path.split("/").pop()?.replace(/\.md$/i, "") ?? "" })}
            onSetFolderIcon={(path) => setDialog({ kind: "folder-icon", path, value: folderIcons[path] ?? "" })}
            onOpenHistory={onOpenHistory}
            onToggleFavorite={(path, favorite) => void toggleFavorite(path, favorite)}
            onDuplicate={(path) => void duplicateNote(path)}
            inlineParent={inline?.parent ?? null}
            renderInlineRow={renderInlineRow}
          />
        ))}
        {inline?.parent === "" && renderInlineRow(0)}
        {tree.notes.map((note) => (
          <NoteRow
            key={note.path}
            note={note}
            depth={0}
            lang={lang}
            selected={selected}
            menuOpen={menuPath === note.path}
            startDragProps={startDragProps}
            onMenu={setMenuPath}
            onOpen={onOpen}
            onRename={(path, title) => setDialog({ kind: "rename-note", path, value: title })}
            onMove={(path) => setDialog({ kind: "move", path, isFolder: false })}
            onDelete={(path) => setDialog({ kind: "delete", path, isFolder: false })}
            onSaveTemplate={(path) => setDialog({ kind: "save-template", path, value: path.split("/").pop()?.replace(/\.md$/i, "") ?? "" })}
            onHistory={onOpenHistory}
            onToggleFavorite={(path, favorite) => void toggleFavorite(path, favorite)}
            onDuplicate={(path) => void duplicateNote(path)}
          />
        ))}
        {tree.dirs.length === 0 && tree.notes.length === 0 && (
          <p className="tree-empty">{tr(lang, "还没有笔记", "No notes yet")}</p>
        )}
      </div>

      {dragPreview && (
        <BodyPortal>
        <div
          className={cn("tree-drag-ghost", dragPreview.canceling && "canceling")}
          style={{ left: dragPreview.x, top: dragPreview.y }}
        >
          {dragPreview.isFolder ? <Folder className="size-4" /> : <FileText className="size-4" />}
          <span>{dragPreview.path.split("/").pop()}</span>
        </div>
        </BodyPortal>
      )}

      <NewNoteModal
        open={dialog?.kind === "new-note"}
        lang={lang}
        folder={dialog?.kind === "new-note" ? dialog.folder : ""}
        templates={templatePicker ? templates : []}
        busy={busy}
        onClose={() => setDialog(null)}
        onCreate={(template, title) => {
          if (dialog?.kind !== "new-note") return;
          const folder = dialog.folder;
          setDialog(null);
          inlineDoneRef.current = false;
          expandAncestors(folder);
          setInline({ kind: "new-note", parent: folder, template, value: title ?? "" });
        }}
      />

      <Modal
        open={
          dialog?.kind === "rename-folder" ||
          dialog?.kind === "rename-note" ||
          dialog?.kind === "save-template" ||
          dialog?.kind === "folder-icon"
        }
        title={
          dialog?.kind === "rename-folder"
            ? tr(lang, "重命名目录", "Rename folder")
            : dialog?.kind === "rename-note"
              ? tr(lang, "重命名笔记", "Rename note")
              : dialog?.kind === "folder-icon"
                ? tr(lang, "更换目录图标", "Change folder icon")
                : tr(lang, "存为模板", "Save as template")
        }
        subtitle={dialog?.kind === "folder-icon" ? dialog.path : undefined}
        onClose={() => setDialog(null)}
        footer={
          <>
            {dialog?.kind === "folder-icon" && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  if (dialog.kind !== "folder-icon") return;
                  void run(
                    () => apiClient.setFolderIcon(dialog.path, null).then(() => undefined),
                    tr(lang, "已清除目录图标", "Folder icon cleared"),
                  );
                }}
              >
                <X className="size-3.5" /> {tr(lang, "清除图标", "Clear")}
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || (dialog?.kind !== "folder-icon" && !inputValue.trim())}
              onClick={() => {
                if (!dialog) return;
                if (dialog.kind === "rename-folder") {
                  const parent = dialog.path.includes("/") ? dialog.path.slice(0, dialog.path.lastIndexOf("/")) : "";
                  const target = parent ? `${parent}/${inputValue.trim()}` : inputValue.trim();
                  void run(() => apiClient.renamePath(dialog.path, target).then(() => undefined), tr(lang, "目录已重命名", "Folder renamed"));
                } else if (dialog.kind === "rename-note") {
                  void run(() => apiClient.renameTitle(dialog.path, inputValue.trim()).then(() => undefined), tr(lang, "标题已更新", "Title updated"));
                } else if (dialog.kind === "save-template") {
                  void run(() => apiClient.saveTemplate(dialog.path, inputValue.trim()).then(() => undefined), tr(lang, "已存为模板", "Saved as template"));
                } else if (dialog.kind === "folder-icon") {
                  const value = dialog.value.trim();
                  void run(
                    () => apiClient.setFolderIcon(dialog.path, value || null).then(() => undefined),
                    value ? tr(lang, "目录图标已更新", "Folder icon updated") : tr(lang, "已清除目录图标", "Folder icon cleared"),
                  );
                }
              }}
            >
              {tr(lang, "保存", "Save")}
            </button>
          </>
        }
      >
        <label className="field-label">
          {dialog?.kind === "rename-folder"
            ? tr(lang, "新目录名称", "New folder name")
            : dialog?.kind === "rename-note"
              ? tr(lang, "新的标题（文件名保持不变）", "New title (file name stays the same)")
              : dialog?.kind === "folder-icon"
                ? tr(lang, "图标（emoji 或短文本）", "Icon (emoji or short text)")
                : tr(lang, "模板名称", "Template name")}
        </label>
        <Input
          className="setting-input"
          value={inputValue}
          onChange={(e) => updateDialogValue(e.target.value)}
          autoFocus
          placeholder={dialog?.kind === "folder-icon" ? "📁" : undefined}
          maxLength={dialog?.kind === "folder-icon" ? 16 : undefined}
        />
        {dialog?.kind === "folder-icon" && (
          <div className="emoji-presets">
            {EMOJI_PRESETS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={cn("emoji-preset", dialog.value === emoji && "active")}
                onClick={() => updateDialogValue(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={dialog?.kind === "move"}
        title={tr(lang, "移动到", "Move to")}
        onClose={() => setDialog(null)}
      >
        <div className="move-list">
          <button
            type="button"
            className="move-item"
            onClick={() => {
              if (dialog?.kind !== "move") return;
              void run(
                () =>
                  apiClient
                    .move(dialog.path, dialog.path.split("/").pop() ?? dialog.path)
                    .then(() => undefined),
                tr(lang, "已移动", "Moved"),
              );
            }}
          >
            <Folder className="size-4" /> {tr(lang, "库根目录", "Vault root")}
          </button>
          {allFolders
            .filter((folder) => !dialog || dialog.kind !== "move" || folder !== dialog.path)
            .map((folder) => (
              <button
                key={folder}
                type="button"
                className="move-item"
                onClick={() => {
                  if (dialog?.kind !== "move") return;
                  void run(() => apiClient.move(dialog.path, folder).then(() => undefined), tr(lang, "已移动", "Moved"));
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
                if (!dialog) return;
                if (dialog.kind === "delete" && dialog.isFolder) {
                  void run(() => apiClient.deleteFolder(dialog.path).then(() => undefined), tr(lang, "已移到回收站", "Moved to trash"));
                } else if (dialog.kind === "delete") {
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
    </div>
  );
}

type StartDragProps = {
  onPointerDown: (event: React.PointerEvent, path: string, isFolder: boolean) => void;
  onClickCapture: (event: React.MouseEvent) => void;
};

function TreeDir({
  node,
  depth,
  lang,
  selected,
  expanded,
  menuPath,
  folderIcons,
  dragTarget,
  startDragProps,
  onMenu,
  onToggle,
  onOpen,
  onNewNote,
  onNewFolder,
  onRenameFolder,
  onMove,
  onDelete,
  onRenameNote,
  onSaveTemplate,
  onSetFolderIcon,
  onOpenHistory,
  onToggleFavorite,
  onDuplicate,
  inlineParent,
  renderInlineRow,
}: {
  node: DirNode;
  depth: number;
  lang: Lang;
  selected: string | null;
  expanded: Set<string>;
  menuPath: string | null;
  folderIcons: Record<string, string>;
  dragTarget: string | null;
  startDragProps: StartDragProps;
  onMenu: (path: string | null) => void;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  onNewNote: (folder: string) => void;
  onNewFolder: (parent: string) => void;
  onRenameFolder: (path: string) => void;
  onMove: (path: string, isFolder: boolean) => void;
  onDelete: (path: string, isFolder: boolean) => void;
  onRenameNote: (path: string, title: string) => void;
  onSaveTemplate: (path: string) => void;
  onSetFolderIcon: (path: string) => void;
  onOpenHistory: (path: string) => void;
  onToggleFavorite: (path: string, favorite: boolean) => void;
  onDuplicate: (path: string) => void;
  inlineParent: string | null;
  renderInlineRow: (depth: number) => React.ReactNode;
}) {
  const isOpen = expanded.has(node.path) || inlineParent === node.path;
  // Keep children mounted while the height animates closed, then unmount.
  const [childrenMounted, setChildrenMounted] = useState(isOpen);
  const [animOpen, setAnimOpen] = useState(isOpen);
  useEffect(() => {
    if (isOpen) {
      setChildrenMounted(true);
      // Mount closed first, then open next frame so the height transitions.
      const raf = requestAnimationFrame(() => setAnimOpen(true));
      return () => cancelAnimationFrame(raf);
    }
    setAnimOpen(false);
    if (!childrenMounted) return;
    const timer = window.setTimeout(() => setChildrenMounted(false), 260);
    return () => window.clearTimeout(timer);
  }, [isOpen, childrenMounted]);
  const menuOpen = menuPath === `dir:${node.path}`;
  const icon = folderIcons[node.path];
  return (
    <div>
      <div
        className={cn("tree-row", dragTarget === node.path && "drag-over")}
        style={{ paddingLeft: depth * 12 + 4 }}
        data-folder-drop={node.path}
        onPointerDown={(event) => startDragProps.onPointerDown(event, node.path, true)}
        onClickCapture={startDragProps.onClickCapture}
      >
        <button type="button" className={cn("tree-twist", isOpen && "open")} onClick={() => onToggle(node.path)} aria-label={isOpen ? "Collapse" : "Expand"} aria-expanded={isOpen}>
          <ChevronRight className="size-3.5" />
        </button>
        <button type="button" className="tree-label" onClick={() => onToggle(node.path)}>
          {icon ? <span className="folder-icon">{icon}</span> : isOpen ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
          <span className="truncate">{node.name}</span>
        </button>
        <div className="tree-row-actions">
          <Tip label={tr(lang, "新建笔记", "New note")}>
            <button type="button" className="mini-btn" aria-label={tr(lang, "新建笔记", "New note")} onClick={() => onNewNote(node.path)}>
              <FilePlus2 className="size-3.5" />
            </button>
          </Tip>
          <Tip label={tr(lang, "新建子目录", "New subfolder")}>
            <button type="button" className="mini-btn" aria-label={tr(lang, "新建子目录", "New subfolder")} onClick={() => onNewFolder(node.path)}>
              <FolderPlus className="size-3.5" />
            </button>
          </Tip>
          <div className="relative">
            <Tip label={tr(lang, "更多", "More")}>
              <button type="button" className="mini-btn" data-dropdown-trigger aria-label={tr(lang, "更多", "More")} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(menuOpen ? null : `dir:${node.path}`)}>
                <MoreHorizontal className="size-3.5" />
              </button>
            </Tip>
            <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu">
              <button type="button" className="menu-item" onClick={() => { onMenu(null); onRenameFolder(node.path); }}>
                <Pencil className="size-3.5" /> {tr(lang, "重命名", "Rename")}
              </button>
              <button type="button" className="menu-item" onClick={() => { onMenu(null); onMove(node.path, true); }}>
                <Move className="size-3.5" /> {tr(lang, "移动", "Move")}
              </button>
              <button type="button" className="menu-item" onClick={() => { onMenu(null); onSetFolderIcon(node.path); }}>
                <Sparkles className="size-3.5" /> {tr(lang, "更换图标", "Change icon")}
              </button>
              <div className="menu-sep" />
              <button type="button" className="menu-item danger" onClick={() => { onMenu(null); onDelete(node.path, true); }}>
                <Trash2 className="size-3.5" /> {tr(lang, "删除目录", "Delete folder")}
              </button>
            </Dropdown>
          </div>
        </div>
      </div>
      {childrenMounted && (
        <div className={cn("tree-children", animOpen && "open")} aria-hidden={!isOpen}>
          <div className="tree-children-inner">
          {inlineParent === node.path && renderInlineRow(depth + 1)}
          {node.dirs.map((child) => (
            <TreeDir
              key={child.path}
              node={child}
              depth={depth + 1}
              lang={lang}
              selected={selected}
              expanded={expanded}
              menuPath={menuPath}
              folderIcons={folderIcons}
              dragTarget={dragTarget}
              startDragProps={startDragProps}
              onMenu={onMenu}
              onToggle={onToggle}
              onOpen={onOpen}
              onNewNote={onNewNote}
              onNewFolder={onNewFolder}
              onRenameFolder={onRenameFolder}
              onMove={onMove}
              onDelete={onDelete}
              onRenameNote={onRenameNote}
              onSaveTemplate={onSaveTemplate}
              onSetFolderIcon={onSetFolderIcon}
              onOpenHistory={onOpenHistory}
              onToggleFavorite={onToggleFavorite}
              onDuplicate={onDuplicate}
              inlineParent={inlineParent}
              renderInlineRow={renderInlineRow}
            />
          ))}
          {node.notes.map((note) => (
            <NoteRow
              key={note.path}
              note={note}
              depth={depth + 1}
              lang={lang}
              selected={selected}
              menuOpen={menuPath === note.path}
              startDragProps={startDragProps}
              onMenu={onMenu}
              onOpen={onOpen}
              onRename={onRenameNote}
              onMove={(path) => onMove(path, false)}
              onDelete={(path) => onDelete(path, false)}
              onSaveTemplate={onSaveTemplate}
              onHistory={onOpenHistory}
              onToggleFavorite={onToggleFavorite}
              onDuplicate={onDuplicate}
            />
          ))}
          </div>
        </div>
      )}
    </div>
  );
}

function NoteRow({
  note,
  depth,
  lang,
  selected,
  menuOpen,
  startDragProps,
  onMenu,
  onOpen,
  onRename,
  onMove,
  onDelete,
  onSaveTemplate,
  onHistory,
  onToggleFavorite,
  onDuplicate,
}: {
  note: NoteSummary;
  depth: number;
  lang: Lang;
  selected: string | null;
  menuOpen: boolean;
  startDragProps: StartDragProps;
  onMenu: (path: string | null) => void;
  onOpen: (path: string) => void;
  onRename: (path: string, title: string) => void;
  onMove: (path: string) => void;
  onDelete: (path: string) => void;
  onSaveTemplate: (path: string) => void;
  onHistory: (path: string) => void;
  onToggleFavorite: (path: string, favorite: boolean) => void;
  onDuplicate: (path: string) => void;
}) {
  const path = note.path || note.id;
  return (
    <div
      className={cn("tree-row note-row", selected === path && "active")}
      data-note-path={path}
      style={{ paddingLeft: depth * 12 + 20 }}
      onPointerDown={(event) => startDragProps.onPointerDown(event, path, false)}
      onClickCapture={startDragProps.onClickCapture}
    >
      <button type="button" className="tree-label" onClick={() => onOpen(path)}>
        {note.icon ? <span className="note-icon">{note.icon}</span> : <FileText className="size-4" />}
        <span className="truncate">{note.title || path}</span>
        {note.favorite && <Star className="size-3 shrink-0 fill-current text-[var(--brand3)]" />}
      </button>
      <div className="tree-row-actions">
        <div className="relative">
          <Tip label={tr(lang, "更多", "More")}>
            <button type="button" className="mini-btn" data-dropdown-trigger aria-label={tr(lang, "更多", "More")} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(menuOpen ? null : path)}>
              <MoreHorizontal className="size-3.5" />
            </button>
          </Tip>
          <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu right">
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onRename(path, note.title); }}>
              <Pencil className="size-3.5" /> {tr(lang, "重命名标题", "Rename title")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onMove(path); }}>
              <Move className="size-3.5" /> {tr(lang, "移动", "Move")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onToggleFavorite(path, !note.favorite); }}>
              <Star className={cn("size-3.5", note.favorite && "fill-current text-[var(--brand3)]")} />
              {note.favorite ? tr(lang, "取消收藏", "Remove favorite") : tr(lang, "加入收藏", "Add favorite")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onDuplicate(path); }}>
              <Copy className="size-3.5" /> {tr(lang, "创建副本", "Duplicate")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onHistory(path); }}>
              <History className="size-3.5" /> {tr(lang, "版本历史", "Version history")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onSaveTemplate(path); }}>
              <LayoutTemplate className="size-3.5" /> {tr(lang, "存为模板", "Save as template")}
            </button>
            <div className="menu-sep" />
            <button type="button" className="menu-item danger" onClick={() => { onMenu(null); onDelete(path); }}>
              <Trash2 className="size-3.5" /> {tr(lang, "移到回收站", "Move to trash")}
            </button>
          </Dropdown>
        </div>
      </div>
    </div>
  );
}
