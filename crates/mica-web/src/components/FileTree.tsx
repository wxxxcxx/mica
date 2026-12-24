import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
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
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { NoteSummary, TemplateInfo } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Dropdown, IconButton, Modal } from "./ui";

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
  | { kind: "new-folder"; parent: string }
  | { kind: "rename-folder"; path: string; value: string }
  | { kind: "move"; path: string; isFolder: boolean }
  | { kind: "rename-note"; path: string; value: string }
  | { kind: "save-template"; path: string; value: string }
  | { kind: "delete"; path: string; isFolder: boolean };

export function FileTree({
  lang,
  notes,
  folders,
  selected,
  onOpen,
  onRefresh,
  onOpenHistory,
  onToast,
}: {
  lang: Lang;
  notes: NoteSummary[];
  folders: string[];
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
  const [newTitle, setNewTitle] = useState("");
  const [newTemplate, setNewTemplate] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragTarget, setDragTarget] = useState<string | null>(null);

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

  function openNewNote(folder: string) {
    setNewTitle("");
    setNewTemplate("");
    setDialog({ kind: "new-note", folder });
  }

  const activeDialog = dialog;
  const inputValue =
    activeDialog?.kind === "rename-folder" ||
    activeDialog?.kind === "rename-note" ||
    activeDialog?.kind === "save-template"
      ? activeDialog.value
      : "";

  function updateDialogValue(value: string) {
    if (!dialog) return;
    if (dialog.kind === "rename-folder" || dialog.kind === "rename-note" || dialog.kind === "save-template") {
      setDialog({ ...dialog, value });
    }
  }

  function dropInto(targetFolder: string, event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setDragTarget(null);
    const raw = event.dataTransfer.getData("application/x-mica-entry");
    if (!raw) return;
    let payload: { path: string; isFolder: boolean };
    try {
      payload = JSON.parse(raw) as { path: string; isFolder: boolean };
    } catch {
      return;
    }
    if (payload.path === targetFolder) return;
    if (payload.isFolder && targetFolder.startsWith(`${payload.path}/`)) {
      onToast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
      return;
    }
    const basename = payload.path.split("/").pop() ?? payload.path;
    const destination = targetFolder || basename;
    void run(
      () => apiClient.move(payload.path, destination).then(() => undefined),
      tr(lang, "已移动", "Moved"),
    );
  }

  return (
    <div className="tree-wrap">
      <div className="tree-head">
        <span>{tr(lang, "笔记", "Notes")}</span>
        <div className="tree-actions">
          <IconButton title={tr(lang, "在根目录新建笔记", "New note in root")} onClick={() => openNewNote("")}>
            <FilePlus2 className="size-3.5" />
          </IconButton>
          <IconButton
            title={tr(lang, "在根目录新建目录", "New folder in root")}
            onClick={() => setDialog({ kind: "new-folder", parent: "" })}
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
        className="tree-scroll"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("application/x-mica-entry")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (event.target === event.currentTarget) dropInto("", event);
        }}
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
            onMenu={setMenuPath}
            onToggle={toggle}
            onOpen={onOpen}
            onNewNote={openNewNote}
            onNewFolder={(parent) => setDialog({ kind: "new-folder", parent })}
            onRenameFolder={(path) => setDialog({ kind: "rename-folder", path, value: path.split("/").pop() ?? path })}
            onMove={(path, isFolder) => setDialog({ kind: "move", path, isFolder })}
            onDelete={(path, isFolder) => setDialog({ kind: "delete", path, isFolder })}
            onRenameNote={(path, title) => setDialog({ kind: "rename-note", path, value: title })}
            onSaveTemplate={(path) => setDialog({ kind: "save-template", path, value: path.split("/").pop()?.replace(/\.md$/i, "") ?? "" })}
            onOpenHistory={onOpenHistory}
            dragTarget={dragTarget}
            setDragTarget={setDragTarget}
            dropInto={dropInto}
            onToast={onToast}
          />
        ))}
        {tree.notes.map((note) => (
          <NoteRow
            key={note.path}
            note={note}
            depth={0}
            lang={lang}
            selected={selected}
            menuOpen={menuPath === note.path}
            onMenu={setMenuPath}
            onOpen={onOpen}
            onRename={(path, title) => setDialog({ kind: "rename-note", path, value: title })}
            onMove={(path) => setDialog({ kind: "move", path, isFolder: false })}
            onDelete={(path) => setDialog({ kind: "delete", path, isFolder: false })}
            onSaveTemplate={(path) => setDialog({ kind: "save-template", path, value: path.split("/").pop()?.replace(/\.md$/i, "") ?? "" })}
            onHistory={onOpenHistory}
            setDragTarget={setDragTarget}
            onToast={onToast}
          />
        ))}
        {tree.dirs.length === 0 && tree.notes.length === 0 && (
          <p className="tree-empty">{tr(lang, "还没有笔记", "No notes yet")}</p>
        )}
      </div>

      <Modal
        open={dialog?.kind === "new-note"}
        title={tr(lang, "新建笔记", "New note")}
        subtitle={
          dialog?.kind === "new-note" && dialog.folder
            ? tr(lang, `位置：${dialog.folder}`, `Location: ${dialog.folder}`)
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
              disabled={busy || !newTitle.trim()}
              onClick={() => {
                if (dialog?.kind !== "new-note") return;
                void run(async () => {
                  const created = await apiClient.createNote({
                    title: newTitle.trim(),
                    folder: dialog.folder || undefined,
                    template: newTemplate || undefined,
                  });
                  onOpen(created.path);
                }, tr(lang, "已创建笔记", "Note created"));
              }}
            >
              {tr(lang, "创建", "Create")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "标题", "Title")}</label>
        <input
          className="setting-input"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          autoFocus
          placeholder={tr(lang, "例如：项目计划", "e.g. Project plan")}
        />
        <label className="field-label mt-3">{tr(lang, "模板（可选）", "Template (optional)")}</label>
        <select className="setting-input" value={newTemplate} onChange={(e) => setNewTemplate(e.target.value)}>
          <option value="">{tr(lang, "空白笔记", "Blank note")}</option>
          {templates.map((tpl) => (
            <option key={tpl.name} value={tpl.name}>
              {tpl.name}
              {tpl.description ? ` — ${tpl.description}` : ""}
            </option>
          ))}
        </select>
      </Modal>

      <Modal
        open={dialog?.kind === "new-folder"}
        title={tr(lang, "新建目录", "New folder")}
        onClose={() => setDialog(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setDialog(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !newTitle.trim()}
              onClick={() => {
                if (dialog?.kind !== "new-folder") return;
                const name = newTitle.trim().replace(/^\/+|\/+$/g, "");
                const path = dialog.parent ? `${dialog.parent}/${name}` : name;
                void run(async () => {
                  await apiClient.createFolder(path);
                  setNewTitle("");
                }, tr(lang, "已创建目录", "Folder created"));
              }}
            >
              {tr(lang, "创建", "Create")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "目录名称", "Folder name")}</label>
        <input
          className="setting-input"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          autoFocus
          placeholder={tr(lang, "例如：projects/2026", "e.g. projects/2026")}
        />
      </Modal>

      <Modal
        open={
          dialog?.kind === "rename-folder" ||
          dialog?.kind === "rename-note" ||
          dialog?.kind === "save-template"
        }
        title={
          dialog?.kind === "rename-folder"
            ? tr(lang, "重命名目录", "Rename folder")
            : dialog?.kind === "rename-note"
              ? tr(lang, "重命名笔记", "Rename note")
              : tr(lang, "存为模板", "Save as template")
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
              disabled={busy || !inputValue.trim()}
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
              : tr(lang, "模板名称", "Template name")}
        </label>
        <input
          className="setting-input"
          value={inputValue}
          onChange={(e) => updateDialogValue(e.target.value)}
          autoFocus
        />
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
                  (dialog.isFolder
                    ? apiClient.move(dialog.path, dialog.path.split("/").pop() ?? dialog.path)
                    : apiClient.move(dialog.path, dialog.path.split("/").pop() ?? dialog.path)
                  ).then(() => undefined),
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
                <Folder className="size-4" /> {folder}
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
          {tr(
            lang,
            "移到回收站后可以随时恢复。",
            "You can restore it from the trash at any time.",
          )}
        </p>
      </Modal>
    </div>
  );
}

