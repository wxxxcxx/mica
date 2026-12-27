import { useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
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
  X,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { NoteSummary, SearchHit, TagMetadata } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import {
  loadRecentSearches,
  recordRecentSearch,
  saveRecentSearches,
} from "@/lib/recentSearches";
import { BodyPortal, useDebounced } from "./ui";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command";
import type { ViewName } from "./Sidebar";

type PaletteItem = {
  key: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  /** Fill the query and stay open (recent searches, common tags). */
  keepOpen?: boolean;
  /** Recent-search entry index, for the per-row delete button. */
  recentIndex?: number;
  run: () => void;
};

function highlight(text: string, query: string): React.ReactNode {
  const q = query.trim().replace(/^#/, "");
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let start = 0;
  let index = lower.indexOf(needle, start);
  let key = 0;
  while (index !== -1) {
    if (index > start) parts.push(text.slice(start, index));
    parts.push(<mark key={key++}>{text.slice(index, index + q.length)}</mark>);
    start = index + q.length;
    index = lower.indexOf(needle, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts.length ? parts : text;
}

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
  onCreateNote,
  onOpenFullSearch,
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
  /** Create a note titled with the unmatched query (design: Enter creates). */
  onCreateNote: (title: string) => void;
  /** Leave the palette for the full-text results page with this query. */
  onOpenFullSearch: (query: string) => void;
  onReindex: () => void;
  onToggleTheme: () => void;
  onToggleSource: () => void;
}) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());
  const inputRef = useRef<HTMLInputElement>(null);
  const debounced = useDebounced(query, 180);

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentSearches());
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

  function remember(q: string) {
    setRecent((current) => {
      const next = recordRecentSearch(current, q);
      saveRecentSearches(next);
      return next;
    });
  }

  // Every executed item closes the palette first (design runCmd), so a
  // navigation command never leaves the panel covering its target page.
  function execute(item: PaletteItem) {
    if (item.keepOpen) {
      item.run();
      inputRef.current?.focus();
      return;
    }
    remember(query);
    onClose();
    item.run();
  }

  const commands: PaletteItem[] = useMemo(
    () => [
      { key: "cmd-new", group: "commands", label: tr(lang, "新建笔记", "New note"), hint: tr(lang, "先选模板（空白默认）", "Pick a template (blank by default)"), icon: <Plus className="size-4" />, run: onNewNote },
      { key: "cmd-search", group: "commands", label: tr(lang, "全文搜索结果", "Full-text search results"), hint: tr(lang, "按标题、正文、标签查找", "Search title, body and tags"), icon: <Search className="size-4" />, run: () => onOpenFullSearch(query.trim()) },
      { key: "cmd-inbox", group: "commands", label: tr(lang, "打开收件箱", "Open inbox"), icon: <Inbox className="size-4" />, run: () => onNavigate("inbox") },
      { key: "cmd-graph", group: "commands", label: tr(lang, "打开图谱", "Open graph"), icon: <Network className="size-4" />, run: () => onNavigate("graph") },
      { key: "cmd-templates", group: "commands", label: tr(lang, "打开模板管理", "Open templates"), icon: <LayoutTemplate className="size-4" />, run: () => onNavigate("templates") },
      { key: "cmd-health", group: "commands", label: tr(lang, "打开库健康", "Open vault health"), icon: <HeartPulse className="size-4" />, run: () => onNavigate("health") },
      { key: "cmd-attachments", group: "commands", label: tr(lang, "打开附件管理", "Open attachments"), icon: <Paperclip className="size-4" />, run: () => onNavigate("attachments") },
      { key: "cmd-trash", group: "commands", label: tr(lang, "打开回收站", "Open trash"), icon: <Trash2 className="size-4" />, run: () => onNavigate("trash") },
      { key: "cmd-tags", group: "commands", label: tr(lang, "打开标签管理", "Open tag manager"), icon: <Hash className="size-4" />, run: () => onNavigate("tags") },
      { key: "cmd-settings", group: "commands", label: tr(lang, "打开设置", "Open settings"), icon: <Settings className="size-4" />, run: () => onNavigate("settings") },
      { key: "cmd-source", group: "commands", label: tr(lang, "Markdown 源码", "Markdown source"), icon: <FileText className="size-4" />, run: onToggleSource },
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
    [lang, prefs.themeMode, query, onNavigate, onNewNote, onOpenFullSearch, onReindex, onToggleTheme, onToggleSource],
  );

  const commandQuery = query.trim().toLowerCase().replace(/^#/, "");
  const matchedCommands = commands.filter(
    (item) =>
      !commandQuery ||
      item.label.toLowerCase().includes(commandQuery) ||
      (item.hint ?? "").toLowerCase().includes(commandQuery),
  );

  const matchingTags = tagMode
    ? tags
        .filter((tag) => tag.tag.toLowerCase().includes(query.trim().slice(1).toLowerCase()))
        .sort((a, b) => b.family_total - a.family_total)
        .slice(0, 8)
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
        if (isAttachment) {
          window.open(`/api/asset/${encodePath(path)}`, "_blank", "noopener,noreferrer");
        } else {
          onOpenNote(path);
        }
      },
    };
  }

  const groups: { id: string; label: string; items: PaletteItem[] }[] = [];
  const pushGroup = (id: string, label: string, items: PaletteItem[]) => {
    if (items.length) groups.push({ id, label, items });
  };

  if (tagMode) {
    pushGroup(
      "tags",
      tr(lang, "标签", "Tags"),
      matchingTags.map((tag) => ({
        key: `tag-${tag.tag}`,
        group: "tags",
        label: `#${tag.tag}`,
        hint: `${tag.count} ${tr(lang, "篇", "notes")}${tag.family_total > tag.count ? ` · ${tag.family_total} ${tr(lang, "含子标签", "incl. nested")}` : ""}`,
        icon: <Hash className="size-4" />,
        run: () => onOpenTag(tag.tag),
      })),
    );
    pushGroup(
      "notes",
      tr(lang, "带此标签的笔记", "Notes with this tag"),
      hits.filter((hit) => hit.kind !== "attachment").map(hitItem),
    );
  } else if (trimmed) {
    pushGroup("notes", tr(lang, "笔记", "Notes"), hits.filter((h) => h.kind !== "attachment").map(hitItem));
    pushGroup("attachments", tr(lang, "附件", "Attachments"), hits.filter((h) => h.kind === "attachment").map(hitItem));
    pushGroup("commands", tr(lang, "命令", "Commands"), matchedCommands);
    if (!searching && trimmed === query.trim() && hits.length === 0 && matchedCommands.length === 0) {
      // No match: Enter creates a note with this title (design), except
      // in #tag mode where creating would be a surprise.
      pushGroup("create", tr(lang, "新建", "Create"), [
        {
          key: "create-from-query",
          group: "create",
          label: tr(lang, `用「${trimmed}」新建一篇笔记`, `Create a note titled “${trimmed}”`),
          hint: tr(lang, "没有匹配的笔记或命令", "No matching notes or commands"),
          icon: <Plus className="size-4" />,
          run: () => onCreateNote(trimmed),
        },
      ]);
    }
  } else {
    pushGroup(
      "recent-searches",
      tr(lang, "最近搜索", "Recent searches"),
      recent.map((entry, index) => ({
        key: `recent-search-${entry}`,
        group: "recent-searches",
        label: entry,
        icon: <Clock className="size-4" />,
        keepOpen: true,
        recentIndex: index,
        run: () => onQueryChange(entry),
      })),
    );
    pushGroup(
      "common-tags",
      tr(lang, "常用标签", "Common tags"),
      [...tags]
        .sort((a, b) => b.family_total - a.family_total)
        .slice(0, 8)
        .map((tag) => ({
          key: `common-tag-${tag.tag}`,
          group: "common-tags",
          label: `#${tag.tag}`,
          hint: `${tag.family_total} ${tr(lang, "篇", "notes")}`,
          icon: <Hash className="size-4" />,
          keepOpen: true,
          run: () => onQueryChange(`#${tag.tag}`),
        })),
    );
    pushGroup(
      "recent",
      tr(lang, "最近编辑", "Recently edited"),
      [...notes]
        .sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""))
        .slice(0, 5)
        .map((note) => ({
          key: `recent-${note.path}`,
          group: "recent",
          label: note.title || note.path,
          hint: note.path,
          icon: <FileText className="size-4" />,
          run: () => onOpenNote(note.path),
        })),
    );
    pushGroup("commands", tr(lang, "命令", "Commands"), commands);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const itemCount = groups.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <BodyPortal>
      <div
        className="cmd-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={tr(lang, "搜索与命令", "Search and commands")}
        onMouseDown={onClose}
      >
        <div className="cmd-panel" onMouseDown={(e) => e.stopPropagation()}>
          {/* Official shadcn Command (cmdk). Filtering is ours (server
              search + command matching), so cmdk filtering is off and
              it only owns selection/keyboard. */}
          <Command shouldFilter={false} loop className="cmd-root">
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={onQueryChange}
              placeholder={tr(
                lang,
                "搜索笔记或命令；输入 #标签 只搜标签…",
                "Search notes or commands; type #tag to search tags…",
              )}
              autoComplete="off"
              spellCheck={false}
            />
            <CommandList className="cmd-list">
              {itemCount === 0 && (
                <CommandEmpty className="cmd-empty">
                  {searching
                    ? tr(lang, "正在搜索…", "Searching…")
                    : tagMode
                      ? tr(
                          lang,
                          `没有匹配「${query.trim()}」的标签或笔记，换个标签名，或删掉 # 做全文搜索`,
                          `No tags or notes match “${query.trim()}”. Try another tag, or drop the # for full-text search`,
                        )
                      : tr(lang, "没有匹配结果", "No matches")}
                </CommandEmpty>
              )}
              {groups.map((group) => (
                <CommandGroup
                  key={group.id}
                  heading={
                    group.id === "recent-searches" ? (
                      <span className="cmd-group-head">
                        <span>{group.label}</span>
                        <button
                          type="button"
                          className="cmd-group-clear"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setRecent([]);
                            saveRecentSearches([]);
                            inputRef.current?.focus();
                          }}
                        >
                          {tr(lang, "清除", "Clear")}
                        </button>
                      </span>
                    ) : (
                      group.label
                    )
                  }
                >
                  {group.items.map((item) => (
                    <CommandItem
                      key={item.key}
                      value={item.key}
                      className="cmd-item"
                      onSelect={() => execute(item)}
                    >
                      <span className="cmd-icon">{item.icon}</span>
                      <span className="cmd-label">{highlight(item.label, query)}</span>
                      {item.hint && (
                        <span className="cmd-hint">{highlight(item.hint, query)}</span>
                      )}
                      {item.recentIndex !== undefined && (
                        <button
                          type="button"
                          className="cmd-recent-x"
                          aria-label={tr(lang, "删除这条最近搜索", "Delete this recent search")}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRecent((current) => {
                              const next = current.filter((_, i) => i !== item.recentIndex);
                              saveRecentSearches(next);
                              return next;
                            });
                            inputRef.current?.focus();
                          }}
                        >
                          <X className="size-3.5" />
                        </button>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
          <div className="cmd-foot">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> {tr(lang, "选择", "select")}
            </span>
            <span>
              <kbd>Enter</kbd> {tr(lang, "打开", "open")}
            </span>
            {searching && <span className="cmd-searching">{tr(lang, "搜索中…", "Searching…")}</span>}
            <button
              type="button"
              className="cmd-all-results"
              onClick={() => {
                remember(query);
                onClose();
                onOpenFullSearch(query.trim());
              }}
            >
              {tagMode
                ? tr(lang, "查看全部标签结果", "See all tag results")
                : tr(lang, "查看全文结果", "See full-text results")}
            </button>
          </div>
        </div>
      </div>
    </BodyPortal>
  );
}
