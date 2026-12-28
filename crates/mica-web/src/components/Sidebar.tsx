import { useCallback, useEffect, useRef, useState } from "react";
import {
  Home,
  Inbox,
  Network,
  LayoutTemplate,
  Search,
  Star,
  Settings,
  Paperclip,
  Trash2,
  HeartPulse,
  LogOut,
  RefreshCw,
  AlertTriangle,
  PanelLeftClose,
  SlidersHorizontal,
} from "lucide-react";
import type { AuthMe, IndexStatus, NoteSummary, TagMetadata } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import type { Prefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { Dropdown, IconButton } from "./ui";
import { ProgressiveBlur } from "./ui/progressive-blur";
import { BorderBeam } from "./ui/border-beam";
import { ShimmerButton } from "./ui/shimmer-button";
import { Progress } from "./ui/progress";
import { FileTree } from "./FileTree";
import {
  PillSkeleton,
  SidebarRowsSkeleton,
  SidebarTagsSkeleton,
  useDelayedSkeleton,
} from "@/components/LoadingSkeleton";

export type ViewName =
  | "home"
  | "editor"
  | "files"
  | "search"
  | "inbox"
  | "graph"
  | "templates"
  | "health"
  | "attachments"
  | "trash"
  | "tags"
  | "settings";

export function Sidebar({
  lang,
  prefs,
  auth,
  view,
  dataReady,
  notes,
  folders,
  folderIcons,
  tags,
  selected,
  indexStatus,
  healthCount,
  inboxCount,
  templateCount,
  attachmentCount,
  trashCount,
  activeTag,
  reindexing,
  mobileOpen,
  onCloseMobile,
  onCollapse,
  onNavigate,
  onOpenNote,
  onOpenSearch,
  onOpenTag,
  onReindex,
  onRefresh,
  onOpenHistory,
  onLogout,
  onToast,
}: {
  lang: Lang;
  prefs: Prefs;
  auth: AuthMe;
  view: ViewName;
  dataReady: boolean;
  notes: NoteSummary[];
  folders: string[];
  folderIcons: Record<string, string>;
  tags: TagMetadata[];
  selected: string | null;
  indexStatus: IndexStatus | null;
  healthCount: number;
  inboxCount: number;
  templateCount: number;
  attachmentCount: number;
  trashCount: number;
  activeTag?: string | null;
  reindexing: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onCollapse: () => void;
  onNavigate: (view: ViewName) => void;
  onOpenNote: (path: string) => void;
  onOpenSearch: () => void;
  onOpenTag: (tag: string) => void;
  onReindex: () => void;
  onRefresh: () => void;
  onOpenHistory: (path: string) => void;
  onLogout: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [userMenu, setUserMenu] = useState(false);
  const sbPblurTopRef = useRef<HTMLDivElement>(null);
  const sbPblurBotRef = useRef<HTMLDivElement>(null);
  const sbScrollRef = useRef<HTMLDivElement>(null);
  const updateSbBlur = useCallback(() => {
    const el = sbScrollRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    sbPblurTopRef.current?.classList.toggle("on", el.scrollTop > 6);
    sbPblurBotRef.current?.classList.toggle("on", max > 6 && el.scrollTop < max - 6);
  }, []);
  // Initial state + content/resize changes, not just scroll events.
  useEffect(() => {
    const raf = requestAnimationFrame(updateSbBlur);
    const el = sbScrollRef.current;
    if (!el) return () => cancelAnimationFrame(raf);
    const resize = new ResizeObserver(updateSbBlur);
    resize.observe(el);
    const mutation = new MutationObserver(updateSbBlur);
    mutation.observe(el, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      mutation.disconnect();
    };
  }, [updateSbBlur, notes, tags, folders]);
  const [showAllTags, setShowAllTags] = useState(false);
  const showSkeleton = useDelayedSkeleton(!dataReady);
  const displayName = auth.nickname || auth.username || "Mica";
  // Tag cloud: most-used first, top 6 by default, the rest behind a
  // "More +N" chip; the active search tag is never folded away.
  const sortedTags = [...tags].sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag),
  );
  const visibleTags = showAllTags
    ? sortedTags
    : sortedTags.slice(0, 6).concat(
        sortedTags.filter(
          (tag) => tag.tag === activeTag && !sortedTags.slice(0, 6).includes(tag),
        ),
      );
  const hiddenTagCount = sortedTags.length - visibleTags.length;
  const maxCount = Math.max(1, ...tags.map((tag) => tag.count));
  const favorites = notes.filter((note) => note.favorite).slice(0, 6);

  const navItems: { id: ViewName; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: "home", label: tr(lang, "主页", "Home"), icon: <Home className="size-4" /> },
    { id: "inbox", label: tr(lang, "收件箱", "Inbox"), icon: <Inbox className="size-4" />, count: inboxCount },
    { id: "graph", label: tr(lang, "图谱", "Graph"), icon: <Network className="size-4" /> },
    {
      id: "templates",
      label: tr(lang, "模板管理", "Templates"),
      icon: <LayoutTemplate className="size-4" />,
      count: templateCount,
    },
  ];

  return (
    <>
      {mobileOpen && <div className="sidebar-scrim" onClick={onCloseMobile} />}
      <aside className={cn("sidebar", prefs.compact && "compact", mobileOpen && "mobile-open")}>
        <div className="sb-top">
          <button type="button" className="brand" onClick={() => onNavigate("home")}>
            <img className="logo" src="/favicon.svg" alt="" aria-hidden="true" />
            <span className="brand-name">Mica</span>
          </button>
          <div className="sb-top-actions">
            <IconButton title={tr(lang, "收起侧边栏", "Hide sidebar")} onClick={onCollapse} className="desktop-only">
              <PanelLeftClose className="size-4" />
            </IconButton>
          </div>
        </div>

        <button type="button" className="sb-search" onClick={onOpenSearch}>
          <Search className="size-4" />
          <span>{tr(lang, "搜索笔记或命令…", "Search notes or commands…")}</span>
          <kbd>⌘K</kbd>
        </button>

        <div className="sb-scroll-wrap">
          <ProgressiveBlur ref={sbPblurTopRef} position="top" height="72px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
          <ProgressiveBlur ref={sbPblurBotRef} position="bottom" height="72px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
          <div ref={sbScrollRef} className="sb-scroll" onScroll={updateSbBlur}>
        <nav className="main-nav" aria-label={tr(lang, "主导航", "Main navigation")}>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn("nav-item", view === item.id && "active")}
              onClick={() => {
                onNavigate(item.id);
                onCloseMobile();
              }}
            >
              {item.icon}
              <span className="nav-label">{item.label}</span>
              {!!item.count && <span className="nav-count">{item.count}</span>}
              {!dataReady && item.count !== undefined && showSkeleton && (
                <PillSkeleton className="ml-auto h-[16px] w-[22px]" />
              )}
            </button>
          ))}
        </nav>

        <div className="sb-section-label">
          {tr(lang, "收藏", "Favorites")}
          {favorites.length > 0 && <span className="nav-count">{notes.filter((note) => note.favorite).length}</span>}
        </div>
        <div className="sb-favorites">
          {favorites.map((note) => (
            <button
              key={note.path}
              type="button"
              className={cn("fav-item", selected === note.path && "active")}
              onClick={() => {
                onOpenNote(note.path);
                onCloseMobile();
              }}
            >
              <Star className="size-3.5 fill-current" />
              <span className="truncate">{note.title || note.path}</span>
            </button>
          ))}
          {favorites.length === 0 &&
            (!dataReady ? (
              showSkeleton && <SidebarRowsSkeleton lang={lang} rows={2} />
            ) : (
              <span className="fav-empty">{tr(lang, "还没有收藏", "No favorites yet")}</span>
            ))}
        </div>

        {!dataReady && showSkeleton ? (
          <SidebarRowsSkeleton lang={lang} rows={7} />
        ) : (
        <FileTree
          lang={lang}
          templatePicker={prefs.newNoteTemplatePicker}
          notes={notes}
          folders={folders}
          folderIcons={folderIcons}
          selected={selected}
          onOpen={(path) => {
            onOpenNote(path);
            onCloseMobile();
          }}
          onRefresh={onRefresh}
          onOpenHistory={onOpenHistory}
          onToast={onToast}
        />
        )}

        <div className="sb-tags">
          <div className="sb-section-label">
            {tr(lang, "标签", "Tags")}
            <button
              type="button"
              className="mini-btn ml-auto"
              title={tr(lang, "标签管理", "Manage tags")}
              aria-label={tr(lang, "标签管理", "Manage tags")}
              onClick={() => {
                onNavigate("tags");
                onCloseMobile();
              }}
            >
              <SlidersHorizontal className="size-3.5" />
            </button>
          </div>
          <div className="sb-tag-cloud">
            {visibleTags.map((tag) => {
              const ratio = tag.count / maxCount;
              const tier = ratio >= 0.66 ? "xl" : ratio >= 0.4 ? "lg" : ratio >= 0.22 ? "md" : "sm";
              const meta =
                tr(lang, `${tag.count} 篇`, `${tag.count} notes`) +
                (tag.family_total > tag.count
                  ? tr(lang, `（含子标签共 ${tag.family_total} 篇次）`, ` (${tag.family_total} incl. nested)`)
                  : "");
              return (
                <button
                  key={tag.tag}
                  type="button"
                  className={cn("tag-badge", `tier-${tier}`, tag.tag === activeTag && "active")}
                  aria-pressed={tag.tag === activeTag}
                  title={`${tr(lang, "搜索", "Search")} #${tag.tag} · ${meta}${tag.last_used ? ` · ${formatDateTime(tag.last_used, prefs)}` : ""}`}
                  aria-label={`${tr(lang, "搜索标签", "Search tag")} #${tag.tag}，${meta}`}
                  onClick={() => onOpenTag(tag.tag)}
                >
                  #{tag.tag}
                </button>
              );
            })}
            {sortedTags.length > 6 && (
              <button
                type="button"
                className="tag-badge tier-md tag-cloud-more"
                aria-expanded={showAllTags}
                title={
                  showAllTags
                    ? tr(lang, "收起标签云，只显示常用标签", "Show only frequent tags")
                    : tr(lang, `展开全部 ${sortedTags.length} 个标签`, `Show all ${sortedTags.length} tags`)
                }
                onClick={() => setShowAllTags((v) => !v)}
              >
                {showAllTags ? tr(lang, "收起", "Less") : tr(lang, `更多 +${hiddenTagCount}`, `More +${hiddenTagCount}`)}
              </button>
            )}
            {tags.length === 0 &&
              (!dataReady ? (
                showSkeleton && <SidebarTagsSkeleton lang={lang} />
              ) : (
                <span className="muted-text">{tr(lang, "还没有标签", "No tags yet")}</span>
              ))}
          </div>
        </div>

          </div>
        </div>

        <div className={cn("index-card relative", (reindexing || indexStatus?.rebuilding) && "syncing")}>
          <div className="index-card-head">
            <span className={cn("dot-live", reindexing && "busy", indexStatus?.needs_rebuild && "warn")} />
            <span className="font-semibold">
              {reindexing || indexStatus?.rebuilding
                ? tr(lang, "正在重建索引…", "Rebuilding index…")
                : indexStatus?.needs_rebuild
                  ? tr(lang, "建议重建索引", "Rebuild recommended")
                  : tr(lang, "索引就绪", "Index ready")}
            </span>
            <span className="mono index-count">{indexStatus?.note_count ?? notes.length}</span>
          </div>
          {(reindexing || indexStatus?.rebuilding) && (
            <Progress
              className="progress indeterminate"
              data-loading="true"
              value={null}
              aria-label={tr(lang, "正在重建索引", "Rebuilding index")}
            />
          )}
          {(reindexing || indexStatus?.rebuilding) && (
            <BorderBeam size={90} duration={1.9} borderWidth={1.2} colorFrom="var(--brand1)" colorTo="var(--brand2)" />
          )}
          <div className="index-card-foot">
            <span>
              {indexStatus
                ? `${tr(lang, "上次重建", "Last rebuilt")} ${formatDateTime(indexStatus.last_rebuilt_at, prefs)}`
                : tr(lang, "尚未获取索引状态", "Index status unavailable")}
            </span>
            {reindexing ? (
              <ShimmerButton
                type="button"
                className="sync-btn"
                background="var(--card)"
                shimmerColor="var(--brand1)"
                borderRadius="8px"
                disabled
                aria-busy="true"
              >
                <RefreshCw className="size-3.5 animate-spin" />
                {tr(lang, "重建中…", "Rebuilding…")}
              </ShimmerButton>
            ) : (
              <button type="button" className="sync-btn" onClick={onReindex}>
                <RefreshCw className="size-3.5" />
                {tr(lang, "重建索引", "Rebuild")}
              </button>
            )}
          </div>
        </div>

        <div className="sb-user-wrap">
          <button
            type="button"
            className="sb-user" data-dropdown-trigger
            aria-haspopup="menu"
            aria-expanded={userMenu}
            onClick={() => setUserMenu((v) => !v)}
          >
            <span className="avatar">{(displayName[0] ?? "M").toUpperCase()}</span>
            <span className="sb-user-text">
              <strong>{displayName}</strong>
              <span>{tr(lang, "本地笔记库", "Local vault")}</span>
            </span>
            {healthCount > 0 && <span className="health-badge">{healthCount}</span>}
          </button>
          <Dropdown open={userMenu} onClose={() => setUserMenu(false)} className="user-menu">
            <button type="button" className={cn("menu-item", view === "health" && "active")} aria-current={view === "health" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("health"); onCloseMobile(); }}>
              <HeartPulse className="size-3.5" />
              {tr(lang, "库健康", "Vault health")}
              {healthCount > 0 && <span className="menu-count">{healthCount}</span>}
            </button>
            <button type="button" className={cn("menu-item", view === "attachments" && "active")} aria-current={view === "attachments" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("attachments"); onCloseMobile(); }}>
              <Paperclip className="size-3.5" /> {tr(lang, "附件", "Attachments")}
              {attachmentCount > 0 && <span className="menu-count">{attachmentCount}</span>}
            </button>
            <button type="button" className={cn("menu-item", view === "trash" && "active")} aria-current={view === "trash" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("trash"); onCloseMobile(); }}>
              <Trash2 className="size-3.5" /> {tr(lang, "回收站", "Trash")}
              {trashCount > 0 && <span className="menu-count">{trashCount}</span>}
            </button>
            <button type="button" className={cn("menu-item", view === "settings" && "active")} aria-current={view === "settings" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("settings"); onCloseMobile(); }}>
              <Settings className="size-3.5" /> {tr(lang, "设置", "Settings")}
            </button>
            {auth.auth_enabled && (
              <>
                <div className="menu-sep" />
                <button type="button" className="menu-item danger" onClick={() => { setUserMenu(false); onLogout(); }}>
                  <LogOut className="size-3.5" /> {tr(lang, "登出", "Sign out")}
                </button>
              </>
            )}
          </Dropdown>
        </div>
        {indexStatus?.diagnostics && indexStatus.diagnostics.length > 0 && (
          <div className="sb-diag" title={indexStatus.diagnostics.map((d) => `${d.path}: ${d.message}`).join("\n")}>
            <AlertTriangle className="size-3.5" />
            {tr(lang, `${indexStatus.diagnostics.length} 个文件未纳入索引`, `${indexStatus.diagnostics.length} file(s) skipped`)}
          </div>
        )}
      </aside>
    </>
  );
}
