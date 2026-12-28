import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// Skeleton placeholders for data surfaces, built from the official
// shadcn Skeleton (ui/skeleton). Each layout reuses the real surface's
// container classes and mirrors its rows/cards so content landing does
// not shift the page. Callers gate on "loading with nothing to show
// yet": a refresh that still has data keeps the old content instead
// (stale-while-revalidate), and errors/empty states render as before
// once loading settles.
//
// Anti-flash: skeletons only appear after the load has been pending
// for SKELETON_DELAY_MS, so fast loads go straight to content (or keep
// the previous surface) without a skeleton blink.

export const SKELETON_DELAY_MS = 180;

export function useDelayedSkeleton(active: boolean, delay = SKELETON_DELAY_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), delay);
    return () => window.clearTimeout(timer);
  }, [active, delay]);
  return active && shown;
}

/** Render children only once they have been pending past the delay;
 *  for small blocks whose parent cannot hold the hook (list items). */
export function DelayedSkeleton({ children }: { children: ReactNode }) {
  const shown = useDelayedSkeleton(true);
  return shown ? <>{children}</> : null;
}

function Shell({
  lang,
  className,
  style,
  pageWidth,
  children,
}: {
  lang: Lang;
  className?: string;
  style?: CSSProperties;
  pageWidth?: "narrow" | "standard" | "wide";
  children: ReactNode;
}) {
  return (
    <div
      className={className}
      data-page-width={pageWidth}
      style={style}
      role="status"
      aria-busy="true"
      aria-label={tr(lang, "加载中", "Loading")}
      data-skeleton="true"
    >
      <div aria-hidden="true" className="contents">
        {children}
      </div>
    </div>
  );
}

// One text-line bar. Widths vary per row so the block reads as prose,
// not as a striped rectangle.
function Bar({ w, h = 12, className }: { w: string; h?: number; className?: string }) {
  return <Skeleton className={className} style={{ width: w, height: h }} />;
}

const LINE_WIDTHS = ["92%", "78%", "86%", "64%", "88%", "72%", "95%", "58%"];

function Lines({ count, h = 12, gap = 9 }: { count: number; h?: number; gap?: number }) {
  return (
    <div className="flex flex-col" style={{ gap }}>
      {Array.from({ length: count }, (_, i) => (
        <Bar key={i} w={LINE_WIDTHS[i % LINE_WIDTHS.length]} h={h} />
      ))}
    </div>
  );
}

/** Home data area (stat cards, recent cards, activity); greeting and
 *  quick capture stay real above it. */
export function HomeDataSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang}>
      <div className="stat-grid">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="stat-card">
            <Skeleton className="size-[34px] shrink-0 rounded-[9px]" />
            <div className="flex min-w-0 flex-1 flex-col gap-[7px]">
              <Bar w="46%" h={18} />
              <Bar w="64%" h={10} />
            </div>
          </div>
        ))}
      </div>
      <div className="home-cols">
        <div>
          <h2 className="sec-h">
            <Bar w="96px" h={14} />
          </h2>
          <div className="card-grid">
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className="magic-card rounded-[11px] border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-sm)]"
              >
                <Skeleton className="mb-[9px] size-[22px] rounded-[6px]" />
                <Bar w={i % 2 ? "58%" : "72%"} h={14} />
                <div className="mt-[9px] w-full">
                  <Lines count={2} h={10} gap={7} />
                </div>
                <div className="mt-auto flex w-full items-center gap-[5px] pt-[10px]">
                  <Skeleton className="h-[18px] w-[52px] rounded-full" />
                  <Skeleton className="ml-auto h-[10px] w-[64px]" />
                </div>
              </div>
            ))}
          </div>
          <h2 className="sec-h mt-8">
            <Bar w="84px" h={14} />
          </h2>
          <div className="tag-cloud">
            {[64, 84, 52, 96, 58, 76].map((w, i) => (
              <Skeleton key={i} className="h-[26px] rounded-full" style={{ width: w }} />
            ))}
          </div>
        </div>
        <div>
          <h2 className="sec-h">
            <Bar w="72px" h={14} />
          </h2>
          <div className="activity-list">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="activity-item">
                <Skeleton className="mt-[2px] size-[8px] shrink-0 rounded-full" />
                <div className="flex min-w-0 flex-1 flex-col gap-[6px]">
                  <Bar w={LINE_WIDTHS[i % LINE_WIDTHS.length]} h={11} />
                  <Bar w="38%" h={9} />
                </div>
              </div>
            ))}
          </div>
          <div className="index-card mt-4">
            <Bar w="62%" h={13} />
            <Bar w="84%" h={10} className="mt-[8px]" />
          </div>
          <h2 className="sec-h mt-6">
            <Bar w="72px" h={14} />
          </h2>
          <div className="index-card health-card mt-3">
            <Bar w="48%" h={13} />
            <Bar w="88%" h={10} className="mt-[8px]" />
            <Bar w="76%" h={10} className="mt-[7px]" />
          </div>
        </div>
      </div>
    </Shell>
  );
}

