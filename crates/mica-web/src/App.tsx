import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiClient, ApiError, encodePath, setUnauthorizedHandler } from "@/lib/api";
import type {
  ActivityEvent,
  AttachmentInfo,
  AuditReport,
  AuthMe,
  IndexStatus,
  InboxItem,
  NoteDetail,
  NoteSummary,
  TagMetadata,
  TemplateInfo,
} from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { loadPrefs, matchesShortcut, savePrefs, type Prefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { useMotionValue } from "motion/react";
import { toast as sonnerToast } from "sonner";
import { Login } from "@/components/Login";
import { Sidebar, type ViewName } from "@/components/Sidebar";
import { Topbar, type SaveState } from "@/components/Topbar";
import { RightPanel } from "@/components/RightPanel";
import { HomeView } from "@/components/HomeView";
import { EditorEmpty, EditorView } from "@/components/EditorView";
import { SettingsView } from "@/components/SettingsView";
import { CommandPalette } from "@/components/CommandPalette";
import {
  AttachmentsView,
  GraphView,
  HealthView,
  InboxView,
  TemplatesView,
  TrashView,
} from "@/components/UtilityViews";
import { Modal, SettingSelect } from "@/components/ui";
import { Input } from "@/components/ui/input";
import { ScrollProgress } from "@/components/ui/scroll-progress";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProgressiveBlur } from "@/components/ui/progressive-blur";
import { TagsView } from "@/components/TagsView";
import { HistoryModal } from "@/components/HistoryModal";
import { FilesView } from "@/components/FilesView";
import { SearchPage, type SearchScope } from "@/components/SearchPage";
import { Home, Inbox, Folder, Plus, Search } from "lucide-react";

type HistoryEntry = { view: ViewName; selected: string | null; dir: string | null; scroll: number };

const PRIMARY_VIEWS: readonly ViewName[] = ["home", "files", "search", "inbox"];

