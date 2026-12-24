import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileText, Hash, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type NoteSummary = {
  path: string;
  title: string;
  tags: string[];
  dates: string[];
  links: string[];
};

type NoteDetail = NoteSummary & {
  content: string;
  backlinks: string[];
};

export default function App() {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [tag, setTag] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/notes")
      .then((r) => r.json())
      .then((d: NoteSummary[]) => {
        setNotes(d);
        if (d.length && !selected) setSelected(d[0].path);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selected) return;
    setDetail(null);
    fetch(`/api/note/${selected.split("/").map(encodeURIComponent).join("/")}`)
      .then((r) => r.json())
      .then(setDetail)
      .catch(() => {});
  }, [selected]);

  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of notes) for (const t of n.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [notes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter(
      (n) =>
        (!tag || n.tags.includes(tag)) &&
        (!q || n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)),
    );
  }, [notes, query, tag]);

  return (
    <div className="flex h-screen bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      {/* Sidebar */}
      <aside className="flex w-72 shrink-0 flex-col border-r border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center gap-2 px-3 py-3">
          <span className="text-lg font-semibold tracking-tight">Mica</span>
        </div>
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
          {filtered.map((n) => (
            <button
              key={n.path}
              onClick={() => setSelected(n.path)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                selected === n.path
                  ? "bg-neutral-100 dark:bg-neutral-800"
                  : "hover:bg-neutral-50 dark:hover:bg-neutral-900",
              )}
            >
              <FileText className="size-4 shrink-0 text-neutral-400" />
              <span className="truncate">{n.title || n.path}</span>
            </button>
          ))}
          {filtered.length === 0 && (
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