/** Files rails (root only) plus the directory listing rows. */
export function FilesDataSkeleton({ lang, root }: { lang: Lang; root: boolean }) {
  return (
    <Shell lang={lang}>
      {root &&
        [0, 1].map((section) => (
          <div key={section}>
            <h2 className="files-sec-h">
              <Bar w="84px" h={14} />
            </h2>
            <div className="files-rail" style={{ overflowX: "hidden" }}>
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="rail-card">
                  <Skeleton className="size-[26px] rounded-[7px]" />
                  <Bar w="82%" h={13} />
                  <Bar w="56%" h={13} />
                  <Skeleton className="mt-auto h-[10px] w-[64%]" />
                </div>
              ))}
            </div>
          </div>
        ))}
      <div className="files-bar">
        <Bar w="120px" h={16} />
      </div>
      <div className="files-list">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="file-row" style={{ cursor: "default" }}>
            <Skeleton className="fr-tile" style={{ border: 0 }} />
            <span className="fr-main flex flex-col gap-[7px]">
              <Bar w={i % 2 ? "44%" : "62%"} h={14} />
              <Bar w="30%" h={10} />
            </span>
          </div>
        ))}
      </div>
    </Shell>
  );
}

/** Note editor: page icon, title, property rows, body lines, at the
 *  reader's configured page width. */
export function EditorSkeleton({
  lang,
  pageWidth,
}: {
  lang: Lang;
  pageWidth: "narrow" | "standard" | "wide";
}) {
  return (
    <div className="editor-view">
      <div className="editor-scroll">
        <Shell
          lang={lang}
          className="editor-page"
          pageWidth={pageWidth}
          style={{ maxWidth: pageWidth === "narrow" ? 680 : pageWidth === "wide" ? 920 : 780 }}
        >
          <div className="editor-head">
            <Skeleton className="page-icon" style={{ border: 0 }} />
            <div style={{ margin: "18px 0 6px" }}>
              <Bar w="min(420px, 72%)" h={38} className="rounded-[8px]" />
            </div>
          </div>
          {/* Phones collapse properties behind a toggle row. */}
          <Skeleton className="mt-[8px] h-[40px] w-full rounded-[9px] md:hidden" />
          <div className="props max-md:hidden">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="prop-row">
                <Bar w="72px" h={12} />
                <Bar w={i === 1 ? "180px" : "120px"} h={12} />
              </div>
            ))}
          </div>
          <div className="props-sep" />
          <div className="mt-[18px] flex flex-col gap-[26px]">
            <Lines count={4} h={13} gap={14} />
            <Lines count={4} h={13} gap={14} />
            <Lines count={6} h={13} gap={14} />
            <Lines count={3} h={13} gap={14} />
          </div>
          <div className="backlinks-inline">
            <Bar w="72px" h={11} />
            <div className="mt-[12px]">
              <Lines count={2} h={11} gap={10} />
            </div>
          </div>
        </Shell>
      </div>
    </div>
  );
}

