import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiClient, ApiError, encodePath, setUnauthorizedHandler } from "@/lib/api";
import type {
  ActivityEvent,
  AttachmentInfo,
  AuditReport,
  AuthMe,
  IndexStatus,
  NoteDetail,
  NoteSummary,
  TagMetadata,
  TemplateInfo,
} from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { loadPrefs, matchesShortcut, savePrefs, type Prefs } from "@/lib/prefs";
import { healthIssueCount } from "@/lib/health";
import { cn } from "@/lib/utils";
import { useMotionValue, useReducedMotion } from "motion/react";
import { toast as sonnerToast } from "sonner";
import { Login } from "@/components/Login";
import { Sidebar, type ViewName } from "@/components/Sidebar";
import { Topbar, type SaveState } from "@/components/Topbar";
import { RightPanel } from "@/components/RightPanel";
import { CommandPalette } from "@/components/CommandPalette";
import { ScrollProgress } from "@/components/ui/scroll-progress";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProgressiveBlur } from "@/components/ui/progressive-blur";
import { BlurFade } from "@/components/ui/blur-fade";
import { Skeleton } from "@/components/ui/skeleton";
import { HistoryModal } from "@/components/HistoryModal";
import { NewNoteModal } from "@/components/NewNoteModal";
import type { SearchScope } from "@/components/SearchPage";
import { Home, Inbox, Folder, Plus, Search } from "lucide-react";
import {
  Outlet,
  useBlocker,
  useCanGoBack,
  useMatches,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { AppContext, type AppContextValue } from "@/app/context";

// Leaf route id to the shell view name used by the sidebar, top bar and
// mobile tab bar. The catch-all route redirects home in beforeLoad, so it
// only maps to "home" for the brief moment before the redirect commits.
const VIEW_BY_ROUTE_ID: Record<string, ViewName> = {
  "/": "home",
  "/note/$": "editor",
  "/files/": "files",
  "/files/$": "files",
  "/search": "search",
  "/inbox": "inbox",
  "/graph": "graph",
  "/templates": "templates",
  "/health": "health",
  "/attachments": "attachments",
  "/trash": "trash",
  "/tags": "tags",
  "/settings": "settings",
  "/$": "home",
};

const PRIMARY_VIEWS: readonly ViewName[] = ["home", "files", "search", "inbox"];
const LAST_NOTE_KEY = "mica.lastNote.v1";

/**
 * Main-content enter transition (design `.view-in` / `ed-swap`): the
 * official Magic UI BlurFade replays whenever the parent changes this
 * component's `key` (view switch, note switch, settings open, files
 * drill-down). Enter-only, matching the design keyframes — the outgoing
 * view unmounts immediately, so navigation and editor flush ordering
 * are unchanged.
 *
 * `h-full` keeps the height chain intact for views sized against the
 * scroller (`.editor-view`, `.search-page`, `.settings-layout`).
 * Content-flow views pass `min-h-full` instead (files): a fixed-height
 * wrapper forces the long list to scroll as overflow spilling out of
 * a viewport-tall, filter-bearing box, which mobile compositors can
 * clip or fail to hit-test below the wrapper's own bounds; growing
 * with the content keeps the list inside the scroller's normal flow.
 *
 * Once the enter animation settles, the `main-transition-settled`
 * class removes the filter for real: motion cannot interpolate
 * `blur(0px)` to `none`, so the variant switch alone left a lingering
 * `filter: blur(0px)` inline. That made this wrapper the containing
 * block for `position: fixed` descendants (editor selection toolbar,
 * completion/slash menus, mobile editor toolbar) and kept a
 * compositing layer over the whole list. The class does not remount
 * children, so editor focus/state survive.
 */
function MainTransition({
  children,
  className = "h-full",
  animate = true,
}: {
  children: ReactNode;
  className?: string;
  animate?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const [settled, setSettled] = useState(false);
  // The editor opts out: locally cached note data placeholders the
  // page immediately, and a whole-page fade from transparent would
  // hide exactly that data on entry/switch. Only the body fades.
  if (!animate) return <div className={className}>{children}</div>;
  return (
    <BlurFade
      className={cn(className, settled && "main-transition-settled")}
      duration={reducedMotion ? 0 : 0.36}
      offset={reducedMotion ? 0 : 6}
      blur={reducedMotion ? "0px" : "6px"}
      // The official variant type only declares `y`, but the component
      // passes variants straight to motion (see its getFilter helper),
      // so opacity/filter ride along at runtime.
      variant={
        settled
          ? ({
              hidden: { y: 0, opacity: 1, filter: "none" },
              visible: { y: 0, opacity: 1, filter: "none" },
            } as { hidden: { y: number }; visible: { y: number } })
          : undefined
      }
      onAnimationComplete={() => {
        if (!settled) setSettled(true);
      }}
    >
      {children}
    </BlurFade>
  );
}

export function AppLayout() {
  const router = useRouter();
  const navigateToRoute = useNavigate();
  const matches = useMatches();
  const routeParams = useParams({ strict: false }) as { _splat?: string };
  const routeSearch = useSearch({ strict: false }) as { q?: string };
  const canGoBackInHistory = useCanGoBack();

  // The TanStack Router location is the single source of truth for the
  // current view, editor note, files directory and search query.
  const leafRouteId = matches[matches.length - 1]?.routeId ?? "/";
  const view: ViewName = VIEW_BY_ROUTE_ID[leafRouteId] ?? "home";
  // A trailing slash on a deep link ("/note/a.md/", "/files/dir/") is
  // not part of the note or directory path.
  const splatPath = routeParams._splat?.replace(/\/+$/, "") || null;
  const editorSelected = view === "editor" ? splatPath : null;
  const filesDirParam = view === "files" ? splatPath : null;
  const searchQueryParam = view === "search" ? routeSearch.q ?? "" : "";

  // Remembered routing values from the last visit to each page, so the
  // sidebar keeps highlighting the open note, navigating to Files returns
  // to the drilled directory, and the search page keeps its query.
  const [lastSelected, setLastSelected] = useState<string | null>(editorSelected);
  const [lastFilesDir, setLastFilesDir] = useState<string | null>(filesDirParam);
  const [lastSearchQuery, setLastSearchQuery] = useState(searchQueryParam);
  const [initialPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    if (editorSelected) {
      setLastSelected(editorSelected);
      try {
        localStorage.setItem(LAST_NOTE_KEY, editorSelected);
      } catch {
        // storage unavailable; startup falls back to home
      }
    }
  }, [editorSelected]);
  useEffect(() => {
    if (view === "files") setLastFilesDir(filesDirParam);
  }, [view, filesDirParam]);
  useEffect(() => {
    if (view === "search") setLastSearchQuery(searchQueryParam);
  }, [view, searchQueryParam]);

  const selected = editorSelected ?? lastSelected;
  const filesDir = view === "files" ? filesDirParam : lastFilesDir;
  const searchQuery = view === "search" ? searchQueryParam : lastSearchQuery;

  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs());
  const [auth, setAuth] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataReady, setDataReady] = useState(false);
  const [noteLoading, setNoteLoading] = useState(false);
  // Flip to loading in the same render that first names a new note,
  // not in the fetch effect after paint: the note page keys its
  // progressive preview off this, and an effect-late flip would paint
  // one frame of the previous note (or the empty state) first.
  const [prevEditorSelected, setPrevEditorSelected] = useState<string | null>(null);
  if (editorSelected !== prevEditorSelected) {
    setPrevEditorSelected(editorSelected);
    if (editorSelected) setNoteLoading(true);
  }
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [folderIcons, setFolderIcons] = useState<Record<string, string>>({});
  const [tags, setTags] = useState<TagMetadata[]>([]);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([]);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [audit, setAudit] = useState<AuditReport | null>(null);
  const [inboxCount, setInboxCount] = useState(0);
  const [trashCount, setTrashCount] = useState(0);
  const [reindexing, setReindexing] = useState(false);
  const [offline, setOffline] = useState(false);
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
  const [canForward, setCanForward] = useState(false);
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const mainRef = useRef<HTMLElement>(null);
  const pblurTopRef = useRef<HTMLDivElement>(null);
  const pblurBotRef = useRef<HTMLDivElement>(null);
  // Editor scroll progress: the app scrolls inner containers, not the
  // window the official ScrollProgress reads by default, so feed it
  // the ratio measured from the actual scroller (updateScrollChrome).
  const scrollProgress = useMotionValue(0);
  const [showScrollProgress, setShowScrollProgress] = useState(false);
  const showScrollProgressRef = useRef(false);
  const editorFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  // Latest URL-named note, for dropping stale detail responses that
  // resolve after a switch (the fetch effect cancels its own, but
  // reloadSelectedNote below has no effect cleanup to cancel with).
  const editorSelectedRef = useRef(editorSelected);
  editorSelectedRef.current = editorSelected;
  // Highest history index reached in this session; forward navigation is
  // available while the current index is below it. A push truncates the
  // forward stack, so the maximum resets to the pushed index.
  const maxHistoryIndexRef = useRef(router.history.location.state.__TSR_index ?? 0);

  const registerEditorFlush = useCallback((flush: (() => Promise<boolean>) | null) => {
    editorFlushRef.current = flush;
  }, []);

  const flushEditor = useCallback(async () => {
    const flush = editorFlushRef.current;
    if (!flush) return true;
    return flush();
  }, []);

  // Every navigation (in-app callbacks, browser back/forward, redirects)
  // flushes the editor first through the router blocker, so the
  // navigation callbacks below do not pre-flush: one flush per
  // navigation, no double save. When no editor is mounted (search page
  // typing, startup/404/logout replaces) flushEditor returns true and
  // the navigation is never blocked.
  useBlocker({
    shouldBlockFn: async () => !(await flushEditor()),
    enableBeforeUnload: false,
  });

  // Track forward availability and reconcile shell state with browser
  // back/forward, which bypass the navigation callbacks.
  useEffect(() => {
    return router.history.subscribe(({ location: nextLocation, action }) => {
      const index = nextLocation.state.__TSR_index ?? 0;
      if (action.type === "PUSH") {
        maxHistoryIndexRef.current = index;
      } else if (index > maxHistoryIndexRef.current) {
        maxHistoryIndexRef.current = index;
      }
      setCanForward(maxHistoryIndexRef.current > index);
      if (action.type === "BACK" || action.type === "FORWARD" || action.type === "GO") {
        setSearchAutoFocus(false);
      }
      setMobileSidebar(false);
    });
  }, [router]);

  const lang: Lang = prefs.language;

  const setPrefs = useCallback((next: Prefs) => {
    setPrefsState(next);
    savePrefs(next);
  }, []);

  const toggleTheme = useCallback(
    (next: "light" | "dark") => {
      setPrefs({ ...prefs, themeMode: next });
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
    },
    [prefs, setPrefs],
  );

  const toast = useCallback((text: string, tone: "info" | "error" | "success" = "info") => {
    const options = { duration: 3600 };
    if (tone === "error") sonnerToast.error(text, options);
    else if (tone === "success") sonnerToast.success(text, options);
    else sonnerToast(text, options);
  }, []);

  useEffect(() => {
    document.documentElement.lang = prefs.language === "zh" ? "zh-CN" : "en";
  }, [prefs.language]);

  // ProgressiveBlur edges + editor ScrollProgress, driven by whichever
  // element actually scrolls (main, or the editor's inner scroller).
  const updateScrollChrome = useCallback(
    (scroller: HTMLElement | null) => {
      const top = pblurTopRef.current;
      const bot = pblurBotRef.current;
      if (!scroller) {
        top?.classList.remove("on");
        bot?.classList.remove("on");
        scrollProgress.set(0);
        if (showScrollProgressRef.current) {
          showScrollProgressRef.current = false;
          setShowScrollProgress(false);
        }
        return;
      }
      const max = scroller.scrollHeight - scroller.clientHeight;
      top?.classList.toggle("on", scroller.scrollTop > 6);
      bot?.classList.toggle("on", max > 6 && scroller.scrollTop < max - 6);
      const show = view === "editor" && max > 40;
      scrollProgress.set(show ? Math.min(1, scroller.scrollTop / max) : 0);
      if (showScrollProgressRef.current !== show) {
        showScrollProgressRef.current = show;
        setShowScrollProgress(show);
      }
    },
    [view, scrollProgress],
  );

  // Recompute edge blur on view change, resize, and content growth
  // (notes load after first paint; scroll events alone left the bottom
  // blur dark until the user scrolled).
  useEffect(() => {
    let raf = 0;
    const recompute = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const main = mainRef.current;
        const scroller =
          view === "editor" ? main?.querySelector<HTMLElement>(".editor-scroll") ?? main : main;
        updateScrollChrome(scroller ?? null);
      });
    };
    recompute();
    const main = mainRef.current;
    if (!main) return () => cancelAnimationFrame(raf);
    const resize = new ResizeObserver(recompute);
    resize.observe(main);
    const mutation = new MutationObserver(recompute);
    mutation.observe(main, { childList: true, subtree: true });
    window.addEventListener("resize", recompute);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", recompute);
    };
  }, [view, updateScrollChrome]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = prefs.themeMode === "system" ? (media.matches ? "dark" : "light") : prefs.themeMode;
      setResolvedTheme(theme);
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [prefs.themeMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--editor-font", `${prefs.editorFont}px`);
    root.style.setProperty(
      "--editor-line-height",
      prefs.lineHeight === "compact" ? "1.55" : prefs.lineHeight === "loose" ? "1.9" : "1.72",
    );
    root.style.setProperty(
      "--editor-font-family",
      prefs.textFont === "serif"
        ? 'Georgia, "Songti SC", "SimSun", serif'
        : prefs.textFont === "songti"
          ? '"Songti SC", "STSong", "SimSun", serif'
          : prefs.textFont === "kaiti"
            ? '"Kaiti SC", "STKaiti", "KaiTi", serif'
            : prefs.textFont === "rounded"
              ? 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif'
              : '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    );
    root.style.setProperty(
      "--mono-font-family",
      prefs.monoFont === "jetbrains"
        ? '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
        : prefs.monoFont === "fira"
          ? '"Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace'
          : prefs.monoFont === "menlo"
            ? 'Menlo, ui-monospace, SFMono-Regular, monospace'
            : prefs.monoFont === "consolas"
              ? 'Consolas, ui-monospace, SFMono-Regular, monospace'
              : 'ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", monospace',
    );
    document.body.classList.toggle("compact", prefs.compact);
  }, [prefs.editorFont, prefs.lineHeight, prefs.textFont, prefs.monoFont, prefs.compact]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth((current) => {
        if (!current) return current;
        return { ...current, authenticated: false };
      });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .me()
      .then((me) => {
        if (cancelled) return;
        setAuth(me);
        if (me.auth_enabled && !me.authenticated) return;
        // Startup preference only applies to a bare root visit; a deep
        // link (refresh/share) keeps the page its URL names. This runs
        // once after the initial auth check, so navigating home manually
        // later does not bounce back to the inbox.
        if (initialPathname === "/" && prefs.startup === "inbox") {
          void navigateToRoute({ to: "/inbox", replace: true });
        } else if (initialPathname === "/" && prefs.startup === "last") {
          let last: string | null = null;
          try {
            last = localStorage.getItem(LAST_NOTE_KEY);
          } catch {
            last = null;
          }
          if (last) {
            void navigateToRoute({ to: "/note/$", params: { _splat: last }, replace: true });
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuth({ auth_enabled: false, authenticated: true });
          setOffline(true);
        }
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const [notesRes, folderTreeRes, tagsRes, attachmentsRes, indexRes, auditRes, inboxRes, templatesRes, trashRes, activityRes] =
        await Promise.all([
          apiClient.notes(),
          apiClient.folderTree(),
          apiClient.tagDetails(),
          apiClient.attachments(),
          apiClient.indexStatus(),
          apiClient.audit(),
          apiClient.inbox(),
          apiClient.templates(),
          apiClient.trash(),
          apiClient.activity(20),
        ]);
      setNotes(notesRes);
      setFolders(folderTreeRes.map((folder) => folder.path));
      setFolderIcons(
        Object.fromEntries(
          folderTreeRes
            .filter((folder) => folder.icon)
            .map((folder) => [folder.path, folder.icon as string]),
        ),
      );
      setTags(tagsRes);
      setActivity(activityRes);
      setAttachments(attachmentsRes);
      setIndexStatus(indexRes);
      setAudit(auditRes);
      setInboxCount(inboxRes.reduce((sum, group) => sum + group.items.length, 0));
      setTemplates(templatesRes);
      setTrashCount(trashRes.length);
      setOffline(false);
      setDataReady(true);
    } catch (err) {
      // Logged out: keep dataReady false so the first post-login load
      // still gets skeletons instead of an empty-state flash.
      if (err instanceof ApiError && err.status === 401) return;
      setOffline(true);
      setDataReady(true);
    }
  }, []);

  useEffect(() => {
    if (!auth || (auth.auth_enabled && !auth.authenticated)) return;
    void refreshData();
  }, [auth, refreshData]);

  useEffect(() => {
    if (!auth || (auth.auth_enabled && !auth.authenticated)) return;
    const timer = window.setInterval(() => {
      void apiClient
        .indexStatus()
        .then((status) => {
          setIndexStatus(status);
          if (!status.rebuilding && reindexing) setReindexing(false);
        })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [auth, reindexing]);

  useEffect(() => {
    if (!editorSelected) return;
    // Deep link while logged out: fetching now would 401, and with
    // editorSelected unchanged after login the effect would never
    // re-run, leaving "Choose a note" until a manual refresh. Wait
    // for auth, then load the note the URL names.
    if (!auth || (auth.auth_enabled && !auth.authenticated)) return;
    let cancelled = false;
    setNoteLoading(true);
    void apiClient
      .note(editorSelected)
      .then((detail) => {
        if (!cancelled) setNote(detail);
      })
      .catch((err) => {
        if (cancelled) return;
        setNote(null);
        if (err instanceof ApiError && err.status === 404) {
          setLastSelected(null);
          void navigateToRoute({ to: "/", replace: true });
        }
      })
      .finally(() => {
        if (!cancelled) setNoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editorSelected, navigateToRoute, auth]);

  const reloadSelectedNote = useCallback(() => {
    if (!selected) return;
    void apiClient
      .note(selected)
      .then((detail) => {
        // A switch during the reload wins: landing the old detail
        // would strand the new note on its preview with no refetch.
        if (editorSelectedRef.current === detail.path) setNote(detail);
      })
      .catch(() => undefined);
  }, [selected]);

  // Navigation callbacks: typed TanStack Router navigation only, no
  // string-built URLs. Editor flushing is handled by the router blocker
  // above, including for browser back/forward.
  const navigate = useCallback(
    (nextView: ViewName, opts?: { replace?: boolean; query?: string }) => {
      setMobileSidebar(false);
      const replace = opts?.replace ?? false;
      switch (nextView) {
        case "home":
          if (view === "home" && !replace) return;
          void navigateToRoute({ to: "/", replace });
          return;
        case "editor":
          if (!selected) {
            void navigateToRoute({ to: "/", replace });
          } else if (view !== "editor" || editorSelected !== selected || replace) {
            void navigateToRoute({ to: "/note/$", params: { _splat: selected }, replace });
          }
          return;
        case "files":
          if (view === "files" && filesDirParam === filesDir && !replace) return;
          if (filesDir) {
            void navigateToRoute({ to: "/files/$", params: { _splat: filesDir }, replace });
          } else {
            void navigateToRoute({ to: "/files", replace });
          }
          return;
        case "search": {
          const query = opts?.query ?? searchQuery;
          if (view === "search" && searchQueryParam === query && !replace) return;
          void navigateToRoute({ to: "/search", search: { q: query }, replace });
          return;
        }
        case "inbox":
          if (view !== "inbox" || replace) void navigateToRoute({ to: "/inbox", replace });
          return;
        case "graph":
          if (view !== "graph" || replace) void navigateToRoute({ to: "/graph", replace });
          return;
        case "templates":
          if (view !== "templates" || replace) void navigateToRoute({ to: "/templates", replace });
          return;
        case "health":
          if (view !== "health" || replace) void navigateToRoute({ to: "/health", replace });
          return;
        case "attachments":
          if (view !== "attachments" || replace) void navigateToRoute({ to: "/attachments", replace });
          return;
        case "trash":
          if (view !== "trash" || replace) void navigateToRoute({ to: "/trash", replace });
          return;
        case "tags":
          if (view !== "tags" || replace) void navigateToRoute({ to: "/tags", replace });
          return;
        case "settings":
          if (view !== "settings" || replace) void navigateToRoute({ to: "/settings", replace });
          return;
      }
    },
    [editorSelected, filesDir, filesDirParam, navigateToRoute, searchQuery, searchQueryParam, selected, view],
  );

  const openNote = useCallback(
    (path: string) => {
      if (view === "editor" && editorSelected === path) return;
      setMobileSidebar(false);
      void navigateToRoute({ to: "/note/$", params: { _splat: path } });
    },
    [editorSelected, navigateToRoute, view],
  );

  // Files drilling is a history push like any other navigation, so Back
  // first walks up to the parent directory before leaving the files page.
  const drillDir = useCallback(
    (dir: string | null, opts?: { replace?: boolean }) => {
      if (view === "files" && dir === filesDirParam && !opts?.replace) return;
      setMobileSidebar(false);
      if (dir) {
        void navigateToRoute({ to: "/files/$", params: { _splat: dir }, replace: opts?.replace });
      } else {
        void navigateToRoute({ to: "/files", replace: opts?.replace });
      }
    },
    [filesDirParam, navigateToRoute, view],
  );

  const goBack = useCallback(() => {
    setSearchAutoFocus(false);
    if (canGoBackInHistory) {
      router.history.back();
      return;
    }
    // Fallback (e.g. a deep link straight into a secondary page or a
    // files subdirectory): replace the lone entry with home instead of
    // stacking home on top of it.
    if (!PRIMARY_VIEWS.includes(view) || (view === "files" && filesDirParam)) {
      void navigateToRoute({ to: "/", replace: true });
    }
  }, [canGoBackInHistory, filesDirParam, navigateToRoute, router, view]);

  const goForward = useCallback(() => {
    if (!canForward) return;
    setSearchAutoFocus(false);
    router.history.forward();
  }, [canForward, router]);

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
  // Locally cached summary for the selected note: while its detail is
  // in flight the shell shows this (title, favorite) instead of the
  // previous note's, matching the editor's progressive preview.
  const selectedSummary =
    note && note.path === selected
      ? note
      : (notes.find((item) => item.path === selected) ?? null);
  const loadedEditorNote = note && note.path === editorSelected ? note : null;

  const healthCount = useMemo(() => healthIssueCount(audit), [audit]);

  const reindex = useCallback(async () => {
    if (reindexing) return;
    setReindexing(true);
    try {
      await apiClient.reindex();
      await refreshData();
      toast(tr(lang, "索引已重建", "Index rebuilt"), "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Rebuild failed", "error");
    } finally {
      setReindexing(false);
    }
  }, [lang, refreshData, reindexing, toast]);

  // One search entry point, two surfaces: phone gets the standalone
  // search page, wider screens get the command palette overlay.
  const openSearch = useCallback(
    (seed = "") => {
      const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
      if (phone) {
        setSearchScope("all");
        searchScrollRef.current = 0;
        setSearchAutoFocus(true);
        // Already on the search page, the seed replaces the current
        // entry instead of stacking a new one.
        navigate("search", { query: seed, replace: view === "search" });
        return;
      }
      setPaletteQuery(seed);
      setPaletteOpen(true);
    },
    [navigate, view],
  );

  const openTagSearch = useCallback(
    (tag: string) => {
      const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
      if (phone) {
        setSearchAutoFocus(false);
        navigate("search", { query: `#${tag}`, replace: view === "search" });
        return;
      }
      openSearch(`#${tag}`);
    },
    [navigate, openSearch, view],
  );

  // Crossing the phone breakpoint converts between palette and search
  // page in place, carrying the typed query across.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = () => {
      if (mq.matches && paletteOpen) {
        setPaletteOpen(false);
        setSearchAutoFocus(true);
        navigate("search", { query: paletteQuery, replace: view === "search" });
      } else if (!mq.matches && view === "search") {
        setPaletteQuery(searchQuery);
        setPaletteOpen(true);
        goBack();
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [goBack, navigate, paletteOpen, paletteQuery, searchQuery, view]);

  const handleWiki = useCallback(
    async (target: string, embed: boolean) => {
      const lower = target.toLowerCase();
      const match = notes.find((item) => {
        const stem = item.path.split("/").pop()?.replace(/\.md$/i, "").toLowerCase();
        return (
          item.path.toLowerCase() === lower ||
          item.title.toLowerCase() === lower ||
          stem === lower ||
          (item.aliases ?? []).some((alias) => alias.toLowerCase() === lower)
        );
      });
      if (match) {
        openNote(match.path);
        return;
      }
      const asset = attachments.find((item) => {
        const name = item.path.split("/").pop()?.toLowerCase();
        return item.path.toLowerCase() === lower || name === lower;
      });
      if (asset || embed) {
        const path = asset?.path ?? target;
        window.open(`/api/asset/${encodePath(path)}`, "_blank", "noopener,noreferrer");
        return;
      }
      try {
        const created = await apiClient.createNote({ title: target });
        await refreshData();
        openNote(created.path);
        toast(tr(lang, "已创建链接笔记", "Linked note created"), "success");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Create failed", "error");
      }
    },
    [attachments, lang, notes, openNote, refreshData, toast],
  );

  const logout = useCallback(async () => {
    if (!(await flushEditor())) return;
    try {
      await apiClient.logout();
    } catch {
      // ignore logout failure
    }
    setAuth((current) => (current ? { ...current, authenticated: false } : current));
    setLastSelected(null);
    setNote(null);
    setLastFilesDir(null);
    void navigateToRoute({ to: "/", replace: true });
  }, [flushEditor, navigateToRoute]);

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Inside the editor Mod-K is the link editor: ProseMirror
      // preventDefaults it, and matchesShortcut then keeps the palette
      // closed. While the palette itself is open the toggle must still
      // close it even though cmdk consumed Ctrl-K for selection
      // movement, hence ignoreDefaultPrevented only in that state.
      if (
        matchesShortcut(event, prefs.shortcuts.commandPalette, {
          ignoreDefaultPrevented: paletteOpen,
        })
      ) {
        event.preventDefault();
        if (paletteOpen) setPaletteOpen(false);
        else openSearch("");
        return;
      }
      if (paletteOpen) return;
      // Already handled closer to the target (editor keymap, dialogs,
      // fullscreen table Escape, …): global keys must not also fire.
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && focusMode) {
        event.preventDefault();
        toggleFocusMode();
        return;
      }
      // Full-text search, theme, copy-link and rebuild are safe while
      // editing (none of them is a text operation).
      if (matchesShortcut(event, prefs.shortcuts.search)) {
        event.preventDefault();
        setSearchAutoFocus(true);
        navigate("search", { query: searchQuery });
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.toggleTheme)) {
        event.preventDefault();
        toggleTheme(resolvedTheme === "dark" ? "light" : "dark");
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.copyLink)) {
        if (note) {
          event.preventDefault();
          void navigator.clipboard
            .writeText(`[[${note.title}]]`)
            .then(() => toast(tr(lang, "双链已复制", "Link copied"), "success"))
            .catch(() => toast(tr(lang, "复制失败", "Copy failed"), "error"));
        }
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.rebuildIndex)) {
        event.preventDefault();
        void reindex();
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.focusMode)) {
        event.preventDefault();
        toggleFocusMode();
        return;
      }
      const target = event.target as HTMLElement | null;
      const editing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (editing) return;
      if (matchesShortcut(event, prefs.shortcuts.settings)) {
        event.preventDefault();
        navigate("settings");
      } else if (matchesShortcut(event, prefs.shortcuts.newNote)) {
        event.preventDefault();
        openNewNote();
      } else if (matchesShortcut(event, prefs.shortcuts.goHome)) {
        event.preventDefault();
        navigate("home");
      } else if (matchesShortcut(event, prefs.shortcuts.navBack)) {
        event.preventDefault();
        goBack();
      } else if (matchesShortcut(event, prefs.shortcuts.navForward)) {
        event.preventDefault();
        goForward();
      } else if (view === "editor" && matchesShortcut(event, prefs.shortcuts.toggleRightPanel)) {
        event.preventDefault();
        setRightOpen((v) => !v);
      } else if (matchesShortcut(event, prefs.shortcuts.toggleSidebar)) {
        event.preventDefault();
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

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
          void refreshData();
          openNote(created.path);
        })
        .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
      return;
    }
    setNewNoteFolder(targetFolder);
    setNewNoteOpen(true);
  }

  const appContextValue: AppContextValue = {
    lang,
    prefs,
    setPrefs,
    auth,
    dataReady,
    noteLoading,
    notes,
    folders,
    folderIcons,
    tags,
    activity,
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
    reindex,
    toast,
    toggleTheme,
    resolvedTheme,
    logout,
    registerEditorFlush,
    flushEditor,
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
        lang={lang}
        prefs={prefs}
        auth={auth ?? { auth_enabled: false, authenticated: true }}
        view={view}
        dataReady={dataReady}
        notes={notes}
        folders={folders}
        folderIcons={folderIcons}
        tags={tags}
        selected={selected}
        indexStatus={indexStatus}
        healthCount={healthCount}
        inboxCount={inboxCount}
        templateCount={templates.length}
        attachmentCount={attachments.length}
        trashCount={trashCount}
        activeTag={
          (paletteOpen ? paletteQuery : searchQuery).trim().startsWith("#")
            ? (paletteOpen ? paletteQuery : searchQuery).trim().slice(1).trim() || null
            : null
        }
        reindexing={reindexing}
        mobileOpen={mobileSidebar}
        onCloseMobile={() => setMobileSidebar(false)}
        onCollapse={() => setSidebarOpen(false)}
        onNavigate={navigate}
        onOpenNote={openNote}
        onOpenSearch={() => openSearch("")}
        onOpenTag={openTagSearch}
        onReindex={() => void reindex()}
        onRefresh={() => void refreshData()}
        onOpenHistory={setHistoryPath}
        onLogout={() => void logout()}
        onToast={toast}
      />

      <div className="center-col">
        <Topbar
          lang={lang}
          prefs={prefs}
          theme={resolvedTheme}
          view={view}
          noteTitle={selectedSummary?.title}
          notePath={selected}
          favorite={selectedSummary?.favorite}
          saveState={saveState}
          mobileNavOpen={mobileSidebar}
          sidebarHidden={!sidebarOpen}
          indexNeedsRebuild={!!indexStatus?.needs_rebuild}
          offline={offline}
          canBack={canGoBack}
          canForward={canForward}
          onBack={goBack}
          onForward={goForward}
          onOpenSearch={() => openSearch("")}
          onToggleTheme={toggleTheme}
          onOpenMobileSidebar={() => {
            setSidebarOpen(true);
            setMobileSidebar(true);
          }}
          onNavigate={navigate}
          onReindex={() => void reindex()}
          auth={auth ?? undefined}
          healthCount={healthCount}
          templateCount={templates.length}
          tagCount={tags.length}
          attachmentCount={attachments.length}
          trashCount={trashCount}
          indexStatus={indexStatus}
          reindexing={reindexing}
          onLogout={() => void logout()}
          rightOpen={rightOpen}
          onToggleRight={view === "editor" ? () => setRightOpen((value) => !value) : undefined}
          onToggleFavorite={
            view === "editor" && loadedEditorNote
              ? () => {
                  void apiClient
                    .favoriteNote(loadedEditorNote.path, !loadedEditorNote.favorite)
                    .then((updated) => {
                      setNote((current) => (current ? { ...current, favorite: updated.favorite } : current));
                      void refreshData();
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
            <RightPanel
              lang={lang}
              note={loadedEditorNote}
              attachments={attachments}
              onOpenNote={openNote}
              onOpenTag={openTagSearch}
              onOpenGraphPage={() => navigate("graph")}
              onOpenAttachments={() => navigate("attachments")}
              onRefreshNote={() => {
                void (async () => {
                  if (!(await flushEditor())) return;
                  reloadSelectedNote();
                  void refreshData();
                })();
              }}
              onBeforeAction={flushEditor}
              onToast={toast}
              onClose={() => setRightOpen(false)}
            />
          )}
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        query={paletteQuery}
        onQueryChange={setPaletteQuery}
        lang={lang}
        prefs={prefs}
        notes={notes}
        tags={tags}
        onClose={() => setPaletteOpen(false)}
        onOpenNote={openNote}
        onOpenTag={openTagSearch}
        onNavigate={navigate}
        onNewNote={openNewNote}
        onCreateNote={(title) => {
          void apiClient
            .createNote({ title })
            .then((created) => {
              void refreshData();
              openNote(created.path);
            })
            .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
        }}
        onOpenFullSearch={(q) => {
          setSearchAutoFocus(false);
          navigate("search", { query: q });
        }}
        onReindex={() => void reindex()}
        onToggleTheme={() => toggleTheme(resolvedTheme === "dark" ? "light" : "dark")}
        onToggleSource={() => window.dispatchEvent(new Event("mica:toggle-source"))}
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
              void refreshData();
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
          void refreshData();
          if (historyPath && historyPath === selected) reloadSelectedNote();
        }}
        onToast={toast}
      />

      {isPrimaryView && (
        <nav className="mobile-tabbar" aria-label={tr(lang, "主导航", "Main navigation")}>
          <button
            type="button"
            className={cn("tab-btn", view === "home" && "active")}
            aria-current={view === "home" ? "page" : undefined}
            onClick={() => navigate("home")}
          >
            <Home className="size-5" />
            <span>{tr(lang, "主页", "Home")}</span>
          </button>
          <button
            type="button"
            className={cn("tab-btn", view === "files" && "active")}
            aria-current={view === "files" ? "page" : undefined}
            onClick={() => navigate("files")}
          >
            <Folder className="size-5" />
            <span>{tr(lang, "文件", "Files")}</span>
          </button>
          <button
            type="button"
            className="tab-btn tab-new"
            onClick={openNewNote}
            aria-label={tr(lang, "新建笔记", "New note")}
          >
            <span className="tab-plus"><Plus className="size-6" /></span>
          </button>
          <button
            type="button"
            className={cn("tab-btn", view === "search" && "active")}
            aria-current={view === "search" ? "page" : undefined}
            onClick={() => {
              if (view !== "search") {
                setSearchScope("all");
                searchScrollRef.current = 0;
                setSearchAutoFocus(true);
                navigate("search");
              }
            }}
          >
            <Search className="size-5" />
            <span>{tr(lang, "搜索", "Search")}</span>
          </button>
          <button
            type="button"
            className={cn("tab-btn", view === "inbox" && "active")}
            aria-current={view === "inbox" ? "page" : undefined}
            onClick={() => navigate("inbox")}
          >
            <span className="tab-icon-wrap">
              <Inbox className="size-5" />
              {inboxCount > 0 && <span className="tab-badge">{inboxCount > 99 ? "99+" : inboxCount}</span>}
            </span>
            <span>{tr(lang, "收件箱", "Inbox")}</span>
          </button>
        </nav>
      )}

      <Toaster theme={resolvedTheme} position="bottom-right" offset={16} closeButton />
    </div>
    </TooltipProvider>
    </AppContext.Provider>
  );
}
