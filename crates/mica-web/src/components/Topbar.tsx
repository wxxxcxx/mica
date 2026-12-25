import {
  ArrowLeft,
  ArrowRight,
  Check,
  Menu,
  Moon,
  PanelRight,
  Search,
  Star,
  Sun,
  AlertTriangle,
  CloudOff,
  Loader2,
} from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { IconButton } from "./ui";
import type { ViewName } from "./Sidebar";
import { cn } from "@/lib/utils";

export type SaveState = "saved" | "dirty" | "saving" | "error";

export function Topbar({
  lang,
  prefs,
  theme,
  view,
  noteTitle,
  notePath,
  favorite,
  saveState,
  rightOpen,
  mobileNavOpen,
  sidebarHidden,
  indexNeedsRebuild,
  offline,
  canBack,
  canForward,
  onBack,
  onForward,
  onOpenSearch,
  onToggleTheme,
  onToggleRight,
  onOpenMobileSidebar,
  onNavigate,
  onReindex,
  onToggleFavorite,
}: {
  lang: Lang;
  prefs: Prefs;
  theme: "light" | "dark";
  view: ViewName;
  noteTitle?: string;
  notePath?: string | null;
  favorite?: boolean;
  saveState: SaveState;
  rightOpen: boolean;
  mobileNavOpen: boolean;
  sidebarHidden: boolean;
  indexNeedsRebuild: boolean;
  offline: boolean;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onOpenSearch: () => void;
  onToggleTheme: () => void;
  onToggleRight: () => void;
  onOpenMobileSidebar: () => void;
  onNavigate: (view: ViewName) => void;
  onReindex: () => void;
  onToggleFavorite?: () => void;
}) {
  const viewLabels: Record<ViewName, [string, string]> = {
    home: ["主页", "Home"],
    editor: ["笔记", "Note"],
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
    <header className="topbar">
      <IconButton
        title={tr(lang, "打开侧边栏", "Open sidebar")}
        onClick={onOpenMobileSidebar}
        className={cn(sidebarHidden ? "sidebar-open-btn" : "mobile-only")}
      >
        <Menu className="size-4" />
      </IconButton>
      <IconButton title={tr(lang, "后退", "Back")} onClick={onBack} disabled={!canBack}>
        <ArrowLeft className="size-4" />
      </IconButton>
      <IconButton title={tr(lang, "前进", "Forward")} onClick={onForward} disabled={!canForward}>
        <ArrowRight className="size-4" />
      </IconButton>
      <nav className="crumbs" aria-label={tr(lang, "面包屑", "Breadcrumb")}>
        {view === "editor" && notePath ? (
          <>
            <button type="button" className="crumb" onClick={() => onNavigate("home")}>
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
        <span className={cn("save-state", saveState === "error" && "error")}>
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

      <IconButton title={tr(lang, "搜索", "Search")} onClick={onOpenSearch} className="desktop-only">
        <Search className="size-4" />
      </IconButton>
      <IconButton
        title={
          favorite
            ? tr(lang, "取消收藏", "Remove from favorites")
            : tr(lang, "加入收藏", "Add to favorites")
        }
        onClick={onToggleFavorite}
        active={favorite}
        disabled={!onToggleFavorite}
      >
        <Star className="size-4" />
      </IconButton>
      <IconButton
        title={tr(lang, theme === "dark" ? "切换到浅色" : "切换到深色", theme === "dark" ? "Switch to light" : "Switch to dark")}
        onClick={onToggleTheme}
      >
        {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </IconButton>
      <IconButton title={tr(lang, "右侧面板", "Right panel")} onClick={onToggleRight} active={rightOpen}>
        <PanelRight className="size-4" />
      </IconButton>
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
