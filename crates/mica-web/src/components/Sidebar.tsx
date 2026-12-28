import { useVaultContext, useNavigationContext, useSessionContext, useSearchContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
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
import { tr } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { favItemClass } from "@/lib/homeEditorClasses";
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
import { Button } from "@/components/ui/button";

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

export function Sidebar({ mobileOpen, onCloseMobile, onCollapse }: { mobileOpen: boolean; onCloseMobile: () => void; onCollapse: () => void }) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const session = useSessionContext();
  const search = useSearchContext();
  const { lang, prefs } = usePreferences();
  const { view, selected } = navigation;
  const { collectionReady, notes, folders, tags, indexStatus, healthCount, inboxCount, trashCount, reindexing } = vault;
  const { activeTag } = search;
  const auth = session.auth ?? { auth_enabled: false, authenticated: true };
  const templateCount = vault.templates.length;
  const attachmentCount = vault.attachments.length;
  const onNavigate = navigation.navigate;
  const onOpenNote = navigation.openNote;
  const onOpenSearch = () => navigation.openSearch("");
  const onOpenTag = navigation.openTagSearch;
  const onReindex = () => void vault.reindex();
  const onLogout = () => void session.logout();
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
  const showSkeleton = useDelayedSkeleton(!(collectionReady.notes && collectionReady.folders && collectionReady.tags));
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

  const navItems: { id: ViewName; label: string; icon: React.ReactNode; count?: number; countReady?: boolean }[] = [
    { id: "home", label: tr(lang, "主页", "Home"), icon: <Home className="size-4" /> },
    { id: "inbox", label: tr(lang, "收件箱", "Inbox"), icon: <Inbox className="size-4" />, count: inboxCount, countReady: collectionReady.inbox },
    { id: "graph", label: tr(lang, "图谱", "Graph"), icon: <Network className="size-4" /> },
    {
      id: "templates",
      label: tr(lang, "模板管理", "Templates"),
      icon: <LayoutTemplate className="size-4" />,
      count: templateCount,
      countReady: collectionReady.templates,
    },
  ];

  return (
    <>
      {mobileOpen && <div className="sidebar-scrim" onClick={onCloseMobile} />}
      <aside className={cn("sidebar relative z-20 flex min-h-0 w-[286px] shrink-0 flex-col border-r border-[color:var(--border)] bg-[var(--sidebar)] pt-[calc(10px+env(safe-area-inset-top,0px))] pr-2 pb-[calc(8px+env(safe-area-inset-bottom,0px))] pl-[max(8px,env(safe-area-inset-left,0px))]", prefs.compact && "compact w-[258px]!", mobileOpen && "mobile-open")}>
        <div className="sb-top flex items-center justify-between px-1.5 pt-0.5 pb-2">
          <button type="button" className="brand group flex items-center gap-2" onClick={() => onNavigate("home")}>
            <img className="logo block size-7 shrink-0 rounded-lg transition-transform duration-[240ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-rotate-6 group-hover:scale-[1.07] motion-reduce:transition-none motion-reduce:group-hover:transform-none" src="/favicon.svg" alt="" aria-hidden="true" />
            <span className="brand-name text-base font-bold tracking-[-0.01em]">Mica</span>
          </button>
          <div className="sb-top-actions">
            <IconButton title={tr(lang, "收起侧边栏", "Hide sidebar")} onClick={onCollapse} className="desktop-only">
              <PanelLeftClose className="size-4" />
            </IconButton>
          </div>
        </div>

        <button type="button" className="sb-search mx-0.5 mb-2 flex h-8 items-center gap-[7px] rounded-[7px] border border-[color:var(--border)] bg-card px-[9px] text-[13px] text-muted-foreground [&>span]:min-w-0 [&>span]:flex-1 [&>span]:truncate [&>span]:text-left" onClick={onOpenSearch}>
          <Search className="size-4" />
          <span>{tr(lang, "搜索笔记或命令…", "Search notes or commands…")}</span>
          <kbd>⌘K</kbd>
        </button>

        <div className="sb-scroll-wrap">
          <ProgressiveBlur ref={sbPblurTopRef} position="top" height="72px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
          <ProgressiveBlur ref={sbPblurBotRef} position="bottom" height="72px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
          <div ref={sbScrollRef} className="sb-scroll" onScroll={updateSbBlur}>
        <nav className="main-nav mb-1.5 flex flex-col gap-px" aria-label={tr(lang, "主导航", "Main navigation")}>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn("nav-item relative flex min-h-[30px] items-center gap-2 rounded-md px-2 text-left text-[13.5px] text-foreground hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-active)] [&.active]:font-semibold", view === item.id && "active")}
              onClick={() => {
                onNavigate(item.id);
                onCloseMobile();
              }}
            >
              {item.icon}
              <span className="nav-label flex-1">{item.label}</span>
              {!!item.count && <span className="nav-count rounded-full bg-secondary px-1.5 py-px text-[11px] text-muted-foreground">{item.count}</span>}
              {item.countReady === false && item.count !== undefined && showSkeleton && (
                <PillSkeleton className="ml-auto h-[16px] w-[22px]" />
              )}
            </button>
          ))}
        </nav>

        <div className="sb-section-label flex items-center gap-1.5 px-2 pt-1.5 pb-[3px] text-[11px] font-[650] tracking-[0.04em] text-muted-foreground uppercase">
          {tr(lang, "收藏", "Favorites")}
          {favorites.length > 0 && <span className="nav-count rounded-full bg-secondary px-1.5 py-px text-[11px] text-muted-foreground">{notes.filter((note) => note.favorite).length}</span>}
        </div>
        <div className="sb-favorites">
          {favorites.map((note) => (
            <button
              key={note.path}
              type="button"
              className={cn(favItemClass, selected === note.path && "active")}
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
            (!collectionReady.notes ? (
              showSkeleton && <SidebarRowsSkeleton rows={2} />
            ) : (
              <span className="fav-empty">{tr(lang, "还没有收藏", "No favorites yet")}</span>
            ))}
        </div>

        {!(collectionReady.notes && collectionReady.folders) && showSkeleton ? (
          <SidebarRowsSkeleton rows={7} />
        ) : (
        <FileTree
          onOpen={(path) => {
            onOpenNote(path);
            onCloseMobile();
          }}
        />
        )}

        <div className="sb-tags border-t border-[color:var(--border)] pt-1">
          <div className="sb-section-label flex items-center gap-1.5 px-2 pt-1.5 pb-[3px] text-[11px] font-[650] tracking-[0.04em] text-muted-foreground uppercase">
            {tr(lang, "标签", "Tags")}
            <Button variant="ghost" size="icon"
              type="button"
              className="mini-btn ml-auto size-[22px] shrink-0 rounded text-muted-foreground hover:bg-[var(--sidebar-active)] hover:text-foreground [&_svg:not([class*='size-'])]:size-auto"
              title={tr(lang, "标签管理", "Manage tags")}
              aria-label={tr(lang, "标签管理", "Manage tags")}
              onClick={() => {
                onNavigate("tags");
                onCloseMobile();
              }}
            >
              <SlidersHorizontal className="size-3.5" />
            </Button>
          </div>
          <div className="sb-tag-cloud flex flex-wrap gap-1 px-1.5 pt-0.5 pb-1.5">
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
                  className={cn("tag-badge inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground", `tier-${tier}`, tag.tag === activeTag && "active")}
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
                className="tag-badge tier-md tag-cloud-more inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground border-dashed border-[color:var(--border-strong)] text-muted-foreground"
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
              (!collectionReady.tags ? (
                showSkeleton && <SidebarTagsSkeleton />
              ) : (
                <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "还没有标签", "No tags yet")}</span>
              ))}
          </div>
        </div>

          </div>
        </div>

        <div className={cn("index-card relative mx-0.5 my-1.5 flex w-full flex-col gap-1.5 rounded-[9px] border border-[color:var(--border)] bg-card px-2.5 py-[9px] text-left text-xs shadow-[var(--shadow-sm)]", (reindexing || indexStatus?.rebuilding) && "syncing")}>
          <div className="index-card-head flex items-center gap-1.5">
            <span className={cn("dot-live size-[7px] shrink-0 rounded-full bg-[#0f7b6c] [&.busy]:animate-[dot-pulse_1.2s_infinite] [&.busy]:bg-[var(--brand1)] [&.warn]:bg-[var(--brand3)]", reindexing && "busy", indexStatus?.needs_rebuild && "warn")} />
            <span className="font-semibold">
              {reindexing || indexStatus?.rebuilding
                ? tr(lang, "正在重建索引…", "Rebuilding index…")
                : indexStatus?.needs_rebuild
                  ? tr(lang, "建议重建索引", "Rebuild recommended")
                  : tr(lang, "索引就绪", "Index ready")}
            </span>
            <span className="mono index-count ml-auto text-[11px] text-muted-foreground">{indexStatus?.note_count ?? notes.length}</span>
          </div>
          {(reindexing || indexStatus?.rebuilding) && (
            <Progress
              className="progress indeterminate h-1 rounded-[99px] bg-secondary [&>[data-slot=progress-indicator]]:bg-[linear-gradient(90deg,var(--brand1),var(--brand2))] [&.indeterminate>[data-slot=progress-indicator]]:w-[40%] [&.indeterminate>[data-slot=progress-indicator]]:animate-[progress-indeterminate_1.15s_var(--ease-out)_infinite]"
              data-loading="true"
              value={null}
              aria-label={tr(lang, "正在重建索引", "Rebuilding index")}
            />
          )}
          {(reindexing || indexStatus?.rebuilding) && (
            <BorderBeam size={90} duration={1.9} borderWidth={1.2} colorFrom="var(--brand1)" colorTo="var(--brand2)" />
          )}
          <div className="index-card-foot flex items-center justify-between gap-1.5 text-[10.5px] text-muted-foreground">
            <span>
              {indexStatus
                ? `${tr(lang, "上次重建", "Last rebuilt")} ${formatDateTime(indexStatus.last_rebuilt_at, prefs)}`
                : tr(lang, "尚未获取索引状态", "Index status unavailable")}
            </span>
            {reindexing ? (
              <ShimmerButton
                type="button"
                className="sync-btn inline-flex items-center gap-1 rounded-[5px] border border-[color:var(--border-strong)] bg-card px-1.5 py-0.5 text-[11px] text-foreground hover:bg-accent"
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
              <Button variant="ghost" type="button" className="sync-btn h-auto inline-flex items-center gap-1 rounded-[5px] border border-[color:var(--border-strong)] bg-card px-1.5 py-0.5 text-[11px] text-foreground hover:bg-accent" onClick={onReindex}>
                <RefreshCw className="size-3.5" />
                {tr(lang, "重建索引", "Rebuild")}
              </Button>
            )}
          </div>
        </div>

        <div className="sb-user-wrap relative mt-0.5 border-t border-[color:var(--border)] pt-1.5">
          <button
            type="button"
            className="sb-user flex w-full items-center gap-2 rounded-[7px] px-1.5 py-[5px] text-left hover:bg-[var(--sidebar-hover)]" data-dropdown-trigger
            aria-haspopup="menu"
            aria-expanded={userMenu}
            onClick={() => setUserMenu((v) => !v)}
          >
            <span className="avatar inline-flex size-[26px] shrink-0 items-center justify-center rounded-full bg-[linear-gradient(135deg,var(--brand1),var(--brand2))] text-xs font-bold text-white">{(displayName[0] ?? "M").toUpperCase()}</span>
            <span className="sb-user-text flex min-w-0 flex-1 flex-col [&>strong]:truncate [&>strong]:text-[12.5px] [&>span]:text-[10.5px] [&>span]:text-muted-foreground">
              <strong>{displayName}</strong>
              <span>{tr(lang, "本地笔记库", "Local vault")}</span>
            </span>
            {healthCount > 0 && <span className="health-badge rounded-full bg-secondary px-1.5 py-px text-[11px] text-muted-foreground">{healthCount}</span>}
          </button>
          <Dropdown open={userMenu} onClose={() => setUserMenu(false)} className="user-menu">
            <button type="button" className={cn("menu-item", view === "health" && "active")} aria-current={view === "health" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("health"); onCloseMobile(); }}>
              <HeartPulse className="size-3.5" />
              {tr(lang, "库健康", "Vault health")}
              {healthCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{healthCount}</span>}
            </button>
            <button type="button" className={cn("menu-item", view === "attachments" && "active")} aria-current={view === "attachments" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("attachments"); onCloseMobile(); }}>
              <Paperclip className="size-3.5" /> {tr(lang, "附件", "Attachments")}
              {attachmentCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{attachmentCount}</span>}
            </button>
            <button type="button" className={cn("menu-item", view === "trash" && "active")} aria-current={view === "trash" ? "page" : undefined} onClick={() => { setUserMenu(false); onNavigate("trash"); onCloseMobile(); }}>
              <Trash2 className="size-3.5" /> {tr(lang, "回收站", "Trash")}
              {trashCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{trashCount}</span>}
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
          <div className="sb-diag flex items-center gap-[5px] px-2 pt-1 text-[10.5px] text-[#b45309]" title={indexStatus.diagnostics.map((d) => `${d.path}: ${d.message}`).join("\n")}>
            <AlertTriangle className="size-3.5" />
            {tr(lang, `${indexStatus.diagnostics.length} 个文件未纳入索引`, `${indexStatus.diagnostics.length} file(s) skipped`)}
          </div>
        )}
      </aside>
    </>
  );
}
