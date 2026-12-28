// Vault data: auth bootstrap, selected note loading, index polling,
// reindex, wikilink resolution, and logout. The vault-wide
// collections themselves live in the vault store (lib/vaultStore);
// this hook is its React adapter plus the auth/note orchestration.
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { useNavigate } from "@tanstack/react-router";
import { apiClient, ApiError, assetUrl, setUnauthorizedHandler } from "@/lib/api";
import type { AuthMe, NoteDetail } from "@/lib/types";
import {
  createVaultStore,
  VAULT_COLLECTIONS,
  type VaultCollection,
  type VaultStore,
} from "@/lib/vaultStore";
import { tr, type Lang } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { healthIssueCount } from "@/lib/health";
import { LAST_NOTE_KEY } from "./useRouteState";

export type UseVaultDataOptions = {
  editorSelected: string | null;
  selected: string | null;
  editorSelectedRef: { current: string | null };
  initialPathname: string;
  startup: Prefs["startup"];
  navigateToRoute: ReturnType<typeof useNavigate>;
  setLastSelected: Dispatch<SetStateAction<string | null>>;
  setLastFilesDir: Dispatch<SetStateAction<string | null>>;
  lang: Lang;
  toast: (text: string, tone?: "info" | "error" | "success") => void;
  openNote: (path: string) => void;
  flushEditor: () => Promise<boolean>;
};

export function useVaultData(options: UseVaultDataOptions, injectedStore?: VaultStore) {
  const {
    editorSelected,
    selected,
    editorSelectedRef,
    initialPathname,
    startup,
    navigateToRoute,
    setLastSelected,
    setLastFilesDir,
    lang,
    toast,
    openNote,
    flushEditor,
  } = options;
  const [auth, setAuth] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  // One store per layout mount; injectable so tests can drive the
  // hook with a fake adapter instead of the api singleton.
  const [store] = useState(() => injectedStore ?? createVaultStore());
  const vault = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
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
  const [reindexing, setReindexing] = useState(false);
  const notes = vault.notes.data;
  const attachments = vault.attachments.data;
  const folders = useMemo(() => vault.folders.data.map((folder) => folder.path), [vault.folders.data]);
  const folderIcons = useMemo(
    () =>
      Object.fromEntries(
        vault.folders.data
          .filter((folder) => folder.icon)
          .map((folder) => [folder.path, folder.icon as string]),
      ),
    [vault.folders.data],
  );
  const collectionReady = useMemo(
    () =>
      Object.fromEntries(VAULT_COLLECTIONS.map((name) => [name, vault[name].ready])) as Record<
        VaultCollection,
        boolean
      >,
    [vault],
  );
  const collectionError = useMemo(
    () =>
      Object.fromEntries(VAULT_COLLECTIONS.map((name) => [name, vault[name].error])) as Record<
        VaultCollection,
        Error | null
      >,
    [vault],
  );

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
        if (initialPathname === "/" && startup === "inbox") {
          void navigateToRoute({ to: "/inbox", replace: true });
        } else if (initialPathname === "/" && startup === "last") {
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
        }
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshData = useCallback(
    (scope?: readonly VaultCollection[]) => store.refresh(scope),
    [store],
  );
  const invalidateData = useCallback(
    (scope?: readonly VaultCollection[]) => store.invalidate(scope),
    [store],
  );

  useEffect(() => {
    if (!auth || (auth.auth_enabled && !auth.authenticated)) return;
    void refreshData();
  }, [auth, refreshData]);

  useEffect(() => {
    if (!auth || (auth.auth_enabled && !auth.authenticated)) return;
    const timer = window.setInterval(() => {
      void store.refresh(["index"]).then(() => {
        const entry = store.snapshot().index;
        if (!entry.error && entry.data && !entry.data.rebuilding && reindexing) {
          setReindexing(false);
        }
      });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [auth, reindexing, store]);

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

  const healthCount = useMemo(() => healthIssueCount(vault.audit.data), [vault.audit.data]);

  const reindex = useCallback(async () => {
    if (reindexing) return;
    setReindexing(true);
    try {
      await apiClient.reindex();
      await invalidateData();
      toast(tr(lang, "索引已重建", "Index rebuilt"), "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Rebuild failed", "error");
    } finally {
      setReindexing(false);
    }
  }, [invalidateData, lang, reindexing, toast]);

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
        window.open(assetUrl(path), "_blank", "noopener,noreferrer");
        return;
      }
      try {
        const created = await apiClient.createNote({ title: target });
        await invalidateData();
        openNote(created.path);
        toast(tr(lang, "已创建链接笔记", "Linked note created"), "success");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Create failed", "error");
      }
    },
    [attachments, invalidateData, lang, notes, openNote, toast],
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

  return {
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
    tags: vault.tags.data,
    attachments,
    templates: vault.templates.data,
    indexStatus: vault.index.data,
    audit: vault.audit.data,
    inboxCount: vault.inbox.data.reduce((sum, group) => sum + group.items.length, 0),
    trashCount: vault.trash.data.length,
    reindexing,
    offline: vault.offline,
    refreshData,
    invalidateData,
    reloadSelectedNote,
    healthCount,
    reindex,
    handleWiki,
    logout,
  };
}
