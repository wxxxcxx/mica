import { useVaultContext, useNavigationContext, useSessionContext, useEditorContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Menu,
  Search,
  Star,
  AlertTriangle,
  CloudOff,
  Loader2,
  Network,
  LayoutTemplate,
  Hash,
  Paperclip,
  Trash2,
  HeartPulse,
  Settings,
  LogOut,
  RefreshCw,
  PanelRight,
} from "lucide-react";
import { tr } from "@/lib/i18n";
import { Dropdown, IconButton, Tip } from "./ui";
import { AnimatedThemeToggler } from "./ui/animated-theme-toggler";
import type { ViewName } from "./Sidebar";
import { cn } from "@/lib/utils";

export type SaveState = "saved" | "dirty" | "saving" | "error";

export function Topbar({
  mobileNavOpen,
  sidebarHidden,
  canBack,
  canForward,
  onForward,
  onOpenMobileSidebar,
  onToggleFavorite,
  rightOpen,
  onToggleRight,
}: {
  mobileNavOpen: boolean;
  sidebarHidden: boolean;
  canBack: boolean;
  canForward: boolean;
  onForward: () => void;
  onOpenMobileSidebar: () => void;
  onToggleFavorite?: () => void;
  rightOpen: boolean;
  onToggleRight?: () => void;
}) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const session = useSessionContext();
  const editor = useEditorContext();
  const { view } = navigation;
  const { saveState } = editor;
  const { offline, indexStatus, reindexing, healthCount, trashCount } = vault;
  const { lang, prefs, resolvedTheme: theme } = usePreferences();
  const selectedSummary =
    editor.note && editor.note.path === navigation.selected ? editor.note : vault.notes.find((note) => note.path === navigation.selected);
  const noteTitle = selectedSummary?.title;
  const notePath = navigation.selected;
  const favorite = selectedSummary?.favorite;
  const indexNeedsRebuild = !!indexStatus?.needs_rebuild;
  const onBack = navigation.goBack;
  const onOpenSearch = () => navigation.openSearch("");
  const onNavigate = navigation.navigate;
  const onReindex = () => void vault.reindex();
  const auth = session.auth ?? undefined;
  const templateCount = vault.templates.length;
  const tagCount = vault.tags.length;
  const attachmentCount = vault.attachments.length;
  const onLogout = () => void session.logout();
  const [avatarOpen, setAvatarOpen] = useState(false);
  const displayName = auth?.nickname || auth?.username || "Mica";
  const initial = (displayName[0] ?? "M").toUpperCase();
  const viewLabels: Record<ViewName, [string, string]> = {
    home: ["主页", "Home"],
    editor: ["笔记", "Note"],
    files: ["文件", "Files"],
    search: ["搜索", "Search"],
    inbox: ["收件箱", "Inbox"],
    graph: ["图谱", "Graph"],
    templates: ["模板管理", "Templates"],
    health: ["库健康", "Vault health"],
    attachments: ["附件管理", "Attachments"],
    trash: ["回收站", "Trash"],
    tags: ["标签管理", "Tags"],
    settings: ["设置", "Settings"],
  };
  const [zh, en] = viewLabels[view];
  return (
    <header className="topbar" data-view={view}>
      <IconButton
        title={tr(lang, "打开侧边栏", "Open sidebar")}
        onClick={onOpenMobileSidebar}
        className={cn("nav-drawer-btn", sidebarHidden ? "sidebar-open-btn" : "mobile-only")}
      >
        <Menu className="size-4" />
      </IconButton>
      <IconButton title={tr(lang, "后退", "Back")} onClick={onBack} disabled={!canBack}>
        <ArrowLeft className="size-4" />
      </IconButton>
      <IconButton title={tr(lang, "前进", "Forward")} onClick={onForward} disabled={!canForward} className="nav-forward">
        <ArrowRight className="size-4" />
      </IconButton>
      <nav className="crumbs" aria-label={tr(lang, "面包屑", "Breadcrumb")}>
        {view === "editor" && notePath ? (
          <>
            <button type="button" className="crumb crumb-root" onClick={() => onNavigate("home")}>
              {tr(lang, "笔记", "Notes")}
            </button>
            <span className="crumb-sep">/</span>
            <span className="crumb current" title={notePath}>
              {noteTitle || notePath}
            </span>
          </>
        ) : (
          <span className="crumb current">{tr(lang, zh, en)}</span>
        )}
      </nav>

      <div className="topbar-spacer" />

      {view === "editor" && (
        <span className={cn("save-state", saveState === "saved" && "saved", saveState === "error" && "error", saveState === "dirty" && "dirty")}>
          {saveState === "saved" && (
            <>
              <Check className="size-3.5" /> {tr(lang, "已保存", "Saved")}
            </>
          )}
          {saveState === "dirty" && <>{tr(lang, "有未保存修改", "Unsaved changes")}</>}
          {saveState === "saving" && (
            <>
              <Loader2 className="size-3.5 animate-spin" /> {tr(lang, "正在保存…", "Saving…")}
            </>
          )}
          {saveState === "error" && (
            <>
              <AlertTriangle className="size-3.5" /> {tr(lang, "保存失败", "Save failed")}
            </>
          )}
        </span>
      )}

      {/* One desktop search entry: the sidebar box. The topbar icon
          only appears when that box is unreachable (sidebar collapsed
          on desktop, or the tablet drawer is closed). */}
      <IconButton
        title={tr(lang, "搜索", "Search")}
        onClick={onOpenSearch}
        className={sidebarHidden ? "topbar-search" : "topbar-search tablet-only"}
      >
        <Search className="size-4" />
      </IconButton>
      {onToggleFavorite && (
        <IconButton
          title={
            favorite
              ? tr(lang, "取消收藏", "Remove from favorites")
              : tr(lang, "加入收藏", "Add to favorites")
          }
          onClick={onToggleFavorite}
          active={favorite}
          className="fav-btn"
        >
          <Star className="size-4" />
        </IconButton>
      )}
      <Tip label={tr(lang, theme === "dark" ? "切换到浅色" : "切换到深色", theme === "dark" ? "Switch to light" : "Switch to dark")}>
        <AnimatedThemeToggler
          duration={520}
          aria-label={tr(lang, theme === "dark" ? "切换到浅色" : "切换到深色", theme === "dark" ? "Switch to light" : "Switch to dark")}
          className="icon-btn theme-btn [&_svg]:size-4"
        />
      </Tip>
      {onToggleRight && (
        <IconButton
          title={tr(lang, "右侧面板", "Right panel")}
          onClick={onToggleRight}
          active={rightOpen}
          ariaPressed={!!rightOpen}
          ariaExpanded={!!rightOpen}
        >
          <PanelRight className="size-4" />
        </IconButton>
      )}
      <div className="avatar-menu-wrap">
        <button
          type="button"
          className="avatar-btn" data-dropdown-trigger
          aria-haspopup="menu"
          aria-expanded={avatarOpen}
          aria-label={tr(
            lang,
            `${displayName}，更多：图谱、模板、附件、回收站、库健康、设置、登出`,
            `${displayName}, more: graph, templates, attachments, trash, health, settings, sign out`,
          )}
          onClick={() => setAvatarOpen((value) => !value)}
        >
          <span aria-hidden="true">{initial}</span>
          {healthCount > 0 && (
            <span className="avatar-badge" title={tr(lang, "库健康待处理", "Vault health issues")}>
              {healthCount > 99 ? "99+" : healthCount}
            </span>
          )}
        </button>
        <Dropdown open={avatarOpen} onClose={() => setAvatarOpen(false)} className="avatar-menu-pop">
          <div className="avatar-menu-head">
            <span className="avatar" aria-hidden="true">{initial}</span>
            <span className="u-meta">
              <span className="u-name">{displayName}</span>
              <span className="u-sub">
                {auth?.username ? `@${auth.username} · ` : ""}{auth?.auth_enabled ? tr(lang, "已登录", "Signed in") : tr(lang, "本地笔记库", "Local vault")}
              </span>
            </span>
          </div>
          <div className="menu-sep" />
          <button type="button" className={cn("menu-item", view === "graph" && "active")} aria-current={view === "graph" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("graph"); }}>
            <Network className="size-4" /> {tr(lang, "图谱", "Graph")}
          </button>
          <button type="button" className={cn("menu-item", view === "templates" && "active")} aria-current={view === "templates" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("templates"); }}>
            <LayoutTemplate className="size-4" /> {tr(lang, "模板管理", "Templates")}
            {templateCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{templateCount}</span>}
          </button>
          <button type="button" className={cn("menu-item", view === "tags" && "active")} aria-current={view === "tags" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("tags"); }}>
            <Hash className="size-4" /> {tr(lang, "标签管理", "Tags")}
            {tagCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{tagCount}</span>}
          </button>
          <div className="menu-sep" />
          <button type="button" className={cn("menu-item", view === "attachments" && "active")} aria-current={view === "attachments" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("attachments"); }}>
            <Paperclip className="size-4" /> {tr(lang, "附件", "Attachments")}
            {attachmentCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{attachmentCount}</span>}
          </button>
          <button type="button" className={cn("menu-item", view === "trash" && "active")} aria-current={view === "trash" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("trash"); }}>
            <Trash2 className="size-4" /> {tr(lang, "回收站", "Trash")}
            {trashCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{trashCount}</span>}
          </button>
          <button type="button" className={cn("menu-item", view === "health" && "active")} aria-current={view === "health" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("health"); }}>
            <HeartPulse className="size-4" /> {tr(lang, "库健康", "Vault health")}
            {healthCount > 0 && <span className="ml-auto text-xs text-muted-foreground">{healthCount}</span>}
          </button>
          <div className="menu-sep" />
          <button type="button" className={cn("menu-item", view === "settings" && "active")} aria-current={view === "settings" ? "page" : undefined} onClick={() => { setAvatarOpen(false); onNavigate("settings"); }}>
            <Settings className="size-4" /> {tr(lang, "设置", "Settings")}
          </button>
          {auth?.auth_enabled && (
            <button type="button" className="menu-item danger" onClick={() => { setAvatarOpen(false); onLogout(); }}>
              <LogOut className="size-4" /> {tr(lang, "登出", "Sign out")}
            </button>
          )}
          <div className="menu-sep" />
          <div className="avatar-menu-foot">
            <span className={cn("dot-live", reindexing && "busy", indexStatus?.needs_rebuild && "warn")} />
            <span>
              {reindexing || indexStatus?.rebuilding
                ? tr(lang, "正在重建索引…", "Rebuilding index…")
                : indexStatus?.needs_rebuild
                  ? tr(lang, "建议重建索引", "Rebuild recommended")
                  : tr(lang, "索引就绪", "Index ready")}
            </span>
            <button type="button" className="sync-btn" onClick={() => { setAvatarOpen(false); onReindex(); }} disabled={reindexing}>
              <RefreshCw className={cn("size-3.5", reindexing && "animate-spin")} />
              {reindexing ? tr(lang, "重建中…", "Rebuilding…") : tr(lang, "重建索引", "Rebuild")}
            </button>
          </div>
        </Dropdown>
      </div>
      {mobileNavOpen && <span className="sr-only">menu open</span>}
      {prefs.language === "zh" && <span className="sr-only">中文</span>}

      {indexNeedsRebuild && (
        <div className="topbar-banner">
          <AlertTriangle className="size-3.5" />
          <span>{tr(lang, "文件变化较多，建议重建索引", "Many changes detected — rebuild recommended")}</span>
          <button type="button" className="btn btn-outline btn-xs" onClick={onReindex}>
            {tr(lang, "重建", "Rebuild")}
          </button>
        </div>
      )}
      {offline && (
        <div className="topbar-banner error">
          <CloudOff className="size-3.5" />
          <span>{tr(lang, "无法连接到笔记库服务", "Cannot reach the vault service")}</span>
        </div>
      )}
    </header>
  );
}
