import { useVaultContext, useNavigationContext, useEditorContext } from "@/app/context";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ListCollapse,
  ListTree,
  MoreHorizontal,
  Star,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { FileEntry } from "@/lib/fileActions";
import type { VaultCollection } from "@/lib/vaultStore";
import type { NoteSummary, TemplateInfo } from "@/lib/types";
import { usePreferences, useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { allFolderPaths, buildTree, type DirNode } from "@/lib/fileTree";
import { BodyPortal, Dropdown, IconButton, Tip } from "./ui";
import { NewNoteModal } from "./NewNoteModal";
import {
  FileEntryMenuItems,
  useFileEntryActions,
  type FileEntryMenuAction,
} from "./FileEntryActions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type DialogState = { kind: "new-note"; folder: string };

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

export function FileTree({ onOpen }: { onOpen: (path: string) => void }) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const editor = useEditorContext();
  const { prefs, t } = usePreferences();
  const toast = useToast();
  const { notes, folders, folderIcons } = vault;
  const { selected } = navigation;
  const templatePicker = prefs.newNoteTemplatePicker;
  const onRefresh = (scope?: readonly VaultCollection[]) =>
    void vault.invalidateData(scope);
  const onOpenHistory = editor.setHistoryPath;
  const tree = useMemo(() => buildTree(notes, folders), [notes, folders]);
  const allFolders = useMemo(() => allFolderPaths(tree), [tree]);
  const actions = useFileEntryActions({
    allFolders,
    folderIcons,
    refresh: onRefresh,
    open: onOpen,
    openHistory: onOpenHistory,
    renameMode: "modal",
  });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allFolders));
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [inline, setInline] = useState<InlineState | null>(null);
  const inlineDoneRef = useRef(false);
  const inlineInputRef = useRef<HTMLInputElement>(null);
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
        void actions.dispatch({ type: "move", path: drag.path, isFolder: drag.isFolder, targetFolder: target });
      } else {
        if (drop && target !== null && target !== undefined && drag.isFolder && target.startsWith(`${drag.path}/`)) {
          toast(t("不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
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
  }, [t, toast, actions.dispatch]);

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
    setInline({ kind: "new-folder", parent, value: t("新建目录", "New folder") });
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
      void actions
        .dispatch({ type: "create-folder", path }, { busy: true })
        .then((result) => {
          if (result === "done") expandAncestors(path);
        });
      return;
    }
    void actions.dispatch(
      { type: "create-note", title: name, folder: state.parent, template: state.template },
      { busy: true },
    );
  }

  function renderInlineRow(depth: number) {
    if (!inline) return null;
    return (
      <div className="tree-row tree-inline-row group relative flex min-h-[27px] items-center gap-0.5 rounded-[5px] pr-0.5 hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-active)] gap-1.5 text-muted-foreground" style={{ paddingLeft: depth * 12 + 20 }}>
        {inline.kind === "new-folder" ? <FolderPlus className="size-4" /> : <FilePlus2 className="size-4" />}
        <Input
          ref={inlineInputRef}
          className="tree-inline-input h-[26px]! w-auto min-w-0 flex-1 rounded-md border-[color:var(--link)] bg-card px-[7px] py-0 text-[13px] text-foreground shadow-[0_0_0_3px_var(--ring)] outline-none md:text-[13px] dark:bg-card focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0"
          value={inline.value}
          aria-label={
            inline.kind === "new-folder"
              ? t("目录名称", "Folder name")
              : t("笔记标题", "Note title")
          }
          placeholder={
            inline.kind === "new-folder"
              ? t("目录名称", "Folder name")
              : t("笔记标题（留空按模板生成）", "Note title (blank uses the template title)")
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

  const startDragProps = {
    onPointerDown: startPointerDrag,
    onClickCapture: entryClickCapture,
  };

  // Rows read shared tree state from context; recursion forwards only
  // node/depth instead of the old 25-prop bundle.
  const treeContext: TreeContextValue = {
    selected,
    expanded,
    menuPath,
    folderIcons,
    dragTarget,
    startDragProps,
    onMenu: setMenuPath,
    onToggle: toggle,
    onOpen,
    onNewNote: openNewNote,
    onNewFolder: startInlineFolder,
    onMenuAction: actions.handleMenuAction,
    inlineParent: inline?.parent ?? null,
    renderInlineRow,
  };

  return (
    <div className="tree-wrap flex shrink-0 flex-col border-t border-[color:var(--border)] pt-1.5">
      <div
        className={cn("tree-head flex items-center justify-between pt-0 pr-1 pb-0.5 pl-2 text-[11px] font-[650] tracking-[0.04em] text-muted-foreground uppercase", dragTarget === "" && "drag-over")}
        data-folder-drop=""
      >
        <span>{t("笔记", "Notes")}</span>
        <div className="tree-actions flex gap-px [&_.icon-btn]:size-6!">
          <IconButton title={t("在根目录新建笔记", "New note in root")} onClick={() => openNewNote("")}>
            <FilePlus2 className="size-3.5" />
          </IconButton>
          <IconButton
            title={t("在根目录新建目录", "New folder in root")}
            onClick={() => startInlineFolder("")}
          >
            <FolderPlus className="size-3.5" />
          </IconButton>
          <IconButton
            title={t("展开全部", "Expand all")}
            onClick={() => setExpanded(new Set(allFolders))}
          >
            <ListTree className="size-3.5" />
          </IconButton>
          <IconButton
            title={t("收起全部", "Collapse all")}
            onClick={() => setExpanded(new Set())}
          >
            <ListCollapse className="size-3.5" />
          </IconButton>
        </div>
      </div>

      <div
        ref={scrollRef}
        className={cn("tree-scroll pb-1", dragActive && "dragging")}
      >
        <TreeContext.Provider value={treeContext}>
          {tree.dirs.map((dir) => (
            <TreeDir key={dir.path} node={dir} depth={0} />
          ))}
          {inline?.parent === "" && renderInlineRow(0)}
          {tree.notes.map((note) => (
            <NoteRow key={note.path} note={note} depth={0} />
          ))}
          {tree.dirs.length === 0 && tree.notes.length === 0 && (
            <p className="tree-empty px-3 py-2.5 text-[12.5px] text-muted-foreground">{t("还没有笔记", "No notes yet")}</p>
          )}
        </TreeContext.Provider>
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
        folder={dialog?.kind === "new-note" ? dialog.folder : ""}
        templates={templatePicker ? templates : []}
        busy={actions.busy}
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

      {actions.dialogs}
    </div>
  );
}

type StartDragProps = {
  onPointerDown: (event: React.PointerEvent, path: string, isFolder: boolean) => void;
  onClickCapture: (event: React.MouseEvent) => void;
};

type TreeContextValue = {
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
  onMenuAction: (entry: FileEntry, action: FileEntryMenuAction) => void;
  inlineParent: string | null;
  renderInlineRow: (depth: number) => React.ReactNode;
};

const TreeContext = createContext<TreeContextValue | null>(null);

function useTreeContext(): TreeContextValue {
  const value = useContext(TreeContext);
  if (!value) throw new Error("Tree rows must render inside FileTree");
  return value;
}

function TreeDir({ node, depth }: { node: DirNode; depth: number }) {
  const { t } = useTranslation();
  const {
    expanded,
    menuPath,
    folderIcons,
    dragTarget,
    startDragProps,
    onMenu,
    onToggle,
    onNewNote,
    onNewFolder,
    onMenuAction,
    inlineParent,
    renderInlineRow,
  } = useTreeContext();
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
  const entry: FileEntry = { path: node.path, isFolder: true };
  return (
    <div>
      <div
        className={cn("tree-row group relative flex min-h-[27px] items-center gap-0.5 rounded-[5px] pr-0.5 hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-active)]", dragTarget === node.path && "drag-over")}
        style={{ paddingLeft: depth * 12 + 4 }}
        data-folder-drop={node.path}
        onPointerDown={(event) => startDragProps.onPointerDown(event, node.path, true)}
        onClickCapture={startDragProps.onClickCapture}
      >
        <button type="button" className={cn("tree-twist inline-flex h-[22px] w-5 shrink-0 items-center justify-center text-muted-foreground", isOpen && "open")} onClick={() => onToggle(node.path)} aria-label={isOpen ? "Collapse" : "Expand"} aria-expanded={isOpen}>
          <ChevronRight className="size-3.5" />
        </button>
        <button type="button" className="tree-label flex h-[26px] min-w-0 flex-1 items-center gap-1.5 truncate text-left text-[13px] [&_svg]:shrink-0 [&_svg]:text-muted-foreground" onClick={() => onToggle(node.path)}>
          {icon ? <span className="folder-icon">{icon}</span> : isOpen ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
          <span className="truncate">{node.name}</span>
        </button>
        <div className="tree-row-actions hidden items-center gap-px group-hover:flex group-focus-within:flex">
          <Tip label={t("新建笔记", "New note")}>
            <Button variant="ghost" size="icon" type="button" className="mini-btn size-[22px] shrink-0 rounded text-muted-foreground hover:bg-[var(--sidebar-active)] hover:text-foreground [&_svg:not([class*='size-'])]:size-auto" aria-label={t("新建笔记", "New note")} onClick={() => onNewNote(node.path)}>
              <FilePlus2 className="size-3.5" />
            </Button>
          </Tip>
          <Tip label={t("新建子目录", "New subfolder")}>
            <Button variant="ghost" size="icon" type="button" className="mini-btn size-[22px] shrink-0 rounded text-muted-foreground hover:bg-[var(--sidebar-active)] hover:text-foreground [&_svg:not([class*='size-'])]:size-auto" aria-label={t("新建子目录", "New subfolder")} onClick={() => onNewFolder(node.path)}>
              <FolderPlus className="size-3.5" />
            </Button>
          </Tip>
          <div className="relative">
            <Tip label={t("更多", "More")}>
              <Button variant="ghost" size="icon" type="button" className="mini-btn size-[22px] shrink-0 rounded text-muted-foreground hover:bg-[var(--sidebar-active)] hover:text-foreground [&_svg:not([class*='size-'])]:size-auto" data-dropdown-trigger aria-label={t("更多", "More")} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(menuOpen ? null : `dir:${node.path}`)}>
                <MoreHorizontal className="size-3.5" />
              </Button>
            </Tip>
            <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu">
              <FileEntryMenuItems
                entry={entry}
                variant="tree"
                onSelect={(action) => {
                  onMenu(null);
                  onMenuAction(entry, action);
                }}
              />
            </Dropdown>
          </div>
        </div>
      </div>
      {childrenMounted && (
        <div className={cn("tree-children", animOpen && "open")} aria-hidden={!isOpen}>
          <div className="tree-children-inner">
          {inlineParent === node.path && renderInlineRow(depth + 1)}
          {node.dirs.map((child) => (
            <TreeDir key={child.path} node={child} depth={depth + 1} />
          ))}
          {node.notes.map((note) => (
            <NoteRow key={note.path} note={note} depth={depth + 1} />
          ))}
          </div>
        </div>
      )}
    </div>
  );
}

function NoteRow({ note, depth }: { note: NoteSummary; depth: number }) {
  const { t } = useTranslation();
  const { selected, menuPath, startDragProps, onMenu, onOpen, onMenuAction } = useTreeContext();
  const path = note.path || note.id;
  const menuOpen = menuPath === path;
  const entry: FileEntry = { path, isFolder: false, title: note.title, favorite: note.favorite };
  return (
    <div
      className={cn("tree-row note-row group relative flex min-h-[27px] items-center gap-0.5 rounded-[5px] pr-0.5 hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-active)]", selected === path && "active")}
      data-note-path={path}
      style={{ paddingLeft: depth * 12 + 20 }}
      onPointerDown={(event) => startDragProps.onPointerDown(event, path, false)}
      onClickCapture={startDragProps.onClickCapture}
    >
      <button type="button" className="tree-label flex h-[26px] min-w-0 flex-1 items-center gap-1.5 truncate text-left text-[13px] [&_svg]:shrink-0 [&_svg]:text-muted-foreground" onClick={() => onOpen(path)}>
        {note.icon ? <span className="note-icon w-4 text-center text-[13px]">{note.icon}</span> : <FileText className="size-4" />}
        <span className="truncate">{note.title || path}</span>
        {note.favorite && <Star className="size-3 shrink-0 fill-current text-[var(--brand3)]" />}
      </button>
      <div className="tree-row-actions hidden items-center gap-px group-hover:flex group-focus-within:flex">
        <div className="relative">
          <Tip label={t("更多", "More")}>
            <Button variant="ghost" size="icon" type="button" className="mini-btn size-[22px] shrink-0 rounded text-muted-foreground hover:bg-[var(--sidebar-active)] hover:text-foreground [&_svg:not([class*='size-'])]:size-auto" data-dropdown-trigger aria-label={t("更多", "More")} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(menuOpen ? null : path)}>
              <MoreHorizontal className="size-3.5" />
            </Button>
          </Tip>
          <Dropdown open={menuOpen} onClose={() => onMenu(null)} className="context-menu right">
            <FileEntryMenuItems
              entry={entry}
              variant="tree"
              onSelect={(action) => {
                onMenu(null);
                onMenuAction(entry, action);
              }}
            />
          </Dropdown>
        </div>
      </div>
    </div>
  );
}
