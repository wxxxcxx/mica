import type {
  AttachmentInfo,
  AuditReport,
  AuthMe,
  FolderInfo,
  HistoryCommit,
  HistoryRestoreReport,
  HistoryRevisionContent,
  HistoryStatus,
  InboxGroup,
  InboxItem,
  IndexStatus,
  LinkMentionReport,
  NoteDetail,
  NoteSummary,
  RepairReport,
  ResolvedConfig,
  SearchHit,
  TagMetadata,
  TagOpPlan,
  TagOpReport,
  TemplateDetail,
  TemplateInfo,
  TrashEntry,
  UnlinkedMention,
  VaultGraph,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

export function encodePath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) =>
      segment === "." || segment === ".."
        ? segment.replace(/\./g, "%2E")
        : encodeURIComponent(segment),
    )
    .join("/");
}

/** URL serving a vault asset; the one place the /api/asset route is
 *  spelled. `from` lets the backend resolve a bare filename near the
 *  note that embeds it. */
export function assetUrl(path: string, from?: string): string {
  const base = `/api/asset/${encodePath(path)}`;
  return from ? `${base}?from=${encodeURIComponent(from)}` : base;
}

/** Transport seam: tests inject a fake fetch; production uses the
 *  global fetch with same-origin credentials. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function createApiClient(
  fetchFn: FetchLike = (input, init) => fetch(input, init),
  onUnauthorized: () => void = () => unauthorizedHandler?.(),
) {
  async function api<T>(
    path: string,
    init?: RequestInit & { raw?: boolean },
  ): Promise<T> {
    const headers = new Headers(init?.headers);
    if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const response = await fetchFn(path, { ...init, headers, credentials: "same-origin" });
    if (response.status === 401 && !path.startsWith("/api/auth/")) {
      onUnauthorized();
    }
    if (!response.ok) {
      const text = (await response.text()).trim();
      let message = text || `Request failed (${response.status})`;
      try {
        const parsed = JSON.parse(text) as { message?: string; error?: string };
        message = parsed.message || parsed.error || message;
      } catch {
        // plain text error
      }
      throw new ApiError(response.status, message);
    }
    if (response.status === 204 || init?.raw) {
      return (await response.text()) as unknown as T;
    }
    const text = await response.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  return {
    me: (signal?: AbortSignal) => api<AuthMe>("/api/auth/me", { signal }),
    login: (username: string, password: string) =>
      api<AuthMe>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      }),
    logout: () => api<void>("/api/auth/logout", { method: "POST", raw: true }),
    notes: (params?: { tag?: string; favorite?: boolean; path_prefix?: string; sort?: string }, signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (params?.tag) qs.set("tag", params.tag);
      if (params?.favorite) qs.set("favorite", "true");
      if (params?.path_prefix) qs.set("path_prefix", params.path_prefix);
      if (params?.sort) qs.set("sort", params.sort);
      const query = qs.toString();
      return api<NoteSummary[]>(`/api/notes${query ? `?${query}` : ""}`, { signal });
    },
    favoriteNote: (path: string, favorite: boolean) =>
      api<NoteSummary>(`/api/notes/${encodePath(path)}/favorite`, {
        method: "POST",
        body: JSON.stringify({ favorite }),
      }),
    duplicateNote: (path: string, locale?: string) =>
      api<NoteSummary>(`/api/notes/${encodePath(path)}/duplicate`, {
        method: "POST",
        body: JSON.stringify(locale ? { locale } : {}),
      }),
    note: (path: string, signal?: AbortSignal) => api<NoteDetail>(`/api/note/${encodePath(path)}`, { signal }),
    createNote: (body: {
      title?: string;
      path?: string;
      folder?: string;
      tags?: string[];
      aliases?: string[];
      template?: string;
      clipboard?: string;
      body?: string;
      icon?: string;
      cover?: string;
    }) =>
      api<NoteSummary>("/api/notes", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    patchNote: (
      path: string,
      body: {
        frontmatter?: Record<string, unknown>;
        body?: string;
        content?: string;
        toggle_task?: { index: number; checked?: boolean | null };
        append?: string;
        expected_hash?: string;
      },
      options?: { keepalive?: boolean },
    ) =>
      api<NoteDetail>(`/api/note/${encodePath(path)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
        // Lets an in-flight autosave survive pagehide/unload. Callers
        // must keep the payload under the ~64KB keepalive quota.
        keepalive: options?.keepalive ?? false,
      }),
    /** Fire-and-forget autosave on pagehide: pre-serialised payload,
     *  keepalive so it survives unload. Caller swallows failures. */
    patchNoteKeepalive: (path: string, json: string) =>
      api<void>(`/api/note/${encodePath(path)}`, {
        method: "PATCH",
        body: json,
        keepalive: true,
        raw: true,
      }),
    deleteNote: (path: string) =>
      api<{ entry: TrashEntry }>(`/api/note/${encodePath(path)}`, { method: "DELETE" }),
    renameTitle: (path: string, title: string) =>
      api<NoteSummary>("/api/rename-title", {
        method: "POST",
        body: JSON.stringify({ path, title }),
      }),
    renamePath: (from: string, to: string) =>
      api<unknown>("/api/rename", {
        method: "POST",
        body: JSON.stringify({ from, to, dry_run: false }),
      }),
    move: (from: string, to: string) =>
      api<{ from: string; to: string; moved_notes?: { from: string; to: string }[] }>("/api/move", {
        method: "POST",
        body: JSON.stringify({ from, to, dry_run: false }),
      }),
    folderTree: (signal?: AbortSignal) => api<FolderInfo[]>("/api/folders/tree", { signal }),
    setFolderIcon: (path: string, icon: string | null) =>
      api<{ path: string; icon?: string | null }>("/api/folders/icon", {
        method: "PUT",
        body: JSON.stringify({ path, icon }),
      }),
    createFolder: (path: string) =>
      api<{ path: string }>("/api/folders", {
        method: "POST",
        body: JSON.stringify({ path }),
      }),
    deleteFolder: (path: string) =>
      api<{ entry: TrashEntry }>(`/api/folders/${encodePath(path)}`, { method: "DELETE" }),
    search: (q: string, options?: { tag?: string[]; limit?: number; signal?: AbortSignal }) => {
      const qs = new URLSearchParams({ q, limit: String(options?.limit ?? 30) });
      for (const tag of options?.tag ?? []) qs.append("tag", tag);
      return api<SearchHit[]>(`/api/search?${qs.toString()}`, { signal: options?.signal });
    },
    tagDetails: (signal?: AbortSignal) => api<TagMetadata[]>("/api/tags/details", { signal }),
    inbox: (archived = false, signal?: AbortSignal) =>
        api<InboxGroup[]>(`/api/inbox${archived ? "?archived=true" : ""}`, { signal }),
    archiveInbox: (id: string) =>
      api<{ from: string; to: string }>(`/api/inbox/${encodeURIComponent(id)}/archive`, {
        method: "POST",
      }),
    unarchiveInbox: (id: string) =>
      api<{ from: string; to: string }>(`/api/inbox/${encodeURIComponent(id)}/unarchive`, {
        method: "POST",
      }),
    capture: (body: { text: string; title?: string; tags?: string[] }) =>
      api<InboxItem>("/api/inbox", { method: "POST", body: JSON.stringify(body) }),
    promoteInbox: (id: string, body: { folder?: string; title?: string }) =>
      api<{ from: string; to: string; registered_alias: string }>(
        `/api/inbox/${encodeURIComponent(id)}/promote`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    templates: (signal?: AbortSignal) => api<TemplateInfo[]>("/api/templates", { signal }),
    template: (name: string, signal?: AbortSignal) =>
        api<TemplateDetail>(`/api/templates/${encodePath(name)}`, { signal }),
    createTemplate: (body: { name: string; content?: string; description?: string }) =>
      api<TemplateInfo>("/api/templates/new", { method: "POST", body: JSON.stringify(body) }),
    updateTemplate: (name: string, body: { content: string; description?: string }) =>
      api<TemplateDetail>(`/api/templates/${encodePath(name)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    copyTemplate: (from: string, name: string) =>
      api<TemplateInfo>("/api/templates/copy", {
        method: "POST",
        body: JSON.stringify({ from, name }),
      }),
    deleteTemplate: (name: string) =>
      api<{ entry: TrashEntry }>(`/api/templates/${encodePath(name)}`, { method: "DELETE" }),
    saveTemplate: (fromNote: string, name: string) =>
      api<TemplateInfo>("/api/templates", {
        method: "POST",
        body: JSON.stringify({ from_note: fromNote, name }),
      }),
    trash: (signal?: AbortSignal) => api<TrashEntry[]>("/api/trash", { signal }),
    restoreTrash: (id: string) =>
      api<unknown>(`/api/trash/${encodeURIComponent(id)}/restore`, { method: "POST" }),
    purgeTrash: (id: string) =>
      api<TrashEntry>(`/api/trash/${encodeURIComponent(id)}`, { method: "DELETE" }),
    emptyTrash: () => api<unknown>("/api/trash/empty", { method: "POST" }),
    attachments: (signal?: AbortSignal) => api<AttachmentInfo[]>("/api/attachments", { signal }),
    uploadAttachments: (files: File[]) => {
      const form = new FormData();
      for (const file of files) form.append("file", file, file.name);
      return api<{ path: string; files?: { path: string }[] }>("/api/attachments", {
        method: "POST",
        body: form,
      });
    },
    deleteAttachment: (path: string, force = false) =>
      api<{ path: string; deleted: boolean }>(
        `/api/attachments/${encodePath(path)}${force ? "?force=true" : ""}`,
        { method: "DELETE" },
      ),
    cleanupAttachments: (confirm = true) =>
      api<{ removed: string[]; removed_count: number; freed_bytes: number }>(
        `/api/attachments/cleanup-orphans?confirm=${confirm}`,
        { method: "POST" },
      ),
    indexStatus: (signal?: AbortSignal) => api<IndexStatus>("/api/index", { signal }),
    reindex: () => api<unknown>("/api/reindex", { method: "POST" }),
    config: (signal?: AbortSignal) => api<ResolvedConfig>("/api/config", { signal }),
    patchConfig: (patch: Record<string, unknown>) =>
      api<ResolvedConfig>("/api/config", { method: "PUT", body: JSON.stringify(patch) }),

    renameTag: (from: string, to: string, dryRun = false) =>
      api<TagOpPlan | TagOpReport>("/api/tags/rename", {
        method: "POST",
        body: JSON.stringify({ from, to, dry_run: dryRun }),
      }),
    mergeTags: (sources: string[], target: string, dryRun = false) =>
      api<TagOpPlan | TagOpReport>("/api/tags/merge", {
        method: "POST",
        body: JSON.stringify({ sources, target, dry_run: dryRun }),
      }),
    deleteTag: (tag: string, dryRun = false) =>
      api<TagOpPlan | TagOpReport>(`/api/tags/${encodePath(tag)}?dry_run=${dryRun}`, {
        method: "DELETE",
      }),
    historyStatus: (signal?: AbortSignal) => api<HistoryStatus>("/api/history/status", { signal }),
    historyInit: () => api<HistoryStatus>("/api/history/init", { method: "POST" }),
    noteHistory: (path: string, limit = 50, signal?: AbortSignal) =>
        api<HistoryCommit[]>(`/api/history/note/${encodePath(path)}?limit=${limit}`, { signal }),
    noteRevision: (path: string, rev: string, signal?: AbortSignal) =>
        api<HistoryRevisionContent>(`/api/history/rev/${encodeURIComponent(rev)}/${encodePath(path)}`, { signal }),
    restoreRevision: (path: string, rev: string) =>
      api<HistoryRestoreReport>(`/api/history/restore/${encodeURIComponent(rev)}/${encodePath(path)}`, {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      }),
    mentions: (path: string, signal?: AbortSignal) =>
        api<UnlinkedMention[]>(`/api/mentions/${encodePath(path)}`, { signal }),
    linkMention: (path: string, sourceId: string, span: { start: number; end: number }) =>
      api<LinkMentionReport>(`/api/mentions/link/${encodePath(path)}`, {
        method: "POST",
        body: JSON.stringify({ source_id: sourceId, span }),
      }),
    audit: (signal?: AbortSignal) => api<AuditReport>("/api/audit", { signal }),
    repairAudit: (issueId: string, action: string, expectedHash?: string) =>
      api<RepairReport>("/api/audit/repair", {
        method: "POST",
        body: JSON.stringify({
          issue_id: issueId,
          action,
          ...(expectedHash ? { expected_hash: expectedHash } : {}),
        }),
      }),
    graph: (options: {
      scope?: "local" | "global";
      center?: string;
      depth?: number;
      limit?: number;
      signal?: AbortSignal;
    }) => {
      const qs = new URLSearchParams();
      if (options.scope) qs.set("scope", options.scope);
      if (options.center) qs.set("center", options.center);
      if (options.scope !== "global" && options.center) qs.set("depth", String(options.depth ?? 2));
      if (options.limit) qs.set("limit", String(options.limit));
      const query = qs.toString();
      return api<VaultGraph>(`/api/graph${query ? `?${query}` : ""}`, { signal: options.signal });
    },
      assetUrl,
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Production client: global fetch, global unauthorized handler. */
export const apiClient = createApiClient();