function TreeDir({
  node,
  depth,
  lang,
  selected,
  expanded,
  menuPath,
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
  onOpenHistory,
  dragTarget,
  setDragTarget,
  dropInto,
  onToast,
}: {
  node: DirNode;
  depth: number;
  lang: Lang;
  selected: string | null;
  expanded: Set<string>;
  menuPath: string | null;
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
  onOpenHistory: (path: string) => void;
  dragTarget: string | null;
  setDragTarget: (path: string | null) => void;
  dropInto: (targetFolder: string, event: React.DragEvent) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const isOpen = expanded.has(node.path);
  const menuOpen = menuPath === `dir:${node.path}`;
  return (
    <div>
      <div
        className={cn("tree-row", dragTarget === node.path && "drag-over")}
        style={{ paddingLeft: depth * 12 + 4 }}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(
            "application/x-mica-entry",
            JSON.stringify({ path: node.path, isFolder: true }),
          );
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("application/x-mica-entry")) return;
          event.preventDefault();
          event.stopPropagation();
          setDragTarget(node.path);
        }}
        onDragLeave={() => setDragTarget(null)}
        onDrop={(event) => dropInto(node.path, event)}
      >
        <button type="button" className="tree-twist" onClick={() => onToggle(node.path)} aria-label={isOpen ? "Collapse" : "Expand"}>
          {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
        <button type="button" className="tree-label" onClick={() => onToggle(node.path)}>
          {isOpen ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
          <span>{node.name}</span>
        </button>
        <div className="tree-row-actions">
          <button type="button" className="mini-btn" title={tr(lang, "新建笔记", "New note")} onClick={() => onNewNote(node.path)}>
            <FilePlus2 className="size-3.5" />
          </button>
          <button type="button" className="mini-btn" title={tr(lang, "新建子目录", "New subfolder")} onClick={() => onNewFolder(node.path)}>
            <FolderPlus className="size-3.5" />
          </button>
          <div className="relative">
            <button type="button" className="mini-btn" title={tr(lang, "更多", "More")} onClick={() => onMenu(menuOpen ? null : `dir:${node.path}`)}>
              <MoreHorizontal className="size-3.5" />
            </button>
            <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu">
              <button type="button" className="menu-item" onClick={() => { onMenu(null); onRenameFolder(node.path); }}>
                <Pencil className="size-3.5" /> {tr(lang, "重命名", "Rename")}
              </button>
              <button type="button" className="menu-item" onClick={() => { onMenu(null); onMove(node.path, true); }}>
                <Move className="size-3.5" /> {tr(lang, "移动", "Move")}
              </button>
              <button type="button" className="menu-item" disabled title={tr(lang, "即将推出", "Coming soon")}>
                <Sparkles className="size-3.5" /> {tr(lang, "更换图标", "Change icon")}
                <span className="scope-badge ml-auto">{tr(lang, "即将推出", "Coming soon")}</span>
              </button>
              <div className="menu-sep" />
              <button type="button" className="menu-item danger" onClick={() => { onMenu(null); onDelete(node.path, true); }}>
                <Trash2 className="size-3.5" /> {tr(lang, "删除目录", "Delete folder")}
              </button>
            </Dropdown>
          </div>
        </div>
      </div>
      {isOpen && (
        <div>
          {node.dirs.map((child) => (
            <TreeDir
              key={child.path}
              node={child}
              depth={depth + 1}
              lang={lang}
              selected={selected}
              expanded={expanded}
              menuPath={menuPath}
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
              onOpenHistory={onOpenHistory}
              dragTarget={dragTarget}
              setDragTarget={setDragTarget}
              dropInto={dropInto}
              onToast={onToast}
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
              onMenu={onMenu}
              onOpen={onOpen}
              onRename={onRenameNote}
              onMove={(path) => onMove(path, false)}
              onDelete={(path) => onDelete(path, false)}
              onSaveTemplate={onSaveTemplate}
              onHistory={onOpenHistory}
              setDragTarget={setDragTarget}
              onToast={onToast}
            />
          ))}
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
  onMenu,
  onOpen,
  onRename,
  onMove,
  onDelete,
  onSaveTemplate,
  onHistory,
  setDragTarget,
  onToast,
}: {
  note: NoteSummary;
  depth: number;
  lang: Lang;
  selected: string | null;
  menuOpen: boolean;
  onMenu: (path: string | null) => void;
  onOpen: (path: string) => void;
  onRename: (path: string, title: string) => void;
  onMove: (path: string) => void;
  onDelete: (path: string) => void;
  onSaveTemplate: (path: string) => void;
  onHistory: (path: string) => void;
  setDragTarget: (path: string | null) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const path = note.path || note.id;
  return (
    <div
      className={cn("tree-row note-row", selected === path && "active")}
      style={{ paddingLeft: depth * 12 + 20 }}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(
          "application/x-mica-entry",
          JSON.stringify({ path, isFolder: false }),
        );
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => setDragTarget(null)}
    >
      <button type="button" className="tree-label" onClick={() => onOpen(path)}>
        {note.icon ? <span className="note-icon">{note.icon}</span> : <FileText className="size-4" />}
        <span className="truncate">{note.title || path}</span>
      </button>
      <div className="tree-row-actions">
        <div className="relative">
          <button type="button" className="mini-btn" title={tr(lang, "更多", "More")} onClick={() => onMenu(menuOpen ? null : path)}>
            <MoreHorizontal className="size-3.5" />
          </button>
          <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu right">
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onRename(path, note.title); }}>
              <Pencil className="size-3.5" /> {tr(lang, "重命名标题", "Rename title")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onMove(path); }}>
              <Move className="size-3.5" /> {tr(lang, "移动", "Move")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onHistory(path); }}>
              <History className="size-3.5" /> {tr(lang, "版本历史", "Version history")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onSaveTemplate(path); }}>
              <LayoutTemplate className="size-3.5" /> {tr(lang, "存为模板", "Save as template")}
            </button>
            <button type="button" className="menu-item" onClick={() => { onMenu(null); onToast(tr(lang, "复制笔记即将推出", "Duplicate note is coming soon")); }}>
              <Copy className="size-3.5" /> {tr(lang, "创建副本", "Duplicate")}
              <span className="scope-badge ml-auto">{tr(lang, "即将推出", "Coming soon")}</span>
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
