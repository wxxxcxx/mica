// Application shell: owns shell UI state, composes the route /
// theme / scroll / navigation / vault / shortcut hooks (./hooks/*),
// and provides the domain contexts the page views consume
// (app/context.tsx). Behaviour
// lives in the hooks; this file is composition and layout markup.
import { useCallback, useMemo, useRef, useState } from "react";
import { Outlet } from "@tanstack/react-router";
import { apiClient } from "@/lib/api";
import { tr } from "@/lib/i18n";
import { PreferencesProvider, usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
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
import { CreateMissingNoteDialog } from "@/components/CreateMissingNoteDialog";
import type { SearchScope } from "@/pages/SearchPage";
import {
  EditorProvider,
  NavigationProvider,
  SearchProvider,
  SessionProvider,
  VaultProvider,
  type EditorContextValue,
  type NavigationContextValue,
  type SearchContextValue,
  type SessionContextValue,
  type VaultContextValue,
} from "@/app/context";
import { MainTransition } from "@/app/MainTransition";
import { MobileTabBar } from "@/app/MobileTabBar";
import { PRIMARY_VIEWS, useRouteState } from "@/app/hooks/useRouteState";
import { useScrollChrome } from "@/app/hooks/useScrollChrome";
import { useNavigation } from "@/app/hooks/useNavigation";
import { useVaultData } from "@/app/hooks/useVaultData";
import { useGlobalShortcuts } from "@/app/hooks/useGlobalShortcuts";

export function AppLayout() {
  return (
    <PreferencesProvider>
      <AppShell />
    </PreferencesProvider>
  );
}

function AppShell() {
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

  const { prefs, lang } = usePreferences();
  const toast = useToast();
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
    missingWiki,
    missingWikiCreating,
    confirmMissingWiki,
    cancelMissingWiki,
    logout,
  } = useVaultData({
    editorSelected,
    selected,
    editorSelectedRef,
    initialPathname,
    navigateToRoute,
    setLastSelected,
    setLastFilesDir,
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

  const openNewNote = useCallback(() => {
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
  }, [filesDir, invalidateData, lang, openNote, prefs, selected, toast, view]);

  useGlobalShortcuts({
    view,
    note,
    searchQuery,
    paletteOpen,
    setPaletteOpen,
    setSearchAutoFocus,
    setRightOpen,
    setSidebarOpen,
    focusMode,
    openSearch,
    navigate,
    toggleFocusMode,
    openNewNote,
    goBack,
    goForward,
    reindex,
  });

  const activeTag = (paletteOpen ? paletteQuery : searchQuery).trim().startsWith("#")
    ? (paletteOpen ? paletteQuery : searchQuery).trim().slice(1).trim() || null
    : null;
  // One memoized value per domain context: a change in one
  // domain (save state, search scope) must not re-render the
  // other domains' consumers.
  const vaultValue = useMemo<VaultContextValue>(
    () => ({ offline, collectionReady, collectionError, notes, folders, folderIcons, tags, attachments, templates, indexStatus, audit, inboxCount, trashCount, healthCount, reindexing, refreshData, invalidateData, reindex }),
    [offline,
    collectionReady,
    collectionError,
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
    refreshData,
    invalidateData,
    reindex],
  );
  const navigationValue = useMemo<NavigationContextValue>(
    () => ({ view, selected, filesDir, navigate, openNote, openSearch, openTagSearch, drillDir, goBack, openNewNote }),
    [view,
    selected,
    filesDir,
    navigate,
    openNote,
    openSearch,
    openTagSearch,
    drillDir,
    goBack,
    openNewNote],
  );
  const sessionValue = useMemo<SessionContextValue>(
    () => ({ auth, logout }),
    [auth,
    logout],
  );
  const editorValue = useMemo<EditorContextValue>(
    () => ({ saveState, setSaveState, noteLoading, note, setNote, registerEditorFlush, flushEditor, registerToggleSource, toggleSource, handleWiki, reloadSelectedNote, setHistoryPath }),
    [saveState,
    setSaveState,
    noteLoading,
    note,
    setNote,
    registerEditorFlush,
    flushEditor,
    registerToggleSource,
    toggleSource,
    handleWiki,
    reloadSelectedNote,
    setHistoryPath],
  );
  const searchValue = useMemo<SearchContextValue>(
    () => ({ searchQuery, activeTag, searchScope, setSearchScope, searchAutoFocus, setSearchAutoFocus, searchScrollRef }),
    [searchQuery,
    activeTag,
    searchScope,
    setSearchScope,
    searchAutoFocus,
    setSearchAutoFocus,
    searchScrollRef],
  );

  if (authLoading) {
    return (
      <div className="boot-screen flex h-dvh flex-col items-center justify-center gap-2.5 text-muted-foreground">
        <img className="logo block size-7 shrink-0 rounded-lg transition-transform duration-[240ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-rotate-6 group-hover:scale-[1.07] motion-reduce:transition-none motion-reduce:group-hover:transform-none" src="/favicon.svg" alt="Mica" />
        <p>{tr(lang, "正在打开笔记库…", "Opening your vault…")}</p>
      </div>
    );
  }

  if (auth?.auth_enabled && !auth.authenticated) {
    return (
      <Login
        onSuccess={(me) => {
          setAuth(me);
          setAuthLoading(false);
        }}
      />
    );
  }

  return (
    <VaultProvider value={vaultValue}>
    <NavigationProvider value={navigationValue}>
    <SessionProvider value={sessionValue}>
    <EditorProvider value={editorValue}>
    <SearchProvider value={searchValue}>
    <TooltipProvider delayDuration={420}>
    <div data-view={view} className={cn("app flex h-dvh overflow-hidden bg-background text-foreground [&.compact_.tree-row]:min-h-[23px]! [&.sidebar-collapsed_.sidebar]:hidden", prefs.compact && "compact", !sidebarOpen && "sidebar-collapsed")}>
      <Sidebar
        mobileOpen={mobileSidebar}
        onCloseMobile={() => setMobileSidebar(false)}
        onCollapse={() => setSidebarOpen(false)}
      />

      <div className="center-col flex h-full min-w-0 flex-1 flex-col">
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

        <div className="main-area flex min-h-0 flex-1">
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
              className={cn("main-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch] [&.no-scroll]:overflow-hidden [&.has-tabbar.no-scroll]:pb-0!", isPrimaryView && "has-tabbar", view === "search" && "no-scroll")}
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
              className="right-panel flex min-h-0 w-72 shrink-0 flex-col border-l border-[color:var(--border)] bg-background"
              aria-busy="true"
              aria-label={tr(lang, "右侧面板", "Right panel")}
              data-right-panel-skeleton="true"
            >
              <div className="rp-tabs mx-3 mt-2.5 mb-1 flex h-auto! w-auto items-center gap-0.5 rounded-lg bg-secondary p-[3px] [&>button]:h-[27px] [&>button]:min-h-[27px] [&>button]:flex-1 [&>button]:gap-1 [&>button]:rounded-md [&>button]:text-[13px] [&>button]:font-medium [&>button]:whitespace-nowrap [&>button]:text-muted-foreground [&>button]:transition-[background-color,color] [&>button]:duration-150 [&>button:hover]:text-muted-foreground [&>button.active]:bg-card [&>button.active]:text-foreground [&>button.active]:shadow-[var(--shadow-sm)] [&>button.active:hover]:text-foreground" aria-hidden="true">
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
                <Skeleton className="h-[27px] flex-1 rounded-[6px]" />
              </div>
              <div className="rp-scroll flex-1 overflow-y-auto pt-2.5 pr-[max(14px,env(safe-area-inset-right,0px))] pb-[30px] pl-3.5" aria-hidden="true">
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
        folder={newNoteFolder}
        templates={prefs.newNoteTemplatePicker ? templates : []}
        onClose={() => setNewNoteOpen(false)}
        onManageTemplates={() => {
          setNewNoteOpen(false);
          navigate("templates");
        }}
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

      <CreateMissingNoteDialog
        target={missingWiki}
        folders={folders}
        folderIcons={folderIcons}
        busy={missingWikiCreating}
        onClose={cancelMissingWiki}
        onCreate={(folder) => void confirmMissingWiki(folder)}
      />

      <HistoryModal
        path={historyPath}
        onBeforeRestore={flushEditor}
        onClose={() => setHistoryPath(null)}
        onRestored={() => {
          void invalidateData();
          if (historyPath && historyPath === selected) reloadSelectedNote();
        }}
      />

      {isPrimaryView && <MobileTabBar />}

      <Toaster position="bottom-right" offset={16} closeButton />
    </div>
    </TooltipProvider>
    </SearchProvider>
    </EditorProvider>
    </SessionProvider>
    </NavigationProvider>
    </VaultProvider>
  );
}
