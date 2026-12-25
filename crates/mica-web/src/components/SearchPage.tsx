import { useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  FileText,
  Hash,
  HeartPulse,
  Home,
  Inbox,
  LayoutTemplate,
  Network,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  X,
  Moon,
  Sun,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { NoteSummary, SearchHit, TagMetadata } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDebounced } from "./ui";
import type { ViewName } from "./Sidebar";

export type SearchScope = "all" | "title" | "body" | "tags" | "tagmode";
type Scope = SearchScope;

type CommandItem = {
  key: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  keywords: string;
  run: () => void;
};

const RECENT_KEY = "mica.recentSearches.v1";
const MAX_RECENT = 8;

function loadRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function saveRecent(items: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, MAX_RECENT)));
  } catch {
    // storage may be unavailable; recent searches stay in memory
  }
}

function highlightText(text: string, query: string): React.ReactNode {
  const q = query.trim();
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
  return parts.length > 0 ? parts : text;
}

function parseTagQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("#")) return null;
  return trimmed.slice(1).trim().toLowerCase();
}

export function SearchPage({
  lang,
  prefs,
  notes,
  tags,
  query,
  onQueryChange,
  scope,
  onScopeChange,
  autoFocus,
  initialScroll,
  onScrollChange,
  onBack,
  onOpenNote,
  onNavigate,
  onNewNote,
  onReindex,
  onToggleTheme,
  onToggleSource,
}: {
  lang: Lang;
  prefs: Prefs;
  notes: NoteSummary[];
  tags: TagMetadata[];
  query: string;
  onQueryChange: (next: string) => void;
  // Scope lives in App so leaving and returning keeps the chosen chip.
  scope: SearchScope;
  onScopeChange: (next: SearchScope) => void;
  // Only a fresh entry (tab bar / palette conversion) grabs focus;
  // returning via Back must not pop the keyboard again.
  autoFocus: boolean;
  initialScroll: number;
  onScrollChange: (scrollTop: number) => void;
  onBack: () => void;
  onOpenNote: (path: string) => void;
  onNavigate: (view: ViewName) => void;
  onNewNote: () => void;
  onReindex: () => void;
  onToggleTheme: () => void;
  onToggleSource: () => void;
}) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const debounced = useDebounced(query, 180);
  const trimmed = debounced.trim();
  const tagQuery = parseTagQuery(query);
  const tagMode = tagQuery !== null;
  const effectiveScope: Scope = tagMode ? "tagmode" : scope;

  useEffect(() => {
    if (autoFocus) requestAnimationFrame(() => inputRef.current?.focus());
    if (bodyRef.current) bodyRef.current.scrollTop = initialScroll;
    // Mount-only: focus/scroll are entry conditions, not reactive props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!trimmed) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void apiClient
      .search(trimmed, { limit: 50 })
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
  }, [trimmed]);

  function recordRecent(value: string) {
    const q = value.trim();
    if (!q) return;
    setRecent((current) => {
      const next = [q, ...current.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT);
      saveRecent(next);
      return next;
    });
  }

  function deleteRecent(index: number) {
    setRecent((current) => {
      const next = current.filter((_, i) => i !== index);
      saveRecent(next);
      return next;
    });
  }

  function clearRecent() {
    setRecent([]);
    saveRecent([]);
  }

  function setScopeChip(next: Scope) {
    if (next === "tagmode") {
      const base = query.trim().startsWith("#") ? query.trim() : `#${query.trim()}`;
      onQueryChange(base === "#" ? "#" : base);
      onScopeChange("tagmode");
      inputRef.current?.focus();
      return;
    }
    if (query.trim().startsWith("#")) {
      const stripped = query.trim().replace(/^#+\s*/, "");
      onQueryChange(stripped);
    }
    onScopeChange(next);
    inputRef.current?.focus();
  }

  function openResult(hit: SearchHit) {
    recordRecent(query);
    const isAttachment = hit.kind === "attachment";
    const path = hit.attachment_path ?? hit.path;
    if (isAttachment) {
      window.open(`/api/asset/${encodePath(path)}`, "_blank", "noopener,noreferrer");
    } else {
      onOpenNote(path);
    }
  }

  const commands: CommandItem[] = useMemo(
    () => [
      {
        key: "new",
        label: tr(lang, "新建笔记", "New note"),
        hint: tr(lang, "选择模板并创建", "Pick a template and create"),
        icon: <Plus className="size-4" />,
        keywords: "new note create 新建 笔记",
        run: onNewNote,
      },
      {
        key: "inbox",
        label: tr(lang, "打开收件箱", "Open inbox"),
        hint: tr(lang, "随手记下的想法", "Quick captures"),
        icon: <Inbox className="size-4" />,
        keywords: "inbox capture 收件箱",
        run: () => onNavigate("inbox"),
      },
      {
        key: "files",
        label: tr(lang, "打开文件", "Open files"),
        hint: tr(lang, "浏览收藏、最近与文件夹", "Browse favorites, recent and folders"),
        icon: <FileText className="size-4" />,
        keywords: "files folder 文件 文件夹",
        run: () => onNavigate("files"),
      },
      {
        key: "graph",
        label: tr(lang, "打开图谱", "Open graph"),
        hint: tr(lang, "查看笔记之间的链接", "Explore note links"),
        icon: <Network className="size-4" />,
        keywords: "graph links 图谱",
        run: () => onNavigate("graph"),
      },
      {
        key: "templates",
        label: tr(lang, "打开模板管理", "Open templates"),
        hint: tr(lang, "维护新建笔记模板", "Manage note templates"),
        icon: <LayoutTemplate className="size-4" />,
        keywords: "template 模板",
        run: () => onNavigate("templates"),
      },
      {
        key: "tags",
        label: tr(lang, "打开标签管理", "Open tag manager"),
        hint: tr(lang, "重命名、合并与清理标签", "Rename, merge and clean tags"),
        icon: <Hash className="size-4" />,
        keywords: "tags 标签",
        run: () => onNavigate("tags"),
      },
      {
        key: "health",
        label: tr(lang, "打开库健康", "Open vault health"),
        hint: tr(lang, "死链 / 孤儿 / 缺失附件 / 解析错误", "Broken links, orphans, missing assets"),
        icon: <HeartPulse className="size-4" />,
        keywords: "health audit 库健康",
        run: () => onNavigate("health"),
      },
      {
        key: "attachments",
        label: tr(lang, "打开附件管理", "Open attachments"),
        hint: tr(lang, "附件与孤儿清理", "Attachments and orphan cleanup"),
        icon: <Paperclip className="size-4" />,
        keywords: "attachments 附件",
        run: () => onNavigate("attachments"),
      },
      {
        key: "trash",
        label: tr(lang, "打开回收站", "Open trash"),
        hint: tr(lang, "恢复或彻底删除已删笔记", "Restore or delete trashed notes"),
        icon: <Trash2 className="size-4" />,
        keywords: "trash 回收站",
        run: () => onNavigate("trash"),
      },
      {
        key: "settings",
        label: tr(lang, "打开设置", "Open settings"),
        hint: tr(lang, "通用、外观、编辑器与存储", "General, appearance, editor and storage"),
        icon: <Settings className="size-4" />,
        keywords: "settings 设置",
        run: () => onNavigate("settings"),
      },
      {
        key: "source",
        label: tr(lang, "Markdown 源码", "Markdown source"),
        hint: tr(lang, "切换当前笔记的原文模式", "Toggle source mode for the current note"),
        icon: <FileText className="size-4" />,
        keywords: "source markdown 源码",
        run: onToggleSource,
      },
      {
        key: "home",
        label: tr(lang, "回到主页", "Go home"),
        hint: tr(lang, "最近编辑与库概览", "Recent edits and vault overview"),
        icon: <Home className="size-4" />,
        keywords: "home 主页",
        run: () => onNavigate("home"),
      },
      {
        key: "reindex",
        label: tr(lang, "重建索引", "Rebuild index"),
        hint: tr(lang, "重新整理搜索索引", "Rebuild the search index"),
        icon: <RefreshCw className="size-4" />,
        keywords: "reindex rebuild 重建 索引",
        run: onReindex,
      },
      {
        key: "theme",
        label: tr(lang, "切换明暗主题", "Toggle light / dark"),
        hint: tr(lang, "切换浅色与深色外观", "Switch light and dark appearance"),
        icon: prefs.themeMode === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />,
        keywords: "theme dark light 主题",
        run: onToggleTheme,
      },
    ],
    [lang, prefs.themeMode, onNavigate, onNewNote, onReindex, onToggleTheme, onToggleSource],
  );

  const topTags = useMemo(
    () => [...tags].sort((a, b) => b.count - a.count).slice(0, 8),
    [tags],
  );
  const recentNotes = useMemo(
    () =>
      [...notes]
        .sort((a, b) => String(b.updated ?? b.created ?? "").localeCompare(String(a.updated ?? a.created ?? "")))
        .slice(0, 6),
    [notes],
  );

  const tagMatches = useMemo(() => {
    if (tagQuery === null) return [] as TagMetadata[];
    return tags
      .filter((tag) => !tagQuery || tag.tag.toLowerCase().includes(tagQuery))
      .slice(0, 12);
  }, [tags, tagQuery]);

  const grouped = useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q || tagMode) {
      return {
        title: [] as SearchHit[],
        body: [] as SearchHit[],
        tags: [] as SearchHit[],
        commands: [] as CommandItem[],
      };
    }
    const title: SearchHit[] = [];
    const body: SearchHit[] = [];
    const tagHits: SearchHit[] = [];
    for (const hit of hits) {
      const inTitle = (hit.title || "").toLowerCase().includes(q);
      const inTags = hit.tags.some((tag) => tag.toLowerCase().includes(q));
      if (inTitle) title.push(hit);
      else if (inTags) tagHits.push(hit);
      else body.push(hit);
    }
    const commandHits =
      effectiveScope === "all"
        ? commands.filter((command) => {
            const hay = `${command.label} ${command.hint} ${command.keywords}`.toLowerCase();
            return hay.includes(q);
          })
        : [];
    return {
      title: effectiveScope === "all" || effectiveScope === "title" ? title : [],
      body: effectiveScope === "all" || effectiveScope === "body" ? body : [],
      tags: effectiveScope === "all" || effectiveScope === "tags" ? tagHits : [],
      commands: commandHits,
    };
  }, [trimmed, tagMode, hits, effectiveScope, commands]);

  const hasResults =
    grouped.title.length + grouped.body.length + grouped.tags.length + grouped.commands.length > 0 ||
    (tagMode && (tagMatches.length > 0 || hits.length > 0));

  const scopes: { id: Scope; label: string }[] = [
    { id: "all", label: tr(lang, "全部", "All") },
    { id: "title", label: tr(lang, "标题", "Title") },
    { id: "body", label: tr(lang, "正文", "Body") },
    { id: "tags", label: tr(lang, "标签", "Tags") },
    { id: "tagmode", label: tr(lang, "# 标签", "# Tag") },
  ];

  function hitRow(hit: SearchHit, group: "title" | "body" | "tags") {
    const isAttachment = hit.kind === "attachment";
    const path = hit.attachment_path ?? hit.path;
    const snippet = hit.snippet ?? "";
    const meta =
      group === "tags"
        ? `${hit.tags.map((tag) => `#${tag}`).join(" ")} · ${path}`
        : group === "body"
          ? snippet
            ? `…${snippet}…`
            : path
          : path;
    return (
      <button key={`${group}-${isAttachment ? "att" : "note"}-${path}`} type="button" className="search-row" onClick={() => openResult(hit)}>
        <span className="search-row-icon">{isAttachment ? <Paperclip className="size-4" /> : <FileText className="size-4" />}</span>
        <span className="search-row-main">
          <span className="search-row-title">{highlightText(hit.title || path, trimmed.replace(/^#/, ""))}</span>
          <span className="search-row-meta">{highlightText(meta, trimmed.replace(/^#/, ""))}</span>
        </span>
      </button>
    );
  }

  function commandRow(command: CommandItem) {
    return (
      <button
        key={command.key}
        type="button"
        className="search-row"
        onClick={() => {
          recordRecent(query);
          command.run();
        }}
      >
        <span className="search-row-icon">{command.icon}</span>
        <span className="search-row-main">
          <span className="search-row-title">{highlightText(command.label, trimmed)}</span>
          <span className="search-row-meta">{highlightText(command.hint, trimmed)}</span>
        </span>
      </button>
    );
  }

  return (
    <div className="search-page">
      <div className="search-page-head">
        <div className="search-input-row">
          {tagMode ? <Hash className="size-4" /> : <Search className="size-4" />}
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={tr(lang, "搜索笔记或命令；输入 #标签 只搜标签…", "Search notes or commands; type #tag to search tags…")}
            autoComplete="off"
            spellCheck={false}
            aria-label={tr(lang, "搜索", "Search")}
          />
          {query.trim() && (
            <button
              type="button"
              className="search-clear"
              aria-label={tr(lang, "清除搜索", "Clear search")}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                onQueryChange("");
                onScopeChange("all");
                inputRef.current?.focus();
              }}
            >
              <X className="size-4" />
            </button>
          )}
          <button type="button" className="search-cancel" onClick={onBack}>
            {tr(lang, "取消", "Cancel")}
          </button>
        </div>
        <div className="search-scope" role="tablist" aria-label={tr(lang, "搜索范围", "Search scope")}>
          {scopes.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={effectiveScope === item.id}
              className={cn(effectiveScope === item.id && "active")}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setScopeChip(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="search-page-body" ref={bodyRef} onScroll={(event) => onScrollChange(event.currentTarget.scrollTop)}>
        {!trimmed ? (
          <>
            {recent.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "最近搜索", "Recent searches")}</h2>
                  <button type="button" className="search-group-action" onClick={clearRecent}>
                    {tr(lang, "清除", "Clear")}
                  </button>
                </div>
                {recent.map((item, index) => (
                  <div key={`${item}-${index}`} className="search-recent-row">
                    <button type="button" className="search-row" onClick={() => { onQueryChange(item); inputRef.current?.focus(); }}>
                      <span className="search-row-icon"><Clock className="size-4" /></span>
                      <span className="search-row-main"><span className="search-row-title">{item}</span></span>
                    </button>
                    <button
                      type="button"
                      className="search-recent-delete"
                      aria-label={tr(lang, "删除这条最近搜索", "Delete this recent search")}
                      onClick={() => deleteRecent(index)}
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                ))}
              </section>
            )}
            {topTags.length > 0 && (
              <section className="search-group">
                <div className="search-group-head"><h2>{tr(lang, "常用标签", "Frequent tags")}</h2></div>
                <div className="search-tag-chips">
                  {topTags.map((tag) => (
                    <button key={tag.tag} type="button" onClick={() => { onQueryChange(`#${tag.tag}`); inputRef.current?.focus(); }}>
                      #{tag.tag}
                      <span>{tag.count}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <section className="search-group">
              <div className="search-group-head">
                <h2>{tr(lang, "最近编辑", "Recently edited")}</h2>
                <span>{recentNotes.length}</span>
              </div>
              {recentNotes.map((note) => (
                <button key={note.path} type="button" className="search-row" onClick={() => onOpenNote(note.path)}>
                  <span className="search-row-icon">{note.icon ?? <FileText className="size-4" />}</span>
                  <span className="search-row-main">
                    <span className="search-row-title">{note.title || note.path}</span>
                    <span className="search-row-meta">
                      {formatDisplay(note.updated ?? note.created, prefs)} · {note.path}
                    </span>
                  </span>
                </button>
              ))}
            </section>
            <section className="search-group">
              <div className="search-group-head">
                <h2>{tr(lang, "命令", "Commands")}</h2>
                <span>{commands.length}</span>
              </div>
              {commands.map(commandRow)}
            </section>
          </>
        ) : tagMode ? (
          <>
            <div className="search-mode-hint">
              <Hash className="size-4" />
              <span>
                {tr(lang, "标签搜索", "Tag search")} ·{" "}
                {tagQuery
                  ? tr(lang, `只匹配标签并列出带 #${tagQuery} 的笔记`, `Matches tags and lists notes tagged #${tagQuery}`)
                  : tr(lang, "继续输入标签名", "Keep typing a tag name")}
              </span>
            </div>
            {tagMatches.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "标签", "Tags")}</h2>
                  <span>{tagMatches.length}</span>
                </div>
                {tagMatches.map((tag) => (
                  <button
                    key={tag.tag}
                    type="button"
                    className="search-row"
                    onClick={() => { onQueryChange(`#${tag.tag}`); inputRef.current?.focus(); }}
                  >
                    <span className="search-row-icon"><Hash className="size-4" /></span>
                    <span className="search-row-main">
                      <span className="search-row-title">{highlightText(`#${tag.tag}`, tagQuery ?? "")}</span>
                      <span className="search-row-meta">
                        {tr(lang, `${tag.count} 篇笔记`, `${tag.count} notes`)}
                        {tag.family_total > tag.count ? tr(lang, ` · 含子标签 ${tag.family_total} 篇`, ` · ${tag.family_total} incl. nested`) : ""}
                      </span>
                    </span>
                  </button>
                ))}
              </section>
            )}
            {hits.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tagQuery ? tr(lang, `带 #${tagQuery} 的笔记`, `Notes tagged #${tagQuery}`) : tr(lang, "带此标签的笔记", "Tagged notes")}</h2>
                  <span>{hits.length}</span>
                </div>
                {hits.slice(0, 20).map((hit) => hitRow(hit, "tags"))}
              </section>
            )}
            {!hasResults && !searching && (
              <div className="search-empty">
                {tr(lang, `没有匹配「#${tagQuery ?? ""}」的标签或笔记`, `No tags or notes match “#${tagQuery ?? ""}”`)}
              </div>
            )}
          </>
        ) : (
          <>
            {searching && <p className="search-loading">{tr(lang, "搜索中…", "Searching…")}</p>}
            {grouped.title.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "标题匹配", "Title matches")}</h2>
                  <span>{grouped.title.length}</span>
                </div>
                {grouped.title.slice(0, 12).map((hit) => hitRow(hit, "title"))}
              </section>
            )}
            {grouped.body.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "正文匹配", "Body matches")}</h2>
                  <span>{grouped.body.length}</span>
                </div>
                {grouped.body.slice(0, 12).map((hit) => hitRow(hit, "body"))}
              </section>
            )}
            {grouped.tags.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "标签匹配", "Tag matches")}</h2>
                  <span>{grouped.tags.length}</span>
                </div>
                {grouped.tags.slice(0, 12).map((hit) => hitRow(hit, "tags"))}
              </section>
            )}
            {grouped.commands.length > 0 && (
              <section className="search-group">
                <div className="search-group-head">
                  <h2>{tr(lang, "命令", "Commands")}</h2>
                  <span>{grouped.commands.length}</span>
                </div>
                {grouped.commands.map(commandRow)}
              </section>
            )}
            {!hasResults && !searching && (
              <div className="search-empty">
                {tr(lang, `没有匹配「${trimmed}」的结果`, `No results for “${trimmed}”`)}
                <br />
                <span>{tr(lang, "换个关键词，或输入 #标签 只搜标签", "Try another keyword, or type #tag to search tags")}</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
