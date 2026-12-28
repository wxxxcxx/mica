// Vault data: auth bootstrap, the vault-wide collections, selected
// note loading, index polling, reindex, wikilink resolution, and
// logout. Extracted verbatim from the app layout, in the original
// effect order.
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { useNavigate } from "@tanstack/react-router";
import { apiClient, ApiError, encodePath, setUnauthorizedHandler } from "@/lib/api";
import type {
  AttachmentInfo,
  AuditReport,
  AuthMe,
  IndexStatus,
  NoteDetail,
  NoteSummary,
  TagMetadata,
  TemplateInfo,
} from "@/lib/types";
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

export function useVaultData(options: UseVaultDataOptions) {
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
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([]);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [audit, setAudit] = useState<AuditReport | null>(null);
  const [inboxCount, setInboxCount] = useState(0);
  const [trashCount, setTrashCount] = useState(0);
  const [reindexing, setReindexing] = useState(false);
  const [offline, setOffline] = useState(false);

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
      const [notesRes, folderTreeRes, tagsRes, attachmentsRes, indexRes, auditRes, inboxRes, templatesRes, trashRes] =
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

  return {
    auth,
    setAuth,
    authLoading,
    setAuthLoading,
    dataReady,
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
    reloadSelectedNote,
    healthCount,
    reindex,
    handleWiki,
    logout,
  };
}