export default function App() {
  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs());
  const [auth, setAuth] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [view, setView] = useState<ViewName>("home");
  const [selected, setSelected] = useState<string | null>(null);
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
  const [searchQuery, setSearchQuery] = useState("");
  const [searchScope, setSearchScope] = useState<SearchScope>("all");
  const [searchAutoFocus, setSearchAutoFocus] = useState(false);
  const searchScrollRef = useRef(0);
  const [rightOpen, setRightOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 1279);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNoteTemplate, setNewNoteTemplate] = useState("");
  const [newNoteFolder, setNewNoteFolder] = useState("");
  const [filesDir, setFilesDir] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([{ view: "home", selected: null, dir: null, scroll: 0 }]);
  const [historyIndex, setHistoryIndex] = useState(0);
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
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const pendingScrollRef = useRef<number | null>(null);

  const registerEditorFlush = useCallback((flush: (() => Promise<boolean>) | null) => {
    editorFlushRef.current = flush;
  }, []);

  const flushEditor = useCallback(async () => {
    const flush = editorFlushRef.current;
    if (!flush) return true;
    return flush();
  }, []);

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
        ? 'Georgia, "Songti SC", serif'
        : prefs.textFont === "rounded"
          ? 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif'
          : '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    );
    root.style.setProperty(
      "--mono-font-family",
      prefs.monoFont === "jetbrains"
        ? '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
        : prefs.monoFont === "menlo"
          ? 'Menlo, ui-monospace, SFMono-Regular, monospace'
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
        if (prefs.startup === "inbox") {
          setView("inbox");
          setHistory([{ view: "inbox", selected: null, dir: null, scroll: 0 }]);
          setHistoryIndex(0);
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
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setOffline(true);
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
    if (!selected) {
      setNote(null);
      return;
    }
    let cancelled = false;
    void apiClient
      .note(selected)
      .then((detail) => {
        if (!cancelled) setNote(detail);
      })
      .catch((err) => {
        if (cancelled) return;
        setNote(null);
        if (err instanceof ApiError && err.status === 404) {
          setSelected(null);
          setView("home");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const reloadSelectedNote = useCallback(() => {
    if (!selected) return;
    void apiClient
      .note(selected)
      .then((detail) => setNote(detail))
      .catch(() => undefined);
  }, [selected]);

  // Navigation stack: every entry carries view + selected note + files
  // directory + scroll offset, so drilling into a folder, opening a note
  // and switching primary pages all unwind through the same back stack.
  const stampScroll = useCallback(
    (entries: HistoryEntry[]) =>
      entries.map((entry, index) =>
        index === historyIndex
          ? { ...entry, scroll: mainScrollRef.current?.scrollTop ?? entry.scroll }
          : entry,
      ),
    [historyIndex],
  );

  const applyEntry = useCallback((entry: HistoryEntry) => {
    pendingScrollRef.current = entry.scroll;
    setView(entry.view);
    setSelected(entry.selected);
    setFilesDir(entry.dir);
    setMobileSidebar(false);
  }, []);

  const pushEntry = useCallback(
    (entry: HistoryEntry, replace = false) => {
      const stamped = stampScroll(history);
      const next = replace
        ? [...stamped.slice(0, historyIndex), entry]
        : [...stamped.slice(0, historyIndex + 1), entry];
      setHistory(next);
      setHistoryIndex(next.length - 1);
      applyEntry(entry);
    },
    [applyEntry, history, historyIndex, stampScroll],
  );

  const navigate = useCallback(
    (nextView: ViewName, opts?: { replace?: boolean }) => {
      void (async () => {
        if (!(await flushEditor())) return;
        const current = history[historyIndex];
        const sameTarget =
          current &&
          current.view === nextView &&
          current.dir === filesDir &&
          (nextView !== "editor" || current.selected === selected);
        if (sameTarget && !opts?.replace) {
          setView(nextView);
          setMobileSidebar(false);
          return;
        }
        pushEntry(
          { view: nextView, selected, dir: filesDir, scroll: 0 },
          opts?.replace,
        );
      })();
    },
    [filesDir, flushEditor, history, historyIndex, pushEntry, selected],
  );

  const openNote = useCallback(
    (path: string) => {
      void (async () => {
        if (!(await flushEditor())) return;
        if (view === "editor" && selected === path) return;
        pushEntry({ view: "editor", selected: path, dir: filesDir, scroll: 0 });
      })();
    },
    [filesDir, flushEditor, pushEntry, selected, view],
  );

  // Files drilling is a stack push like any other navigation, so Back
  // first walks up to the parent directory before leaving the files page.
  const drillDir = useCallback(
    (dir: string | null, opts?: { replace?: boolean }) => {
      if (dir === filesDir && view === "files" && !opts?.replace) return;
      pushEntry({ view: "files", selected, dir, scroll: 0 }, opts?.replace);
    },
    [filesDir, pushEntry, selected, view],
  );

  const goBack = useCallback(() => {
    void (async () => {
      if (!(await flushEditor())) return;
      setSearchAutoFocus(false);
      if (historyIndex > 0) {
        const entry = history[historyIndex - 1];
        setHistory(stampScroll(history));
        setHistoryIndex(historyIndex - 1);
        applyEntry(entry);
        return;
      }
      // Fallback (e.g. refresh straight into a secondary page): replace
      // the lone entry with home instead of stacking home on top of it.
      if (!PRIMARY_VIEWS.includes(view) || (view === "files" && filesDir)) {
        pushEntry({ view: "home", selected, dir: filesDir, scroll: 0 }, true);
      }
    })();
  }, [applyEntry, filesDir, flushEditor, history, historyIndex, pushEntry, selected, stampScroll, view]);

  const goForward = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    void (async () => {
      if (!(await flushEditor())) return;
      setSearchAutoFocus(false);
      const entry = history[historyIndex + 1];
      setHistory(stampScroll(history));
      setHistoryIndex(historyIndex + 1);
      applyEntry(entry);
    })();
  }, [applyEntry, flushEditor, history, historyIndex, stampScroll]);

  // Restore the target entry's scroll offset after the view swap renders;
  // fresh pushes carry scroll 0, back/forward carry the saved offset.
  useEffect(() => {
    const y = pendingScrollRef.current;
    if (y === null) return;
    pendingScrollRef.current = null;
    const el = mainScrollRef.current;
    if (!el) return;
    const apply = () => {
      if (Math.abs(el.scrollTop - y) > 2) el.scrollTop = y;
    };
    const raf = requestAnimationFrame(apply);
    // Editor content loads async and can clamp an early restore.
    const timer = window.setTimeout(apply, 320);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [view, historyIndex, filesDir, selected]);

  const isPrimaryView = PRIMARY_VIEWS.includes(view);
  const canGoBack = historyIndex > 0 || !isPrimaryView || (view === "files" && !!filesDir);

  const healthCount = useMemo(() => {
    if (!audit) return 0;
    const s = audit.summary;
    return s.broken_link_count + s.ambiguous_link_count + s.orphan_count + s.isolated_count + s.missing_asset_count + s.diagnostic_count;
  }, [audit]);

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
        setSearchQuery(seed);
        setSearchScope("all");
        searchScrollRef.current = 0;
        setSearchAutoFocus(true);
        navigate("search");
        return;
      }
      setPaletteQuery(seed);
      setPaletteOpen(true);
    },
    [navigate],
  );

  const openTagSearch = useCallback(
    (tag: string) => {
      const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
      if (phone) {
        setSearchAutoFocus(false);
        setSearchQuery(`#${tag}`);
        if (view !== "search") navigate("search");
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
        setSearchQuery(paletteQuery);
        setSearchAutoFocus(true);
        if (view !== "search") navigate("search");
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
    setView("home");
    setSelected(null);
    setNote(null);
    setFilesDir(null);
    setHistory([{ view: "home", selected: null, dir: null, scroll: 0 }]);
    setHistoryIndex(0);
  }, [flushEditor]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matchesShortcut(event, prefs.shortcuts.commandPalette)) {
        event.preventDefault();
        if (paletteOpen) setPaletteOpen(false);
        else openSearch("");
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
      } else if (matchesShortcut(event, prefs.shortcuts.toggleRight)) {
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
    setNewNoteTitle("");
    setNewNoteTemplate("");
    setNewNoteFolder(targetFolder);
    setNewNoteOpen(true);
  }

  if (authLoading) {
    return (
      <div className="boot-screen">
        <img className="logo" src="/favicon.svg" alt="mica" />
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
    <TooltipProvider delayDuration={420}>
    <div className={cn("app", prefs.compact && "compact", !sidebarOpen && "sidebar-collapsed")}>
      <Sidebar
        lang={lang}
        prefs={prefs}
        auth={auth ?? { auth_enabled: false, authenticated: true }}
        view={view}
        notes={notes}
        folders={folders}
        folderIcons={folderIcons}
        tags={tags}
        selected={selected}
        indexStatus={indexStatus}
        healthCount={healthCount}
        inboxCount={inboxCount}
        templateCount={templates.length}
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
          noteTitle={note?.title}
          notePath={selected}
          favorite={note?.favorite}
          saveState={saveState}
          rightOpen={rightOpen}
          mobileNavOpen={mobileSidebar}
          sidebarHidden={!sidebarOpen}
          indexNeedsRebuild={!!indexStatus?.needs_rebuild}
          offline={offline}
          canBack={canGoBack}
          canForward={historyIndex < history.length - 1}
          onBack={goBack}
          onForward={goForward}
          onOpenSearch={() => openSearch("")}
          onToggleTheme={toggleTheme}
          onToggleRight={() => setRightOpen((v) => !v)}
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
          onToggleFavorite={
            view === "editor" && note
              ? () => {
                  void apiClient
                    .favoriteNote(note.path, !note.favorite)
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
              ref={(el) => {
                mainRef.current = el;
                mainScrollRef.current = el;
              }}
              className={cn("main-scroll", isPrimaryView && "has-tabbar", view === "search" && "no-scroll")}
            >
            {view === "home" && (
              <HomeView
                lang={lang}
                prefs={prefs}
                nickname={auth?.nickname || auth?.username || "mica"}
                notes={notes}
                tags={tags}
                inboxCount={inboxCount}
                audit={audit}
                activity={activity}
                onOpenNote={openNote}
                onOpenTag={openTagSearch}
                onNavigate={navigate}
                onCaptured={(item: InboxItem) => {
                  void refreshData();
                  if (prefs.captureOpen) openNote(item.path);
                }}
                onToast={toast}
                onNewNote={openNewNote}
              />
            )}
            {view === "editor" && (
              note ? (
                <EditorView
                  lang={lang}
                  prefs={prefs}
                  note={note}
                  allNotes={notes}
                  attachments={attachments}
                  onSaved={(updated) => {
                    setNote(updated);
                    void refreshData();
                  }}
                  onOpenNote={openNote}
                  onWiki={(target, embed) => void handleWiki(target, embed)}
                  onOpenTag={openTagSearch}
                  onToast={toast}
                  onOpenHistory={() => setHistoryPath(note.path)}
                  onReload={() => {
                    if (selected) {
                      void apiClient
                        .note(selected)
                        .then((detail) => {
                          setNote(detail);
                          toast(tr(lang, "已载入最新内容", "Loaded latest version"), "success");
                        })
                        .catch((err) => toast(err instanceof Error ? err.message : "Reload failed", "error"));
                    }
                  }}
                  onSaveStateChange={setSaveState}
                  onRegisterFlush={registerEditorFlush}
                />
              ) : (
                <EditorEmpty lang={lang} />
              )
            )}
            {view === "search" && (
              <SearchPage
                lang={lang}
                prefs={prefs}
                notes={notes}
                tags={tags}
                query={searchQuery}
                onQueryChange={setSearchQuery}
                scope={searchScope}
                onScopeChange={setSearchScope}
                autoFocus={searchAutoFocus}
                initialScroll={searchScrollRef.current}
                onScrollChange={(top) => {
                  searchScrollRef.current = top;
                }}
                onBack={goBack}
                onOpenNote={openNote}
                onNavigate={navigate}
                onNewNote={openNewNote}
                onReindex={() => void reindex()}
                onToggleTheme={() => toggleTheme(resolvedTheme === "dark" ? "light" : "dark")}
                onToggleSource={() => window.dispatchEvent(new Event("mica:toggle-source"))}
              />
            )}
            {view === "files" && (
              <FilesView
                lang={lang}
                prefs={prefs}
                notes={notes}
                folders={folders}
                folderIcons={folderIcons}
                templates={templates}
                selected={selected}
                currentDir={filesDir}
                onCurrentDirChange={drillDir}
                onOpenNote={openNote}
                onRefresh={() => void refreshData()}
                onOpenHistory={setHistoryPath}
                onToast={toast}
              />
            )}
            {view === "inbox" && (
              <InboxView
                lang={lang}
                prefs={prefs}
                onOpenNote={openNote}
                onRefresh={() => void refreshData()}
                onToast={toast}
              />
            )}
            {view === "trash" && (
              <TrashView lang={lang} prefs={prefs} onRefresh={() => void refreshData()} onToast={toast} />
            )}
            {view === "tags" && (
              <TagsView
                lang={lang}
                prefs={prefs}
                onOpenTag={openTagSearch}
                onRefresh={() => void refreshData()}
                onToast={toast}
              />
            )}
            {view === "health" && (
              <HealthView
                lang={lang}
                onOpenNote={openNote}
                onRefresh={() => void refreshData()}
                onToast={toast}
              />
            )}
            {view === "attachments" && (
              <AttachmentsView
                lang={lang}
                prefs={prefs}
                onOpenNote={openNote}
                onRefresh={() => void refreshData()}
                onToast={toast}
              />
            )}
            {view === "templates" && (
              <TemplatesView
                lang={lang}
                onOpenNote={openNote}
                onRefresh={() => void refreshData()}
                onToast={toast}
              />
            )}
            {view === "graph" && (
              <GraphView
                lang={lang}
                notes={notes}
                selected={selected}
                onOpenNote={openNote}
                onOpenTag={openTagSearch}
                onToast={toast}
              />
            )}
            {view === "settings" && (
              <SettingsView
                lang={lang}
                prefs={prefs}
                setPrefs={setPrefs}
                auth={auth ?? { auth_enabled: false, authenticated: true }}
                indexStatus={indexStatus}
                reindexing={reindexing}
                trashCount={trashCount}
                healthCount={healthCount}
                onReindex={() => void reindex()}
                onNavigate={navigate}
                onRefresh={() => void refreshData()}
                onLogout={() => void logout()}
                onToast={toast}
              />
            )}
            </main>
          </div>

          {view === "editor" && note && rightOpen && (
            <RightPanel
              lang={lang}
              note={note}
              attachments={attachments}
              onOpenNote={openNote}
              onOpenGraphPage={() => navigate("graph")}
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
        onReindex={() => void reindex()}
        onToggleTheme={() => toggleTheme(resolvedTheme === "dark" ? "light" : "dark")}
        onToggleSource={() => window.dispatchEvent(new Event("mica:toggle-source"))}
      />

      <Modal
        open={newNoteOpen}
        title={tr(lang, "新建笔记", "New note")}
        subtitle={
          newNoteFolder
            ? tr(lang, `位置：${newNoteFolder}`, `Location: ${newNoteFolder}`)
            : tr(lang, "放在库根目录", "Saved at the vault root")
        }
        onClose={() => setNewNoteOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setNewNoteOpen(false)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!newNoteTitle.trim()}
              onClick={() => {
                void apiClient
                  .createNote({
                    title: newNoteTitle.trim(),
                    folder: newNoteFolder || undefined,
                    template:
                      prefs.newNoteTemplatePicker && newNoteTemplate
                        ? newNoteTemplate
                        : undefined,
                  })
                  .then((created) => {
                    setNewNoteOpen(false);
                    void refreshData();
                    openNote(created.path);
                  })
                  .catch((err) => toast(err instanceof Error ? err.message : "Create failed", "error"));
              }}
            >
              {tr(lang, "创建", "Create")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "标题", "Title")}</label>
        <Input
          className="setting-input"
          value={newNoteTitle}
          onChange={(e) => setNewNoteTitle(e.target.value)}
          autoFocus
          placeholder={tr(lang, "例如：项目计划", "e.g. Project plan")}
        />
        {prefs.newNoteTemplatePicker && (
          <>
            <label className="field-label mt-3">{tr(lang, "模板（可选）", "Template (optional)")}</label>
            <SettingSelect
              value={newNoteTemplate}
              onChange={setNewNoteTemplate}
              options={[
                { value: "", label: tr(lang, "空白笔记", "Blank note") },
                ...templates.map((tpl) => ({
                  value: tpl.name,
                  label: tpl.description ? `${tpl.name} — ${tpl.description}` : tpl.name,
                })),
              ]}
            />
          </>
        )}
      </Modal>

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
                setSearchQuery("");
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
  );
}
