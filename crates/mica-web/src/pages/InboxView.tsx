import { useVaultContext, useNavigationContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Archive, ArchiveRestore, Clock, Trash2 } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { InboxGroup, InboxItem } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatCaptureTime, formatInboxDay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { Confetti, type ConfettiRef } from "@/components/ui/confetti";
import { InboxSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { CaptureBar } from "@/components/CaptureBar";
import "./InboxView.scss";
import { Button } from "@/components/ui/button";

// Inbox page, synced to docs/design/ui-design.html (utility view):
// 880px column, capture card, naming-rule strip, day groups and
// horizontal capture cards. Archive is fully implemented, so the
// design's stale "coming soon" badge is omitted and an
// Active/Archived switch (absent from the design) is kept so archived
// captures stay reachable.
export function InboxView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const { lang, prefs } = usePreferences();
  const onOpenNote = navigation.openNote;
  const onRefresh = () => void vault.invalidateData();
  const onToast = useToast();
  const [groups, setGroups] = useState<InboxGroup[]>([]);
  const [archivedView, setArchivedView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const showSkeleton = useDelayedSkeleton(loading && groups.length === 0);
  const emptyRef = useRef<HTMLDivElement>(null);
  const confettiRef = useRef<ConfettiRef>(null);
  const prevTotalRef = useRef<number | null>(null);
  // Armed only by archive/delete: converting the last capture to a
  // note must not celebrate (design: 转成笔记不撒，避免打断阅读).
  const confettiArmedRef = useRef(false);

  // Confetti once when archiving/deleting empties the inbox, never on
  // an initially empty load and never after a conversion.
  useEffect(() => {
    if (loading) return;
    if (archivedView) {
      prevTotalRef.current = null;
      confettiArmedRef.current = false;
      return;
    }
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    if (confettiArmedRef.current && prevTotalRef.current !== null && prevTotalRef.current > 0 && total === 0) {
      const rect = emptyRef.current?.getBoundingClientRect();
      void confettiRef.current?.fire({
        particleCount: 90,
        spread: 75,
        startVelocity: 38,
        // ~1.5s at 60fps, per design.
        ticks: 90,
        // Brand four: violet / teal / amber / green.
        colors: ["#7c5cff", "#0ea5b7", "#f59e0b", "#0f9d7a"],
        disableForReducedMotion: true,
        origin: rect
          ? {
              x: (rect.left + rect.width / 2) / window.innerWidth,
              y: (rect.top + Math.min(90, rect.height / 2)) / window.innerHeight,
            }
          : { x: 0.5, y: 0.33 },
      });
    }
    // One shot: disarm after every settled load so a later conversion
    // of the last item cannot inherit an earlier archive's arm.
    confettiArmedRef.current = false;
    prevTotalRef.current = total;
  }, [groups, loading, archivedView]);

  const load = (archived = archivedView) => {
    setLoading(true);
    void apiClient
      .inbox(archived)
      .then(setGroups)
      .catch((err) => onToast(errorMessage(err, "Inbox unavailable"), "error"))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load(archivedView);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archivedView]);

  async function capture(value: string) {
    try {
      const item = await apiClient.capture({ text: value });
      onRefresh();
      onToast(tr(lang, "已加入收件箱", "Added to inbox"), "success");
      // Design: with "open after capture" on, keep writing in the
      // capture itself (still in the inbox folder); off stays here.
      if (prefs.captureOpen) onOpenNote(item.path);
      else load();
    } catch (err) {
      onToast(errorMessage(err, "Capture failed"), "error");
      throw err;
    }
  }

  // Design converts in one click: the note moves out of the inbox
  // folder keeping its timestamp filename (registered as an alias by
  // the backend) and opens for tagging/linking.
  async function convert(item: InboxItem) {
    setBusyId(item.id);
    try {
      const report = await apiClient.promoteInbox(item.id, {});
      onRefresh();
      onToast(tr(lang, "已转成笔记", "Converted to note"), "success");
      onOpenNote(report.to);
    } catch (err) {
      onToast(errorMessage(err, "Convert failed"), "error");
      setBusyId(null);
    }
  }

  async function archive(item: InboxItem) {
    setBusyId(item.id);
    try {
      await apiClient.archiveInbox(item.id);
      confettiArmedRef.current = true;
      load(false);
      onRefresh();
      onToast(tr(lang, "已归档", "Archived"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Archive failed"), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function unarchive(item: InboxItem) {
    setBusyId(item.id);
    try {
      await apiClient.unarchiveInbox(item.id);
      load(true);
      onRefresh();
      onToast(tr(lang, "已移回收件箱", "Moved back to inbox"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Unarchive failed"), "error");
    } finally {
      setBusyId(null);
    }
  }

  // Design deletes immediately; the item lands in the trash, so it
  // stays recoverable without a confirmation step.
  async function remove(item: InboxItem) {
    setBusyId(item.id);
    try {
      await apiClient.deleteNote(item.path);
      confettiArmedRef.current = true;
      load();
      onRefresh();
      onToast(tr(lang, "已删除这条", "Deleted"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Delete failed"), "error");
    } finally {
      setBusyId(null);
    }
  }

  let itemIndex = 0;

  return (
    // Migrated from InboxView.scss. The shared .utility class is
    // dropped on purpose: its unlayered max-width/padding would beat
    // these layered utilities, so its margin is replicated here along
    // with the two effects other partials keyed off .utility — the
    // page-enter blur-fade (_motion-details) and the mobile tab-bar
    // bottom clearance (_additions).
    <div className="mx-auto max-w-[880px] px-7 pt-[42px] pb-[72px] animate-[blur-fade_.36s_var(--ease-out)_backwards] max-[1024px]:pt-9 max-[1024px]:pb-16 max-[767px]:px-4 max-[767px]:pt-[26px] max-[767px]:pb-12 max-[767px]:[.main-scroll.has-tabbar_&]:pb-[calc(84px+max(env(safe-area-inset-bottom,0px),0px))]">
      <Confetti ref={confettiRef} manualstart className="confetti-canvas" aria-hidden="true" />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h1 className="mb-[7px] text-[31px] font-[720] tracking-[-0.015em] max-[767px]:text-[26px]">
          {tr(lang, "收件箱", "Inbox")}
        </h1>
        <div className="filter-row mb-0">
          <button type="button" className={cn("chip-btn", !archivedView && "active")} onClick={() => setArchivedView(false)}>
            {tr(lang, "待整理", "Active")}
          </button>
          <button type="button" className={cn("chip-btn", archivedView && "active")} onClick={() => setArchivedView(true)}>
            <Archive className="size-3.5" /> {tr(lang, "已归档", "Archived")}
          </button>
        </div>
      </div>
      <p className="mb-6 text-[15px] leading-[1.65] text-muted-foreground max-[767px]:text-[14.5px]">
        {tr(
          lang,
          "随手记下的想法先放这里。整理好就转成笔记；现在不要的直接删除。",
          "Jot things down here first. Turn them into notes when ready, or delete what you no longer need.",
        )}
      </p>
      {!archivedView && (
        <>
          <CaptureBar onCapture={capture} />
          <div className="mt-[-6px] mb-[18px] flex items-start gap-2 rounded-[11px] border border-[var(--border)] bg-muted px-3.5 py-3 text-[13px] leading-[1.65] text-muted-foreground">
            <Clock className="mt-[3px] size-4 shrink-0" aria-hidden="true" />
            <span>
              {tr(
                lang,
                "每条捕获按时间排好，标题随时可改；转成笔记后原来的时间顺序保留，方便按日期回看。",
                "Captures stay in time order and titles can change anytime; converting to a note keeps the original timestamp, so you can browse by date.",
              )}
            </span>
          </div>
        </>
      )}
      {showSkeleton && <InboxSkeleton />}
      {!loading && groups.length === 0 && (
        <div
          ref={emptyRef}
          className="rounded-[14px] border border-dashed border-[var(--border-strong)] bg-muted px-[22px] py-[42px] text-center text-muted-foreground"
        >
          <div className="mb-[9px] text-[34px]" aria-hidden="true">📥</div>
          <h3 className="mb-[5px] text-base text-foreground">{archivedView ? tr(lang, "没有已归档的捕获", "No archived captures") : tr(lang, "收件箱已清空", "Inbox zero")}</h3>
          <p className="leading-[1.65]">
            {archivedView
              ? tr(lang, "归档后的捕获会保留在这里，可随时移回收件箱。", "Archived captures stay here and can be moved back anytime.")
              : tr(lang, "新的随手记会出现在这里。", "New captures will show up here.")}
          </p>
        </div>
      )}
      {groups.map((group) => {
        const day = formatInboxDay(group.date, prefs);
        return (
          <section key={group.date} aria-label={day.date}>
            <div className="mt-5 mb-0.5 flex items-center gap-[9px] text-[12.5px] font-[650] text-muted-foreground after:h-px after:flex-1 after:bg-[var(--border)] after:content-[''] [section:first-of-type_&]:mt-1">
              {day.label} <span className="mono text-[11.5px] font-medium">{day.date}</span>
            </div>
            <div className="mt-2.5 flex flex-col gap-2.5">
              {group.items.map((item) => {
                const i = Math.min(itemIndex++, 8);
                const busy = busyId === item.id;
                return (
                  <article
                    key={item.id}
                    className="flex items-start gap-[13px] rounded-xl border border-[var(--border)] bg-card px-4 py-[15px] shadow-[var(--shadow-sm)] animate-[act-in_.5s_cubic-bezier(0.22,0.61,0.36,1)_both] [animation-delay:calc(var(--i,0)*45ms)] max-[767px]:flex-wrap max-[767px]:p-3.5"
                    style={{ "--i": i } as CSSProperties}
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-secondary text-lg" aria-hidden="true">{item.icon || "💡"}</span>
                    <span className="min-w-0 flex-1">
                      <h3 className="mb-[3px] text-[15px] leading-[1.4] font-[650]">
                        <button
                          type="button"
                          className="text-left text-inherit [font:inherit] [overflow-wrap:anywhere] hover:underline hover:underline-offset-[3px] max-[767px]:inline-flex max-[767px]:min-h-10 max-[767px]:items-center"
                          onClick={() => onOpenNote(item.path)}
                        >
                          {item.title}
                        </button>
                      </h3>
                      {item.excerpt && item.excerpt !== item.title && (
                        <p className="text-[13.5px] leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">{item.excerpt}</p>
                      )}
                      <span className="mt-[7px] flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="rounded-[5px] bg-secondary px-1.5 py-0.5 text-[11.5px] text-muted-foreground [font-family:var(--mono-font-family)] [word-break:break-all]">{item.path}</span>
                        {item.tags.map((tag) => (
                          <span key={tag} className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">#{tag}</span>
                        ))}
                        <span title={`created: ${item.created}`}>{formatCaptureTime(item.created, prefs)}</span>
                      </span>
                    </span>
                    {/* Mobile h-10! beats the unlayered shared .btn
                        height until the shared controls migrate. */}
                    <span className="flex shrink-0 flex-wrap justify-end gap-[5px] max-[767px]:w-full max-[767px]:justify-start">
                      {archivedView ? (
                        <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent max-[767px]:h-10! max-[767px]:min-h-10 max-[767px]:flex-[1_1_0]" disabled={busy} onClick={() => void unarchive(item)}>
                          <ArchiveRestore className="size-3.5" /> {tr(lang, "取消归档", "Unarchive")}
                        </Button>
                      ) : (
                        <>
                          <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88] max-[767px]:h-10! max-[767px]:min-h-10 max-[767px]:flex-[1_1_0]" disabled={busy} onClick={() => void convert(item)}>
                            {tr(lang, "转成笔记", "Convert to note")}
                          </Button>
                          <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent max-[767px]:h-10! max-[767px]:min-h-10 max-[767px]:flex-[1_1_0]" disabled={busy} onClick={() => void archive(item)}>
                            <Archive className="size-3.5" /> {tr(lang, "归档", "Archive")}
                          </Button>
                        </>
                      )}
                      <Button variant="ghost" size="icon"
                        type="button"
                        className="icon-btn ib-delete size-[30px] shrink-0 rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto max-[767px]:size-10 max-[767px]:min-h-10"
                        disabled={busy}
                        aria-label={tr(lang, `删除「${item.title}」`, `Delete “${item.title}”`)}
                        title={tr(lang, "删除", "Delete")}
                        onClick={() => void remove(item)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </span>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
