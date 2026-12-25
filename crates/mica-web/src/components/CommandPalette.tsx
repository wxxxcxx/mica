import { useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  Hash,
  Home,
  Inbox,
  Network,
  LayoutTemplate,
  HeartPulse,
  Paperclip,
  Trash2,
  Settings,
  RefreshCw,
  Plus,
  Search,
  Moon,
  Sun,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { NoteSummary, SearchHit, TagMetadata } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { BodyPortal } from "./ui";
import { useDebounced } from "./ui";
import type { ViewName } from "./Sidebar";

type PaletteItem = {
  key: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
};

export function CommandPalette({
  open,
  query,
  onQueryChange,
  lang,
  prefs,
  notes,
  tags,
  onClose,
  onOpenNote,
  onOpenTag,
  onNavigate,
  onNewNote,
  onReindex,
  onToggleTheme,
  onToggleSource,
}: {
  open: boolean;
  // Query lives in App so crossing the phone breakpoint can hand it
  // to the search page (and back) without losing what was typed.
  query: string;
  onQueryChange: (next: string) => void;
  lang: Lang;
  prefs: Prefs;
  notes: NoteSummary[];
  tags: TagMetadata[];
  onClose: () => void;
  onOpenNote: (path: string) => void;
  onOpenTag: (tag: string) => void;
  onNavigate: (view: ViewName) => void;
  onNewNote: () => void;
  onReindex: () => void;
  onToggleTheme: () => void;
  onToggleSource: () => void;
}) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounced = useDebounced(query, 180);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const trimmed = debounced.trim();
  const tagMode = query.trim().startsWith("#");

  useEffect(() => {
    if (!open) return;
    if (!trimmed) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void apiClient
      .search(trimmed, { limit: 30 })
      .then((result) => {
        if (!cancelled) setHits(result);
      })
      .catch(() => {
        if (!cancelled) setHits([]);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, trimmed]);

  const commands: PaletteItem[] = useMemo(
    () => [
      { key: "cmd-new", group: "commands", label: tr(lang, "新建笔记", "New note"), icon: <Plus className="size-4" />, run: onNewNote },
      { key: "cmd-inbox", group: "commands", label: tr(lang, "打开收件箱", "Open inbox"), icon: <Inbox className="size-4" />, run: () => onNavigate("inbox") },
      { key: "cmd-graph", group: "commands", label: tr(lang, "打开图谱", "Open graph"), icon: <Network className="size-4" />, run: () => onNavigate("graph") },
      { key: "cmd-templates", group: "commands", label: tr(lang, "打开模板管理", "Open templates"), icon: <LayoutTemplate className="size-4" />, run: () => onNavigate("templates") },
      { key: "cmd-health", group: "commands", label: tr(lang, "打开库健康", "Open vault health"), icon: <HeartPulse className="size-4" />, run: () => onNavigate("health") },
      { key: "cmd-attachments", group: "commands", label: tr(lang, "打开附件管理", "Open attachments"), icon: <Paperclip className="size-4" />, run: () => onNavigate("attachments") },
      { key: "cmd-trash", group: "commands", label: tr(lang, "打开回收站", "Open trash"), icon: <Trash2 className="size-4" />, run: () => onNavigate("trash") },
      { key: "cmd-tags", group: "commands", label: tr(lang, "打开标签管理", "Open tag manager"), icon: <Hash className="size-4" />, run: () => onNavigate("tags") },
      { key: "cmd-settings", group: "commands", label: tr(lang, "打开设置", "Open settings"), icon: <Settings className="size-4" />, run: () => onNavigate("settings") },
      { key: "cmd-source", group: "commands", label: tr(lang, "Markdown 源码", "Markdown source"), icon: <FileText className="size-4" />, run: () => { onClose(); onToggleSource(); } },
      { key: "cmd-home", group: "commands", label: tr(lang, "回到主页", "Go home"), icon: <Home className="size-4" />, run: () => onNavigate("home") },
      { key: "cmd-reindex", group: "commands", label: tr(lang, "重建索引", "Rebuild index"), icon: <RefreshCw className="size-4" />, run: onReindex },
      {
        key: "cmd-theme",
        group: "commands",
        label: tr(lang, "切换明暗主题", "Toggle light / dark"),
        icon: prefs.themeMode === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />,
        run: onToggleTheme,
      },
    ],
    [lang, prefs.themeMode, onNavigate, onNewNote, onReindex, onToggleTheme, onToggleSource, onClose],
  );

  const commandQuery = query.trim().toLowerCase();
  const matchedCommands = commands.filter((item) => {
    if (!commandQuery) return true;
    return item.label.toLowerCase().includes(commandQuery.replace(/^#/, ""));
  });

  const matchingTags = tagMode
    ? tags.filter((tag) => tag.tag.toLowerCase().includes(query.trim().slice(1).toLowerCase())).slice(0, 8)
    : [];

  function hitItem(hit: SearchHit): PaletteItem {
    const isAttachment = hit.kind === "attachment";
    const path = hit.attachment_path ?? hit.path;
    return {
      key: `${isAttachment ? "attachment" : "hit"}-${path}`,
      group: isAttachment ? "attachments" : "notes",
      label: hit.title || path,
      hint: hit.snippet ? `${path} · ${hit.snippet}` : path,
      icon: isAttachment ? <Paperclip className="size-4" /> : <FileText className="size-4" />,
      run: () => {
        onClose();
        if (isAttachment) {
          window.open(`/api/asset/${encodePath(path)}`, "_blank", "noopener,noreferrer");
        } else {
          onOpenNote(path);
        }
      },
    };
  }

  const items: PaletteItem[] = [];
  if (tagMode) {
    for (const tag of matchingTags) {
      items.push({
        key: `tag-${tag.tag}`,
        group: "tags",
        label: `#${tag.tag}`,
        hint: `${tag.count} ${tr(lang, "篇", "notes")}${tag.family_total > tag.count ? ` · ${tag.family_total} ${tr(lang, "含子标签", "incl. nested")}` : ""}`,
        icon: <Hash className="size-4" />,
        run: () => {
          onClose();
          onOpenTag(tag.tag);
        },
      });
    }
    for (const hit of hits) {
      if (hit.kind !== "attachment") items.push(hitItem(hit));
    }
  } else if (trimmed) {
    for (const hit of hits) items.push(hitItem(hit));
    for (const item of matchedCommands) items.push(item);
  } else {
    const recent = [...notes]
      .sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""))
      .slice(0, 6);
    for (const note of recent) {
      items.push({
        key: `recent-${note.path}`,
        group: "recent",
        label: note.title || note.path,
        hint: note.path,
        icon: <FileText className="size-4" />,
        run: () => {
          onClose();
          onOpenNote(note.path);
        },
      });
    }
    for (const item of commands) items.push(item);
  }

  useEffect(() => {
    setActive((index) => Math.min(index, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setActive((index) => (items.length ? (index + 1) % items.length : 0));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActive((index) => (items.length ? (index - 1 + items.length) % items.length : 0));
      } else if (event.key === "Enter") {
        const item = items[active];
        if (item) {
          event.preventDefault();
          item.run();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, active, onClose]);

  if (!open) return null;

  let lastGroup = "";
  return (
    <BodyPortal>
    <div className="cmd-overlay" role="dialog" aria-modal="true" aria-label={tr(lang, "搜索与命令", "Search and commands")} onMouseDown={onClose}>
      <div className="cmd-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          {tagMode ? <Hash className="size-4" /> : <Search className="size-4" />}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              onQueryChange(e.target.value);
              setActive(0);
            }}
            placeholder={tr(lang, "搜索笔记或命令；输入 #标签 只搜标签…", "Search notes or commands; type #tag to search tags…")}
            autoComplete="off"
            spellCheck={false}
          />
          {searching && <span className="cmd-searching">{tr(lang, "搜索中…", "Searching…")}</span>}
          <kbd>Esc</kbd>
        </div>
        <div className="cmd-list">
          {items.map((item, index) => {
            const showGroup = item.group !== lastGroup;
            lastGroup = item.group;
            const groupLabel =
              item.group === "tags"
                ? tr(lang, "标签", "Tags")
                : item.group === "notes"
                  ? tr(lang, "笔记", "Notes")
                  : item.group === "attachments"
                    ? tr(lang, "附件", "Attachments")
                    : item.group === "recent"
                      ? tr(lang, "最近编辑", "Recently edited")
                      : tr(lang, "命令", "Commands");
            return (
              <div key={item.key}>
                {showGroup && <div className="cmd-group">{groupLabel}</div>}
                <button
                  type="button"
                  className={cn("cmd-item", index === active && "active")}
                  onMouseEnter={() => setActive(index)}
                  onClick={item.run}
                >
                  <span className="cmd-icon">{item.icon}</span>
                  <span className="cmd-label">{item.label}</span>
                  {item.hint && <span className="cmd-hint mono">{item.hint}</span>}
                </button>
              </div>
            );
          })}
          {items.length === 0 && (
            <div className="cmd-empty">
              {searching ? tr(lang, "正在搜索…", "Searching…") : tr(lang, "没有匹配结果", "No matches")}
            </div>
          )}
        </div>
        <div className="cmd-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> {tr(lang, "选择", "select")}</span>
          <span><kbd>Enter</kbd> {tr(lang, "打开", "open")}</span>
          <span className="ml-auto">{tr(lang, "输入 # 进入标签搜索", "Type # for tag search")}</span>
        </div>
      </div>
    </div>
    </BodyPortal>
  );
}
