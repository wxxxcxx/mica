// Navigation callbacks and the editor-flush router blocker: typed
// TanStack Router navigation only, one flush per navigation, plus
// the palette/search-page breakpoint conversion. Extracted verbatim
// from the app layout.
import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  useBlocker,
  type useNavigate,
  type useRouter,
} from "@tanstack/react-router";
import type { ViewName } from "@/components/Sidebar";
import type { SearchScope } from "@/pages/SearchPage";
import { PRIMARY_VIEWS } from "./useRouteState";

export type UseNavigationOptions = {
  view: ViewName;
  editorSelected: string | null;
  filesDirParam: string | null;
  filesDir: string | null;
  searchQuery: string;
  searchQueryParam: string;
  selected: string | null;
  canGoBackInHistory: boolean;
  canForward: boolean;
  router: ReturnType<typeof useRouter>;
  navigateToRoute: ReturnType<typeof useNavigate>;
  setMobileSidebar: Dispatch<SetStateAction<boolean>>;
  setSearchAutoFocus: Dispatch<SetStateAction<boolean>>;
  setSearchScope: Dispatch<SetStateAction<SearchScope>>;
  searchScrollRef: { current: number };
  paletteOpen: boolean;
  paletteQuery: string;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setPaletteQuery: Dispatch<SetStateAction<string>>;
};

export function useNavigation(options: UseNavigationOptions) {
  const {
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
  } = options;
  const editorFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerEditorFlush = useCallback((flush: (() => Promise<boolean>) | null) => {
    editorFlushRef.current = flush;
  }, []);

  const flushEditor = useCallback(async () => {
    const flush = editorFlushRef.current;
    if (!flush) return true;
    return flush();
  }, []);
  const toggleSourceRef = useRef<(() => void) | null>(null);
  const registerToggleSource = useCallback((toggle: (() => void) | null) => {
    toggleSourceRef.current = toggle;
  }, []);
  const toggleSource = useCallback(() => {
    toggleSourceRef.current?.();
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

  return {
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
  };
}
