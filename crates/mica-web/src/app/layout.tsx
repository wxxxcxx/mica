// Application shell: owns shell UI state, composes the route /
// theme / scroll / navigation / vault / shortcut hooks (./hooks/*),
// and provides the app context the page views consume. Behaviour
// lives in the hooks; this file is composition and layout markup.
import { useCallback, useRef, useState } from "react";
import { Outlet } from "@tanstack/react-router";
import { toast as sonnerToast } from "sonner";
import { apiClient } from "@/lib/api";
import { tr, type Lang } from "@/lib/i18n";
import { loadPrefs, savePrefs, type Prefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { Login } from "@/pages/Login";
import { Sidebar } from "@/components/Sidebar";
import { Topbar, type SaveState } from "@/components/Topbar";
import { RightPanel } from "@/components/RightPanel";
import { CommandPalette } from "@/components/CommandPalette";
import { ScrollProgress } from "@/components/ui/scroll-progress";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProgressiveBlur } from "@/components/ui/progressive-blur";
import { Skeleton } from "@/components/ui/skeleton";
import { HistoryModal } from "@/components/HistoryModal";
import { NewNoteModal } from "@/components/NewNoteModal";
import type { SearchScope } from "@/pages/SearchPage";
import { AppContext, type AppContextValue } from "@/app/context";
import { MainTransition } from "@/app/MainTransition";
import { MobileTabBar } from "@/app/MobileTabBar";
import { PRIMARY_VIEWS, useRouteState } from "@/app/hooks/useRouteState";
import { useTheme } from "@/app/hooks/useTheme";
import { useScrollChrome } from "@/app/hooks/useScrollChrome";
import { useNavigation } from "@/app/hooks/useNavigation";
import { useVaultData } from "@/app/hooks/useVaultData";
import { useGlobalShortcuts } from "@/app/hooks/useGlobalShortcuts";

