import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileText, Hash, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type NoteSummary = {
  path: string;
  title: string;
  tags: string[];
  dates: string[];
  links: string[];
  created?: string | null;
  updated?: string | null;
  aliases?: string[];
};

type NoteDetail = NoteSummary & {
  content: string;
  backlinks: string[];
  outgoing_links?: unknown[];
  headings?: unknown[];
  tasks?: unknown[];
};

type SearchHit = {
  path: string;
  title: string;
  tags: string[];
  score: number;
  snippet: string | null;
};

type ListItem = {
  path: string;
  title: string;
  snippet: string | null;
};

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export default function App() {
  const [items, setItems] = useState<ListItem[]>([]);
  const [tags, setTags] = useState<[string, number][]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [reindexState, setReindexState] = useState<{
    pending: boolean;
    error: string | null;
  }>({ pending: false, error: null });
  const trimmed = query.trim();

  function bumpRefresh() {
    setRefreshTick((tick) => tick + 1);
  }

  async function runReindex() {
    setReindexState({ pending: true, error: null });
    try {
      const response = await fetch("/api/reindex", { method: "POST" });
      if (!response.ok) {
        const body = (await response.text()).trim();
        const message = body || `HTTP ${response.status}`;
        throw new Error(message.length > 200 ? `${message.slice(0, 200)}…` : message);
      }
      bumpRefresh();
      setReindexState({ pending: false, error: null });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Reindex failed";
      setReindexState({ pending: false, error: message });
    }
  }

  useEffect(() => {
    const refresh = () => bumpRefresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getJson<Record<string, number>>("/api/tags").then((d) => {
      if (cancelled || !d) return;
      const entries = Object.entries(d).sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      );
      setTags(entries);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(
      async () => {
        if (!trimmed) {
          const params = new URLSearchParams();
          if (tag) params.set("tag", tag);
          const qs = params.toString();
          const d = await getJson<NoteSummary[]>(`/api/notes${qs ? `?${qs}` : ""}`);
          if (cancelled || !d) return;
          setItems(d.map((n) => ({ path: n.path, title: n.title, snippet: null })));
          setSelected((cur) =>
            cur && d.some((n) => n.path === cur) ? cur : (d[0]?.path ?? null),
          );
        } else {
          const params = new URLSearchParams({ q: trimmed, limit: "50" });
          if (tag) params.set("tag", tag);
          const d = await getJson<SearchHit[]>(`/api/search?${params.toString()}`);
          if (cancelled || !d) return;
          setItems(
            d.map((h) => ({ path: h.path, title: h.title, snippet: h.snippet })),
          );
          setSelected((cur) =>
            cur && d.some((h) => h.path === cur) ? cur : (d[0]?.path ?? null),
          );
        }
      },
      trimmed ? 200 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmed, tag, refreshTick]);

  useEffect(() => {
    setDetail(null);
  }, [selected]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const url = `/api/note/${selected.split("/").map(encodeURIComponent).join("/")}`;
    void getJson<NoteDetail>(url).then((d) => {
      if (cancelled) return;
      setDetail(d);
      if (!d) setSelected((cur) => (cur === selected ? null : cur));
    });
    return () => {
      cancelled = true;
    };
  }, [selected, refreshTick]);

  return (
    <div className="flex h-screen bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      {/* Sidebar */}
      <aside className="flex w-72 shrink-0 flex-col border-r border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2 px-3 py-3">
          <span className="text-lg font-semibold tracking-tight">Mica</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void runReindex()}
            disabled={reindexState.pending}
            title="Rebuild the in-memory index from disk"
          >
            <RefreshCw
              className={cn("size-3.5", reindexState.pending && "animate-spin")}
            />
            {reindexState.pending ? "Reindexing…" : "Reindex"}
          </Button>
        </div>
        {reindexState.error && (
          <p className="break-words px-3 pb-2 text-xs text-red-600 dark:text-red-400">
            {reindexState.error}
          </p>
        )}
        <div className="px-3 pb-2">
          <div className="flex items-center gap-2 rounded-md border border-neutral-200 px-2 dark:border-neutral-800">
            <Search className="size-4 text-neutral-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search notes…"
              className="h-8 w-full bg-transparent text-sm outline-none"
            />
          </div>
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1 px-3 pb-2">
            {tags.map(([t, count]) => (
              <button
                key={t}
                onClick={() => setTag(tag === t ? null : t)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
                  tag === t
                    ? "border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900"
                    : "border-neutral-200 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800",
                )}
              >
                <Hash className="size-3" />
                {t}
                <span className="opacity-60">{count}</span>
              </button>
            ))}
          </div>
        )}
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {items.map((n) => (
            <button
              key={n.path}
              onClick={() => setSelected(n.path)}
              className={cn(
                "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                selected === n.path
                  ? "bg-neutral-100 dark:bg-neutral-800"
                  : "hover:bg-neutral-50 dark:hover:bg-neutral-900",
              )}
            >
              <FileText className="mt-0.5 size-4 shrink-0 text-neutral-400" />
              <span className="min-w-0">
                <span className="block truncate">{n.title || n.path}</span>
                {n.snippet && (
                  <span className="mt-0.5 line-clamp-2 block text-xs text-neutral-400">
                    {n.snippet}
                  </span>
                )}
              </span>
            </button>
          ))}
          {items.length === 0 && (
            <p className="px-2 py-4 text-sm text-neutral-400">No notes</p>
          )}
        </nav>
      </aside>

      {/* Main */}
      <main className="min-w-0 flex-1 overflow-y-auto">
        {detail ? (
          <article className="mx-auto max-w-3xl px-8 py-8">
            <header className="mb-6">
              <h1 className="text-2xl font-semibold">{detail.title || detail.path}</h1>
              <p className="mt-1 text-xs text-neutral-400">{detail.path}</p>
              {detail.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1">
                  {detail.tags.map((t) => (
                    <span
                      key={t}
                      className="rounded-full border border-neutral-200 px-2 py-0.5 text-xs text-neutral-500 dark:border-neutral-800"
                    >
                      #{t}
                    </span>
                  ))}
                </div>
              )}
            </header>
            <div className="prose prose-neutral max-w-none dark:prose-invert">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{detail.content}</ReactMarkdown>
            </div>
            {detail.backlinks.length > 0 && (
              <section className="mt-10 border-t border-neutral-200 pt-4 dark:border-neutral-800">
                <h2 className="mb-2 text-sm font-medium text-neutral-500">Backlinks</h2>
                <ul className="space-y-1">
                  {detail.backlinks.map((b) => (
                    <li key={b}>
                      <Button variant="ghost" size="sm" onClick={() => setSelected(b)}>
                        {b}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </article>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-neutral-400">
            {selected ? "Loading…" : "Select a note"}
          </div>
        )}
      </main>
    </div>
  );
}