export function InboxSkeleton({ lang }: { lang: Lang }) {
  // Mirrors the design-synced inbox list: day header, then horizontal
  // capture cards (icon tile, title/body/meta, actions on the right).
  return (
    <Shell lang={lang} className="mt-1">
      <div className="ib-day">
        <Bar w="92px" h={11} />
      </div>
      <div className="ib-list">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="ib-card" aria-hidden="true">
            <Skeleton className="size-9 shrink-0 rounded-[9px]" />
            <div className="min-w-0 flex-1">
              <Bar w="42%" h={14} />
              <div className="mt-2">
                <Lines count={2} h={12} gap={8} />
              </div>
              <div className="mt-2.5 flex gap-1.5">
                <Skeleton className="h-[18px] w-[150px] rounded-[5px]" />
                <Skeleton className="h-[18px] w-[76px] rounded-full" />
              </div>
            </div>
            <div className="flex shrink-0 gap-[5px] max-[767px]:w-full">
              <Skeleton className="h-8 w-[104px] rounded-md max-[767px]:flex-1" />
              <Skeleton className="h-8 w-[84px] rounded-md max-[767px]:flex-1" />
              <Skeleton className="size-8 rounded-md max-[767px]:size-10" />
            </div>
          </div>
        ))}
      </div>
    </Shell>
  );
}

function RowListSkeleton({
  lang,
  rowClass,
  listClass,
  rows = 5,
  lines = 3,
}: {
  lang: Lang;
  rowClass: string;
  listClass: string;
  rows?: number;
  lines?: number;
}) {
  return (
    <Shell lang={lang} className={listClass}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={rowClass}>
          <Skeleton className="trash-icon" style={{ border: 0 }} />
          <div className="flex min-w-0 flex-1 flex-col gap-[7px]">
            <Bar w={i % 2 ? "42%" : "58%"} h={13} />
            {lines > 1 && <Bar w="76%" h={10} />}
            {lines > 2 && <Bar w="34%" h={10} />}
          </div>
          <Skeleton className="h-[24px] w-[56px] shrink-0 rounded-[7px]" />
        </div>
      ))}
    </Shell>
  );
}

export function TrashSkeleton({ lang }: { lang: Lang }) {
  return <RowListSkeleton lang={lang} rowClass="trash-row" listClass="trash-list" rows={4} />;
}

export function AttachmentsSkeleton({ lang }: { lang: Lang }) {
  return (
    <RowListSkeleton lang={lang} rowClass="attachment-row" listClass="attachment-list" />
  );
}

export function HealthSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang}>
      <div className="stat-grid health-stats">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="stat-card">
            <Bar w="44px" h={18} />
            <Bar w="72%" h={10} className="mt-[6px]" />
          </div>
        ))}
      </div>
      {[0, 1, 2].map((section) => (
        <section key={section} className="health-section">
          <h2>
            <Bar w="96px" h={14} />
          </h2>
          <div className="health-list">
            {[0, 1].map((row) => (
              <div key={row} className="health-row">
                <Bar w="180px" h={12} />
                <Bar w="120px" h={10} />
                <span className="health-actions">
                  <Skeleton className="h-[24px] w-[72px] rounded-[7px]" />
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </Shell>
  );
}

export function TemplatesSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang} className="template-grid">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="template-card">
          <div className="template-card-head">
            <Skeleton className="template-icon" style={{ border: 0 }} />
            <div className="flex min-w-0 flex-1 flex-col gap-[6px]">
              <Bar w="56%" h={13} />
              <Bar w="78%" h={10} />
            </div>
          </div>
          <div className="template-sample">
            <Bar w="64%" h={13} />
            <Skeleton className="mt-[8px] h-[18px] w-[52px] rounded-full" />
            <div className="mt-[10px]">
              <Lines count={5} h={10} gap={7} />
            </div>
          </div>
          <div className="template-meta">
            <Bar w="72px" h={10} />
          </div>
          <div className="template-actions">
            <Skeleton className="h-[24px] w-[68px] rounded-[7px]" />
            <Skeleton className="h-[24px] w-[52px] rounded-[7px]" />
          </div>
        </div>
      ))}
    </Shell>
  );
}

/** Template body sample lines inside a card / preview pane. */
export function SampleLinesSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang}>
      <Lines count={3} h={10} gap={7} />
    </Shell>
  );
}

export function TagRowsSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang} className="tag-list">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="tag-row">
          <Skeleton className="size-[16px] shrink-0 rounded-[4px]" />
          <Bar w={i % 3 === 0 ? "150px" : "104px"} h={13} />
          <span className="ml-auto flex items-center gap-[10px]">
            <Bar w="64px" h={10} className="hidden sm:block" />
            <Skeleton className="h-[24px] w-[56px] rounded-[7px]" />
          </span>
        </div>
      ))}
    </Shell>
  );
}