export function AppLayout() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [searchScope, setSearchScope] = useState<SearchScope>("all");
  const [searchAutoFocus, setSearchAutoFocus] = useState(false);
  const searchScrollRef = useRef(0);
  const [rightOpen, setRightOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 1279);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [focusMode, setFocusMode] = useState(false);
  const preFocusPanelsRef = useRef<{ sidebar: boolean; right: boolean } | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newNoteFolder, setNewNoteFolder] = useState("");

  const {
    router,
    navigateToRoute,
    view,
    editorSelected,
    filesDirParam,
    searchQueryParam,
    selected,
    filesDir,
    searchQuery,
    initialPathname,
    setLastSelected,
    setLastFilesDir,
    canForward,
    canGoBackInHistory,
    editorSelectedRef,
  } = useRouteState({
    onHistoryChange: (actionType) => {
      if (actionType === "BACK" || actionType === "FORWARD" || actionType === "GO") {
        setSearchAutoFocus(false);
      }
      setMobileSidebar(false);
    },
  });

  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs());
  const lang: Lang = prefs.language;

  const setPrefs = useCallback((next: Prefs) => {
    setPrefsState(next);
    savePrefs(next);
  }, []);
  const toast = useCallback((text: string, tone: "info" | "error" | "success" = "info") => {
    const options = { duration: 3600 };
    if (tone === "error") sonnerToast.error(text, options);
    else if (tone === "success") sonnerToast.success(text, options);
    else sonnerToast(text, options);
  }, []);

  const { resolvedTheme, toggleTheme } = useTheme({ prefs, setPrefs });
  const {
    mainRef,
    pblurTopRef,
    pblurBotRef,
    scrollProgress,
    showScrollProgress,
    updateScrollChrome,
  } = useScrollChrome({ view });
  const {
    navigate,
    openNote,
    drillDir,
    goBack,
    goForward,
    openSearch,
    openTagSearch,
    registerEditorFlush,
    flushEditor,
    registerToggleSource,
    toggleSource,
  } = useNavigation({
    view,
    editorSelected,
    filesDirParam,
    filesDir,
    searchQuery,
    searchQueryParam,
    selected,
    canGoBackInHistory,
    canForward,
    router,
    navigateToRoute,
    setMobileSidebar,
    setSearchAutoFocus,
    setSearchScope,
    searchScrollRef,
    paletteOpen,
    paletteQuery,
    setPaletteOpen,
    setPaletteQuery,
  });
  const {
    auth,
    setAuth,
    authLoading,
    setAuthLoading,
    collectionReady,
    collectionError,
    noteLoading,
    note,
    setNote,
    notes,
    folders,
    folderIcons,
    tags,
    attachments,
    templates,
    indexStatus,
    audit,
    inboxCount,
    trashCount,
    reindexing,
    offline,
    refreshData,
    invalidateData,
    reloadSelectedNote,
    healthCount,
    reindex,
    handleWiki,
    logout,
  } = useVaultData({
    editorSelected,
    selected,
    editorSelectedRef,
    initialPathname,
    startup: prefs.startup,
    navigateToRoute,
    setLastSelected,
    setLastFilesDir,
    lang,
    toast,
    openNote,
    flushEditor,
  });

  const isPrimaryView = PRIMARY_VIEWS.includes(view);
  // BlurFade replay key for the main area. The editor key is
  // constant across notes: switching notes shows the locally cached
  // summary (title/tags/icon/cover/excerpt) immediately at full
  // opacity as the placeholder, and only the body fades in when the
  // detail lands — a per-note key re-faded the whole page from
  // transparent on every switch, hiding data already on hand; the
  // editor also opts out of the enter fade entirely (animate=false
  // below). Search query is deliberately excluded so typing there keeps
  // focus/state.
  const mainTransitionKey =
    view === "editor"
      ? "editor"
      : view === "files"
        ? `files:${filesDirParam ?? ""}`
        : view;
  const canGoBack = canGoBackInHistory || !isPrimaryView || (view === "files" && !!filesDirParam);
  const loadedEditorNote = note && note.path === editorSelected ? note : null;

  const toggleFocusMode = useCallback(() => {
    setFocusMode((current) => {
      if (current) {
        const previous = preFocusPanelsRef.current;
        if (previous) {
          setSidebarOpen(previous.sidebar);
          setRightOpen(previous.right);
        }
        preFocusPanelsRef.current = null;
        return false;
      }
      preFocusPanelsRef.current = { sidebar: sidebarOpen, right: rightOpen };
      setSidebarOpen(false);
      setRightOpen(false);
      return true;
    });
  }, [rightOpen, sidebarOpen]);

  function openNewNote() {
    const selectedDir = selected?.includes("/")
      ? selected.slice(0, selected.lastIndexOf("/"))
      : "";
    const targetFolder =
      prefs.newNoteLocation === "current"
        ? view === "files"
          ? (filesDir ?? "")
          : selectedDir
        : "";
    if (!prefs.newNoteTemplatePicker) {
      // Preference off: create a blank note directly, no picker —
      // same behaviour as the files page and the sidebar tree.
      void apiClient
        .createNote({
          title: tr(lang, "无标题", "Untitled"),
          folder: targetFolder || undefined,
        })
        .then((created) => {
          void invalidateData();
          openNote(created.path);
        })
        .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
      return;
    }
    setNewNoteFolder(targetFolder);
    setNewNoteOpen(true);
  }

  useGlobalShortcuts({
    prefs,
    lang,
    view,
    note,
    searchQuery,
    paletteOpen,
    setPaletteOpen,
    setSearchAutoFocus,
    setRightOpen,
    setSidebarOpen,
    focusMode,
    resolvedTheme,
    openSearch,
    navigate,
    toggleTheme,
    toggleFocusMode,
    openNewNote,
    goBack,
    goForward,
    reindex,
    toast,
  });

  const activeTag = (paletteOpen ? paletteQuery : searchQuery).trim().startsWith("#")
    ? (paletteOpen ? paletteQuery : searchQuery).trim().slice(1).trim() || null
    : null;
  const appContextValue: AppContextValue = {
    lang,
    view,
    saveState,
    offline,
    activeTag,
    prefs,
    setPrefs,
    auth,
    collectionReady,
    collectionError,
    noteLoading,
    notes,
    folders,
    folderIcons,
    tags,
    attachments,
    templates,
    indexStatus,
    audit,
    inboxCount,
    trashCount,
    healthCount,
    reindexing,
    note,
    setNote,
    selected,
    filesDir,
    searchQuery,
    searchScope,
    setSearchScope,
    searchAutoFocus,
    setSearchAutoFocus,
    searchScrollRef,
    navigate,
    openNote,
    openSearch,
    openTagSearch,
    drillDir,
    goBack,
    openNewNote,
    refreshData,
    invalidateData,
    reindex,
    toast,
    toggleTheme,
    resolvedTheme,
    logout,
    registerEditorFlush,
    flushEditor,
    registerToggleSource,
    toggleSource,
    setHistoryPath,
    setSaveState,
    handleWiki,
    reloadSelectedNote,
  };

  if (authLoading) {
    return (
      <div className="boot-screen">
        <img className="logo" src="/favicon.svg" alt="Mica" />
        <p>{tr(lang, "正在打开笔记库…", "Opening your vault…")}</p>
      </div>
    );
  }

  if (auth?.auth_enabled && !auth.authenticated) {
    return (
      <Login
        lang={lang}
        onSuccess={(me) => {
          setAuth(me);
          setAuthLoading(false);
        }}
      />
    );
  }

  return (
    <AppContext.Provider value={appContextValue}>
    <TooltipProvider delayDuration={420}>
    <div data-view={view} className={cn("app", prefs.compact && "compact", !sidebarOpen && "sidebar-collapsed")}>
      <Sidebar
        mobileOpen={mobileSidebar}
        onCloseMobile={() => setMobileSidebar(false)}
        onCollapse={() => setSidebarOpen(false)}
      />

      <div className="center-col">
        <Topbar
          mobileNavOpen={mobileSidebar}
          sidebarHidden={!sidebarOpen}
          canBack={canGoBack}
          canForward={canForward}
          onForward={goForward}
          onOpenMobileSidebar={() => {
            setSidebarOpen(true);
            setMobileSidebar(true);
          }}
          rightOpen={rightOpen}
          onToggleRight={view === "editor" ? () => setRightOpen((value) => !value) : undefined}
          onToggleFavorite={
            view === "editor" && loadedEditorNote
              ? () => {
                  void apiClient
                    .favoriteNote(loadedEditorNote.path, !loadedEditorNote.favorite)
                    .then((updated) => {
                      setNote((current) => (current ? { ...current, favorite: updated.favorite } : current));
                      void invalidateData(["notes"]);
                      toast(
                        updated.favorite
                          ? tr(lang, "已加入收藏", "Added to favorites")
                          : tr(lang, "已取消收藏", "Removed from favorites"),
                        "success",
                      );
                    })
                    .catch((err) => toast(err instanceof Error ? err.message : "Favorite failed", "error"));
                }
              : undefined
          }
        />

        <div className="main-area">
          <div
            className="scroll-wrap"
            onScrollCapture={(event) => {
              const target = event.target as HTMLElement;
              if (target === mainRef.current || target.classList?.contains("editor-scroll")) {
                updateScrollChrome(target);
              }
            }}
          >
            <ScrollProgress
              aria-hidden="true"
              // Official props omit `style` (MotionProps), but the
              // component spreads props after its own style, so this
              // replaces the window-scroll scaleX with the inner
              // scroller's ratio measured above.
              {...({ style: { scaleX: scrollProgress } } as Record<string, unknown>)}
              className={cn(
                "absolute z-[21] h-[2px] opacity-0 transition-opacity [background:linear-gradient(90deg,var(--brand1),var(--brand2))]",
                showScrollProgress && "opacity-100",
              )}
            />
            <ProgressiveBlur ref={pblurTopRef} position="top" height="96px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
            <ProgressiveBlur ref={pblurBotRef} position="bottom" height="96px" blurLevels={[0.5, 1, 2, 4, 8, 12, 20, 32]} />
            <main
              ref={mainRef}
              data-scroll-restoration-id="main-scroll"
              className={cn("main-scroll", isPrimaryView && "has-tabbar", view === "search" && "no-scroll")}
            >
            <MainTransition
              key={mainTransitionKey}
              className={view === "files" ? "min-h-full" : "h-full"}
              animate={view !== "editor"}
            >
              <Outlet />
            </MainTransition>
            </main>
          </div>

          {view === "editor" && rightOpen && !loadedEditorNote && (noteLoading || note) && (
            // Detail in flight: keep the panel's width with a
            // skeleton instead of showing the previous note's
            // outline/counts or collapsing the editor column.
            <aside
              className="right-panel"
              aria-busy="true"
              aria-label={tr(lang, "右侧面板", "Right panel")}
              data-right-panel-skeleton="true"
            >
              <div className="rp-tabs" aria-hidden="true">
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
              </div>
              <div className="rp-scroll" aria-hidden="true">
                <div className="flex flex-col gap-[12px] pt-[6px]">
                  {["72%", "88%", "56%", "80%", "64%"].map((w) => (
                    <Skeleton key={w} style={{ width: w, height: 12 }} />
                  ))}
                </div>
              </div>
            </aside>
          )}
          {view === "editor" && loadedEditorNote && rightOpen && (
            <RightPanel note={loadedEditorNote} onClose={() => setRightOpen(false)} />
          )}
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        query={paletteQuery}
        onQueryChange={setPaletteQuery}
        onClose={() => setPaletteOpen(false)}
        onCreateNote={(title) => {
          void apiClient
            .createNote({ title })
            .then((created) => {
              void invalidateData();
              openNote(created.path);
            })
            .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
        }}
        onOpenFullSearch={(q) => {
          setSearchAutoFocus(false);
          navigate("search", { query: q });
        }}
      />

      <NewNoteModal
        open={newNoteOpen}
        lang={lang}
        folder={newNoteFolder}
        templates={prefs.newNoteTemplatePicker ? templates : []}
        onClose={() => setNewNoteOpen(false)}
        onManageTemplates={() => {
          setNewNoteOpen(false);
          navigate("templates");
        }}
        onToast={toast}
        onCreate={(template, title, clipboard) => {
          void apiClient
            .createNote({
              title,
              folder: newNoteFolder || undefined,
              template: template || undefined,
              clipboard,
            })
            .then((created) => {
              setNewNoteOpen(false);
              void invalidateData();
              openNote(created.path);
            })
            .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
        }}
      />

      <HistoryModal
        path={historyPath}
        lang={lang}
        prefs={prefs}
        onBeforeRestore={flushEditor}
        onClose={() => setHistoryPath(null)}
        onRestored={() => {
          void invalidateData();
          if (historyPath && historyPath === selected) reloadSelectedNote();
        }}
        onToast={toast}
      />

      {isPrimaryView && <MobileTabBar />}

      <Toaster theme={resolvedTheme} position="bottom-right" offset={16} closeButton />
    </div>
    </TooltipProvider>
    </AppContext.Provider>
  );
}
