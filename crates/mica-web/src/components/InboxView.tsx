import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Archive, ArchiveRestore, Clock, Inbox, Trash2 } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { InboxGroup, InboxItem } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatCaptureTime, formatInboxDay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Confetti, type ConfettiRef } from "./ui/confetti";
import { RippleButton } from "./ui/ripple-button";
import { InboxSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import "./InboxView.scss";

// Inbox page, synced to docs/design/ui-design.html (utility view):
// 880px column, capture card, naming-rule strip, day groups and
// horizontal capture cards. Archive is fully implemented, so the
// design's stale "coming soon" badge is omitted and an
// Active/Archived switch (absent from the design) is kept so archived
// captures stay reachable.
export function InboxView({
  lang,
  prefs,
  onOpenNote,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  prefs: Prefs;
  onOpenNote: (path: string) => void;
  onRefresh: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [groups, setGroups] = useState<InboxGroup[]>([]);
  const [text, setText] = useState("");
  const [archivedView, setArchivedView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const showSkeleton = useDelayedSkeleton(loading && groups.length === 0);
  const inputRef = useRef<HTMLInputElement>(null);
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
      .catch((err) => onToast(err instanceof Error ? err.message : "Inbox unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load(archivedView);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archivedView]);

  async function capture() {
    const value = text.trim();
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    try {
      const item = await apiClient.capture({ text: value });
      setText("");
      onRefresh();
      onToast(tr(lang, "已加入收件箱", "Added to inbox"), "success");
      // Design: with "open after capture" on, keep writing in the
      // capture itself (still in the inbox folder); off stays here.
      if (prefs.captureOpen) onOpenNote(item.path);
      else load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Capture failed", "error");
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
      onToast(err instanceof Error ? err.message : "Convert failed", "error");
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
      onToast(err instanceof Error ? err.message : "Archive failed", "error");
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
      onToast(err instanceof Error ? err.message : "Unarchive failed", "error");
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
      onToast(err instanceof Error ? err.message : "Delete failed", "error");
    } finally {
      setBusyId(null);
    }
  }

  let itemIndex = 0;

  return (
    <div className="utility inbox-page">
      <Confetti ref={confettiRef} manualstart className="confetti-canvas" aria-hidden="true" />
      <div className="ib-head">
        <h1>{tr(lang, "收件箱", "Inbox")}</h1>
        <div className="filter-row mb-0">
          <button type="button" className={cn("chip-btn", !archivedView && "active")} onClick={() => setArchivedView(false)}>
            {tr(lang, "待整理", "Active")}
          </button>
          <button type="button" className={cn("chip-btn", archivedView && "active")} onClick={() => setArchivedView(true)}>
            <Archive className="size-3.5" /> {tr(lang, "已归档", "Archived")}
          </button>
        </div>
      </div>
      <p className="lead">
        {tr(
          lang,
          "随手记下的想法先放这里。整理好就转成笔记；现在不要的直接删除。",
          "Jot things down here first. Turn them into notes when ready, or delete what you no longer need.",
        )}
      </p>
      {!archivedView && (
        <>
          <div className="ib-capture">
            <Inbox className="size-[18px]" aria-hidden="true" />
            <input
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void capture();
              }}
              placeholder={tr(
                lang,
                "捕获一个想法、链接标题或待整理摘录…",
                "Capture an idea, a link title, or an excerpt to sort later…",
              )}
              aria-label={tr(lang, "快速捕获", "Quick capture")}
            />
            <RippleButton type="button" className="btn btn-primary ripple-btn" onClick={() => void capture()}>
              {tr(lang, "加入收件箱", "Add to inbox")}
            </RippleButton>
          </div>
          <div className="ib-naming">
            <Clock className="size-4" aria-hidden="true" />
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
      {showSkeleton && <InboxSkeleton lang={lang} />}
      {!loading && groups.length === 0 && (
        <div ref={emptyRef} className="ib-empty">
          <div className="ib-empty-ic" aria-hidden="true">📥</div>
          <h3>{archivedView ? tr(lang, "没有已归档的捕获", "No archived captures") : tr(lang, "收件箱已清空", "Inbox zero")}</h3>
          <p>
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
            <div className="ib-day">
              {day.label} <span className="mono">{day.date}</span>
            </div>
            <div className="ib-list">
              {group.items.map((item) => {
                const i = Math.min(itemIndex++, 8);
                const busy = busyId === item.id;
                return (
                  <article key={item.id} className="ib-card" style={{ "--i": i } as CSSProperties}>
                    <span className="ib-ic" aria-hidden="true">{item.icon || "💡"}</span>
                    <span className="ib-body">
                      <h3>
                        <button type="button" className="ib-title" onClick={() => onOpenNote(item.path)}>
                          {item.title}
                        </button>
                      </h3>
                      {item.excerpt && item.excerpt !== item.title && <p>{item.excerpt}</p>}
                      <span className="ib-meta">
                        <span className="ib-file">{item.path}</span>
                        {item.tags.map((tag) => (
                          <span key={tag} className="badge">#{tag}</span>
                        ))}
                        <span title={`created: ${item.created}`}>{formatCaptureTime(item.created, prefs)}</span>
                      </span>
                    </span>
                    <span className="ib-acts">
                      {archivedView ? (
                        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => void unarchive(item)}>
                          <ArchiveRestore className="size-3.5" /> {tr(lang, "取消归档", "Unarchive")}
                        </button>
                      ) : (
                        <>
                          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void convert(item)}>
                            {tr(lang, "转成笔记", "Convert to note")}
                          </button>
                          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => void archive(item)}>
                            <Archive className="size-3.5" /> {tr(lang, "归档", "Archive")}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="icon-btn ib-delete"
                        disabled={busy}
                        aria-label={tr(lang, `删除「${item.title}」`, `Delete “${item.title}”`)}
                        title={tr(lang, "删除", "Delete")}
                        onClick={() => void remove(item)}
                      >
                        <Trash2 className="size-4" />
                      </button>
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