export function SearchRowsSkeleton({ lang, rows = 5 }: { lang: Lang; rows?: number }) {
  return (
    <Shell lang={lang}>
      <section className="search-group">
        <div className="search-group-head">
          <Bar w="84px" h={11} />
        </div>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="search-row">
            <Skeleton className="search-row-icon" style={{ border: 0 }} />
            <span className="search-row-main gap-[7px]">
              <Bar w={i % 2 ? "46%" : "64%"} h={13} />
              <Bar w="78%" h={10} />
            </span>
          </div>
        ))}
      </section>
    </Shell>
  );
}

export function CommandRowsSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang} className="px-[9px] py-[6px]">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="cmd-item">
          <Skeleton className="size-[16px] shrink-0 rounded-[4px]" />
          <Bar w={i % 2 ? "42%" : "60%"} h={12} />
        </div>
      ))}
    </Shell>
  );
}

// Deterministic node ring for the graph canvas placeholder: dots and
// spokes at the same scale as real nodes, inside the real canvas box
// so the canvas never changes size when the graph lands.
const GRAPH_NODES = [
  [50, 46, 22], [30, 30, 16], [68, 28, 14], [78, 52, 16], [62, 72, 14],
  [38, 74, 16], [20, 56, 12], [46, 18, 12], [84, 36, 11], [16, 36, 11],
  [56, 86, 11], [30, 88, 10],
] as const;

export function GraphCanvasSkeleton({ lang, compact = false }: { lang: Lang; compact?: boolean }) {
  const nodes = compact ? GRAPH_NODES.slice(0, 8) : GRAPH_NODES;
  return (
    <Shell lang={lang} className="absolute inset-0">
      <svg className="h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {nodes.slice(1).map(([x, y], i) => (
          <line
            key={i}
            x1={nodes[0][0]}
            y1={nodes[0][1]}
            x2={x}
            y2={y}
            stroke="var(--border-strong)"
            strokeWidth={0.35}
            opacity={0.7}
          />
        ))}
      </svg>
      {nodes.map(([x, y, d], i) => (
        <Skeleton
          key={i}
          className="absolute rounded-full"
          style={{
            left: `calc(${x}% - ${d / 2}px)`,
            top: `calc(${y}% - ${d / 2}px)`,
            width: d,
            height: d,
          }}
        />
      ))}
    </Shell>
  );
}

/** Sidebar favorites / file tree / tag cloud while the vault loads. */
export function SidebarRowsSkeleton({ lang, rows = 5 }: { lang: Lang; rows?: number }) {
  return (
    <Shell lang={lang} className="flex flex-col gap-[3px] px-[10px] py-[4px]">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-[27px] items-center gap-[8px]">
          <Skeleton className="size-[15px] shrink-0 rounded-[4px]" />
          <Bar w={LINE_WIDTHS[(i + 2) % LINE_WIDTHS.length]} h={11} />
        </div>
      ))}
    </Shell>
  );
}

export function SidebarTagsSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang} className="sb-tag-cloud">
      {[64, 84, 52, 96, 58, 76].map((w, i) => (
        <Skeleton key={i} className="h-[24px] rounded-full" style={{ width: w }} />
      ))}
    </Shell>
  );
}

export function HistorySkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang}>
      <div className="history-columns">
        <div className="history-commits p-[10px]">
          <Lines count={6} h={11} gap={14} />
        </div>
        <div className="history-preview p-[14px]">
          <Bar w="52%" h={14} />
          <div className="mt-[16px]">
            <Lines count={8} h={11} gap={12} />
          </div>
        </div>
      </div>
    </Shell>
  );
}

export function PreviewLinesSkeleton({ lang }: { lang: Lang }) {
  return (
    <Shell lang={lang} className="py-[4px]">
      <Lines count={5} h={11} gap={11} />
    </Shell>
  );
}

/** Inline pill placeholder (status badges, counts). */
export function PillSkeleton({ className }: { className?: string }) {
  return <Skeleton aria-hidden="true" className={cn("h-[22px] w-[64px] rounded-full", className)} />;
}
