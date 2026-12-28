import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { usePreferences } from "@/app/preferences";
import { cn } from "@/lib/utils";
import {
  cardGridClass,
  favItemClass,
  favListClass,
  homeColsClass,
  homeHealthCardClass,
  homeIndexCardClass,
  homeTagCloudClass,
  magicCardClass,
  secHClass,
  statCardClass,
  statGridClass,
} from "@/lib/homeEditorClasses";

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
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const { prefs, t } = usePreferences();
  return (
    <div
      className={className}
      data-page-width={prefs.pageWidth}
      style={style}
      role="status"
      aria-busy="true"
      aria-label={t("加载中", "Loading")}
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

/** Home data area (stat cards, recent cards, favorites); greeting and
 *  quick capture stay real above it. */
export function HomeDataSkeleton() {
  return (
    <Shell>
      <div className={statGridClass}>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className={statCardClass}>
            <Bar w="46%" h={24} />
            <div className="mt-[7px]">
              <Bar w="64%" h={10} />
            </div>
          </div>
        ))}
      </div>
      <div className={homeColsClass}>
        <div>
          <h2 className={secHClass}>
            <Bar w="96px" h={14} />
          </h2>
          <div className={cardGridClass}>
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className={cn(magicCardClass, "rounded-[13px] border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-sm)]")}
              >
                <Skeleton className="mb-[11px] size-[26px] rounded-[6px]" />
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
          <h2 className={cn(secHClass, "sec-h-tags mt-[30px]")}>
            <Bar w="84px" h={14} />
          </h2>
          <div className={cn("tag-cloud flex flex-wrap gap-1 px-1.5 pt-0.5 pb-1.5", homeTagCloudClass)}>
            {[64, 84, 52, 96, 58, 76].map((w, i) => (
              <Skeleton key={i} className="h-[26px] rounded-full" style={{ width: w }} />
            ))}
          </div>
        </div>
        <div>
          <h2 className={secHClass}>
            <Bar w="72px" h={14} />
          </h2>
          <div className={favListClass}>
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className={favItemClass}>
                <Skeleton className="size-[28px] shrink-0 rounded-[8px]" />
                <div className="flex min-w-0 flex-1 flex-col gap-[6px]">
                  <Bar w={LINE_WIDTHS[i % LINE_WIDTHS.length]} h={11} />
                  <Bar w="38%" h={9} />
                </div>
              </div>
            ))}
          </div>
          <div className={cn("index-card home-index-card mx-0.5 my-1.5 flex w-full flex-col gap-1.5 rounded-[9px] border border-[color:var(--border)] bg-card px-2.5 py-[9px] text-left text-xs shadow-[var(--shadow-sm)]", homeIndexCardClass)}>
            <Bar w="62%" h={13} />
            <Bar w="84%" h={10} className="mt-[8px]" />
          </div>
          <div className={cn("index-card health-card home-health-card mx-0.5 my-1.5 flex w-full flex-col gap-1.5 rounded-[9px] border border-[color:var(--border)] bg-card px-2.5 py-[9px] text-left text-xs shadow-[var(--shadow-sm)]", homeHealthCardClass)}>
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
export function FilesDataSkeleton({ root }: { root: boolean }) {
  return (
    <Shell>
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

export function InboxSkeleton() {
  // Mirrors the design-synced inbox list: day header, then horizontal
  // capture cards (icon tile, title/body/meta, actions on the right).
  // Day/list/card utilities duplicate InboxView's (importing them
  // from the page would cycle: the page imports this skeleton).
  return (
    <Shell className="mt-1">
      <div className="mt-5 mb-0.5 flex items-center gap-[9px] text-[12.5px] font-[650] text-muted-foreground after:h-px after:flex-1 after:bg-[var(--border)] after:content-['']">
        <Bar w="92px" h={11} />
      </div>
      <div className="mt-2.5 flex flex-col gap-2.5">
        {Array.from({ length: 3 }, (_, i) => (
          <div
            key={i}
            className="flex items-start gap-[13px] rounded-xl border border-[var(--border)] bg-card px-4 py-[15px] shadow-[var(--shadow-sm)] animate-[act-in_.5s_cubic-bezier(0.22,0.61,0.36,1)_both] [animation-delay:calc(var(--i,0)*45ms)] max-[767px]:flex-wrap max-[767px]:p-3.5"
            aria-hidden="true"
          >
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
  rowClass,
  listClass,
  rows = 5,
  lines = 3,
}: {
  rowClass: string;
  listClass: string;
  rows?: number;
  lines?: number;
}) {
  return (
    <Shell className={listClass}>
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

export function TrashSkeleton() {
  return <RowListSkeleton rowClass="trash-row" listClass="trash-list" rows={4} />;
}

export function AttachmentsSkeleton() {
  return (
    <RowListSkeleton rowClass="attachment-row" listClass="attachment-list" />
  );
}

export function HealthSkeleton() {
  return (
    <Shell>
      <div className={cn(statGridClass, "health-stats")}>
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className={statCardClass}>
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

export function TemplatesSkeleton() {
  return (
    <Shell className="template-grid">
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
export function SampleLinesSkeleton() {
  return (
    <Shell>
      <Lines count={3} h={10} gap={7} />
    </Shell>
  );
}

export function TagRowsSkeleton() {
  return (
    <Shell className="tag-list">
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

export function SearchRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <Shell>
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

export function CommandRowsSkeleton() {
  return (
    <Shell className="px-[9px] py-[6px]">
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

export function GraphCanvasSkeleton({ compact = false }: { compact?: boolean }) {
  const nodes = compact ? GRAPH_NODES.slice(0, 8) : GRAPH_NODES;
  return (
    <Shell className="absolute inset-0">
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
export function SidebarRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <Shell className="flex flex-col gap-[3px] px-[10px] py-[4px]">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-[27px] items-center gap-[8px]">
          <Skeleton className="size-[15px] shrink-0 rounded-[4px]" />
          <Bar w={LINE_WIDTHS[(i + 2) % LINE_WIDTHS.length]} h={11} />
        </div>
      ))}
    </Shell>
  );
}

export function SidebarTagsSkeleton() {
  return (
    <Shell className="sb-tag-cloud flex flex-wrap gap-1 px-1.5 pt-0.5 pb-1.5">
      {[64, 84, 52, 96, 58, 76].map((w, i) => (
        <Skeleton key={i} className="h-[24px] rounded-full" style={{ width: w }} />
      ))}
    </Shell>
  );
}

export function HistorySkeleton() {
  return (
    <Shell>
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

export function PreviewLinesSkeleton() {
  return (
    <Shell className="py-[4px]">
      <Lines count={5} h={11} gap={11} />
    </Shell>
  );
}

/** Inline pill placeholder (status badges, counts). */
export function PillSkeleton({ className }: { className?: string }) {
  return <Skeleton aria-hidden="true" className={cn("h-[22px] w-[64px] rounded-full", className)} />;
}
