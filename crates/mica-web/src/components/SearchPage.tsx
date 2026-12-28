import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, FileText, Hash, Paperclip, Search, X } from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { NoteSummary, SearchHit, TagMetadata } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDebounced } from "./ui";
import { loadRecentSearches, recordRecentSearch, saveRecentSearches } from "@/lib/recentSearches";
import type { ViewName } from "./Sidebar";
import { buildCommands, matchCommands, type AppCommand } from "./commands";
import { SearchRowsSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";

export type SearchScope = "all" | "title" | "body" | "tags" | "tagmode";
type Scope = SearchScope;

type CommandItem = AppCommand;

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
    // Stagger the CSS wipe-in (hl-wipe) across matches in one row.
    parts.push(
      <mark key={key} style={{ animationDelay: `${80 + Math.min(key, 8) * 40}ms` }}>
        {text.slice(index, index + q.length)}
      </mark>,
    );
    key++;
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
  dataReady,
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
  dataReady: boolean;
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
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());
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
      const next = recordRecentSearch(current, q);
      saveRecentSearches(next);
      return next;
    });
  }

  function deleteRecent(index: number) {
    setRecent((current) => {
      const next = current.filter((_, i) => i !== index);
      saveRecentSearches(next);
      return next;
    });
  }

  function clearRecent() {
    setRecent([]);
    saveRecentSearches([]);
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
    () =>
      buildCommands(lang, prefs.themeMode, query, {
        onNavigate,
        onNewNote,
        onReindex,
        onToggleTheme,
        onToggleSource,
      }),
    [lang, prefs.themeMode, query, onNavigate, onNewNote, onReindex, onToggleTheme, onToggleSource],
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
    const commandHits = effectiveScope === "all" ? matchCommands(commands, q) : [];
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

  // Skeleton only when there is nothing to show yet: a re-search keeps
  // the previous hits, and the first vault load replaces the
  // recent/tags sections instead of flashing them empty.
  const showSkeleton = useDelayedSkeleton(
    (!dataReady && !trimmed) || (searching && hits.length === 0 && grouped.commands.length === 0),
  );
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
        {!dataReady && !trimmed ? (
          showSkeleton && <SearchRowsSkeleton lang={lang} />
        ) : !trimmed ? (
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
                  <h2 className={tagQuery ? "keep-case" : undefined}>{tagQuery ? tr(lang, `带 #${tagQuery} 的笔记`, `Notes tagged #${tagQuery}`) : tr(lang, "带此标签的笔记", "Tagged notes")}</h2>
                  <span>{hits.length}</span>
                </div>
                {hits.slice(0, 20).map((hit) => hitRow(hit, "tags"))}
              </section>
            )}
            {searching && hits.length === 0 && showSkeleton && <SearchRowsSkeleton lang={lang} />}
            {!hasResults && !searching && (
              <div className="search-empty">
                {tr(lang, `没有匹配「#${tagQuery ?? ""}」的标签或笔记`, `No tags or notes match “#${tagQuery ?? ""}”`)}
              </div>
            )}
          </>
        ) : (
          <>
            {searching && hits.length === 0 && showSkeleton && <SearchRowsSkeleton lang={lang} />}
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
