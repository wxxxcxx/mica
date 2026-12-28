import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  FolderInput,
  Inbox,
  Network,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  Search,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type {
  AttachmentInfo,
  AuditReport,
  InboxGroup,
  TrashEntry,
  VaultGraph,
} from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatBytes, formatDateTime, formatDisplay } from "@/lib/format";
import { healthIssueCount } from "@/lib/health";
import { cn } from "@/lib/utils";
import { useReducedMotion } from "motion/react";
import { ConfirmModal, Lens, Modal, SettingSelect } from "./ui";
import { Badge } from "./ui/badge";
import { Confetti, type ConfettiRef } from "./ui/confetti";
import { Input } from "./ui/input";
import { NumberTicker } from "./ui/number-ticker";
import { RippleButton } from "./ui/ripple-button";
import {
  AttachmentsSkeleton,
  GraphCanvasSkeleton,
  HealthSkeleton,
  InboxSkeleton,
  PillSkeleton,
  TrashSkeleton,
  useDelayedSkeleton,
} from "@/components/LoadingSkeleton";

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
  const [promoteItem, setPromoteItem] = useState<{ id: string; title: string } | null>(null);
  const [folder, setFolder] = useState("");
  const [promoteTitle, setPromoteTitle] = useState("");
  const [deleteItem, setDeleteItem] = useState<string | null>(null);
  const [archivedView, setArchivedView] = useState(false);
  const [loading, setLoading] = useState(true);
  const showSkeleton = useDelayedSkeleton(loading && groups.length === 0);
  const emptyRef = useRef<HTMLDivElement>(null);
  const confettiRef = useRef<ConfettiRef>(null);
  const prevTotalRef = useRef<number | null>(null);
  // Armed only by archive/delete: promoting the last capture to a note
  // must not celebrate (design: 转成笔记不撒，避免打断阅读).
  const confettiArmedRef = useRef(false);

  // Confetti once when archiving/deleting empties the inbox, never on
  // an initially empty load and never after a promote.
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
    // One shot: disarm after every settled load so a later promote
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
    if (!text.trim()) return;
    try {
      await apiClient.capture({ text: text.trim() });
      setText("");
      load();
      onRefresh();
      onToast(tr(lang, "已捕获到收件箱", "Captured to inbox"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Capture failed", "error");
    }
  }

  return (
    <div className="utility">
      <Confetti ref={confettiRef} manualstart className="confetti-canvas" aria-hidden="true" />
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "收件箱", "Inbox")}</h1>
          <p>{tr(lang, "先把想法放进来，之后再整理成笔记。", "Capture first, organize into notes later.")}</p>
        </div>
        <div className="filter-row mb-0">
          <button type="button" className={cn("chip-btn", !archivedView && "active")} onClick={() => setArchivedView(false)}>
            {tr(lang, "待整理", "Active")}
          </button>
          <button type="button" className={cn("chip-btn", archivedView && "active")} onClick={() => setArchivedView(true)}>
            <Archive className="size-3.5" /> {tr(lang, "已归档", "Archived")}
          </button>
        </div>
      </div>
      {!archivedView && <div className="quick">
        <Inbox className="size-4" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void capture();
          }}
          placeholder={tr(lang, "写一句话，回车放进收件箱…", "Jot a line and press Enter…")}
          aria-label={tr(lang, "快速捕获", "Quick capture")}
        />
        <RippleButton type="button" className="btn btn-primary ripple-btn" onClick={() => void capture()} disabled={!text.trim()}>
          {tr(lang, "捕获", "Capture")}
        </RippleButton>
      </div>}
      {showSkeleton && <InboxSkeleton lang={lang} />}
      {!loading && groups.length === 0 && (
        <div ref={emptyRef} className="empty-state small">
          <div className="empty-icon">📥</div>
          <h3>{archivedView ? tr(lang, "没有已归档的捕获", "No archived captures") : tr(lang, "收件箱是空的", "Inbox is empty")}</h3>
          <p>{archivedView ? tr(lang, "归档后的捕获会保留在这里，可随时移回收件箱。", "Archived captures stay here and can be moved back anytime.") : tr(lang, "快速捕获的想法会出现在这里。", "Quick captures will show up here.")}</p>
        </div>
      )}
      {groups.map((group) => (
        <div key={group.date} className="inbox-group">
          <div className="inbox-day">
            <span>{group.date}</span>
            <span className="mono">{group.items.length}</span>
          </div>
          <div className="inbox-grid">
            {group.items.map((item) => (
              <div key={item.id} className="inbox-card">
                <div className="inbox-card-head">
                  <button type="button" className="link-btn font-semibold" onClick={() => onOpenNote(item.path)}>
                    {item.title}
                  </button>
                  <span className="inbox-time">{formatDisplay(item.created, prefs)}</span>
                </div>
                {item.excerpt && item.excerpt !== item.title && (
                  <p className="inbox-excerpt">{item.excerpt}</p>
                )}
                <div className="inbox-tags">
                  {item.tags.map((tag) => (
                    <span key={tag} className="tag-badge tier-sm">#{tag}</span>
                  ))}
                </div>
                <div className="inbox-actions">
                  {!archivedView && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => {
                        setPromoteItem({ id: item.id, title: item.title });
                        setPromoteTitle(item.title);
                        setFolder("");
                      }}
                    >
                      <FolderInput className="size-3.5" /> {tr(lang, "转为笔记", "Promote")}
                    </button>
                  )}
                  <button type="button" className="btn btn-outline btn-xs" onClick={() => onOpenNote(item.path)}>
                    {tr(lang, "打开", "Open")}
                  </button>
                  {archivedView ? (
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      onClick={() => {
                        void apiClient
                          .unarchiveInbox(item.id)
                          .then(() => {
                            load(true);
                            onRefresh();
                            onToast(tr(lang, "已移回收件箱", "Moved back to inbox"), "success");
                          })
                          .catch((err) => onToast(err instanceof Error ? err.message : "Unarchive failed", "error"));
                      }}
                    >
                      <ArchiveRestore className="size-3.5" /> {tr(lang, "取消归档", "Unarchive")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      onClick={() => {
                        void apiClient
                          .archiveInbox(item.id)
                          .then(() => {
                            confettiArmedRef.current = true;
                            load(false);
                            onRefresh();
                            onToast(tr(lang, "已归档", "Archived"), "success");
                          })
                          .catch((err) => onToast(err instanceof Error ? err.message : "Archive failed", "error"));
                      }}
                    >
                      <Archive className="size-3.5" /> {tr(lang, "归档", "Archive")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    aria-label={tr(lang, `删除「${item.title}」`, `Delete “${item.title}”`)}
                    title={tr(lang, "删除", "Delete")}
                    onClick={() => setDeleteItem(item.path)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}

      <Modal
        open={!!promoteItem}
        title={tr(lang, "转为笔记", "Promote to note")}
        subtitle={promoteItem?.title}
        onClose={() => setPromoteItem(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setPromoteItem(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (!promoteItem) return;
                void apiClient
                  .promoteInbox(promoteItem.id, {
                    folder: folder.trim() || undefined,
                    title: promoteTitle.trim() || undefined,
                  })
                  .then(() => {
                    setPromoteItem(null);
                    load();
                    onRefresh();
                    onToast(tr(lang, "已转为笔记", "Promoted to note"), "success");
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Promote failed", "error"));
              }}
            >
              {tr(lang, "转为笔记", "Promote")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "标题", "Title")}</label>
        <Input className="setting-input" value={promoteTitle} onChange={(e) => setPromoteTitle(e.target.value)} />
        <label className="field-label mt-3">{tr(lang, "放在哪个文件夹（留空放在最外层）", "Folder (leave blank for the top level)")}</label>
        <Input className="setting-input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={tr(lang, "例如：随笔", "e.g. Essays")} />
        <p className="muted-text mt-2">
          {tr(lang, "转为笔记后会出现在文件列表里，之前指向它的链接不会断。", "After promoting, it appears in your files and existing links to it keep working.")}
        </p>
      </Modal>

      <ConfirmModal
        lang={lang}
        open={!!deleteItem}
        title={tr(lang, "移到回收站", "Move to trash")}
        message={tr(lang, "这条收件箱内容会移到回收站，可随时恢复。", "This inbox item will move to the trash and can be restored anytime.")}
        confirmLabel={tr(lang, "移到回收站", "Move to trash")}
        danger
        onClose={() => setDeleteItem(null)}
        onConfirm={() => {
          if (!deleteItem) return;
          void apiClient
            .deleteNote(deleteItem)
            .then(() => {
              confettiArmedRef.current = true;
              load();
              onRefresh();
              onToast(tr(lang, "已移到回收站", "Moved to trash"), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Delete failed", "error"));
        }}
      />
    </div>
  );
}

export function TrashView({
  lang,
  prefs,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  prefs: Prefs;
  onRefresh: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [purgeId, setPurgeId] = useState<string | null>(null);
  const [emptyConfirm, setEmptyConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const showSkeleton = useDelayedSkeleton(loading && entries.length === 0);
  const load = () => {
    setLoading(true);
    void apiClient
      .trash()
      .then(setEntries)
      .catch((err) => onToast(err instanceof Error ? err.message : "Trash unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  return (
    <div className="utility">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "回收站", "Trash")}</h1>
          <p>{tr(lang, "回收站不会自动清理；可以恢复或彻底删除。", "Trash is never cleaned automatically; restore or delete permanently.")}</p>
        </div>
        <button type="button" className="btn btn-danger" disabled={entries.length === 0} onClick={() => setEmptyConfirm(true)}>
          <Trash2 className="size-3.5" /> {tr(lang, "清空回收站", "Empty trash")}
        </button>
      </div>
      {showSkeleton && <TrashSkeleton lang={lang} />}
      {!loading && entries.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon">🗑️</div>
          <h3>{tr(lang, "回收站是空的", "Trash is empty")}</h3>
        </div>
      )}
      <div className="trash-list">
        {entries.map((entry) => (
          <div key={entry.id} className="trash-row">
            <div className="trash-icon">{entry.kind === "folder" ? "📁" : "📄"}</div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold truncate">{entry.title || entry.original_path}</div>
              {entry.summary && <div className="trash-summary">{entry.summary}</div>}
              <div className="mono text-xs text-[var(--muted-foreground)] truncate">{entry.original_path}</div>
              <div className="text-xs text-[var(--muted-foreground)]">{formatDateTime(entry.deleted_at, prefs)}</div>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => {
                void apiClient
                  .restoreTrash(entry.id)
                  .then(() => {
                    load();
                    onRefresh();
                    onToast(tr(lang, "已恢复", "Restored"), "success");
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Restore failed", "error"));
              }}
            >
              <RotateCcw className="size-3.5" /> {tr(lang, "恢复", "Restore")}
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPurgeId(entry.id)}>
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
      <ConfirmModal
        lang={lang}
        open={!!purgeId}
        title={tr(lang, "彻底删除", "Delete permanently")}
        message={tr(lang, "彻底删除后无法恢复。", "This cannot be undone.")}
        confirmLabel={tr(lang, "彻底删除", "Delete permanently")}
        danger
        onClose={() => setPurgeId(null)}
        onConfirm={() => {
          if (!purgeId) return;
          void apiClient
            .purgeTrash(purgeId)
            .then(() => {
              load();
              onRefresh();
              onToast(tr(lang, "已彻底删除", "Deleted permanently"), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Delete failed", "error"));
        }}
      />
      <ConfirmModal
        lang={lang}
        open={emptyConfirm}
        title={tr(lang, "清空回收站", "Empty trash")}
        message={tr(lang, "清空后无法恢复。确定要彻底删除回收站里的全部内容吗？", "This cannot be undone. Permanently delete everything in the trash?")}
        confirmLabel={tr(lang, "彻底删除", "Delete permanently")}
        danger
        onClose={() => setEmptyConfirm(false)}
        onConfirm={() => {
          void apiClient
            .emptyTrash()
            .then(() => {
              load();
              onRefresh();
              onToast(tr(lang, "回收站已清空", "Trash emptied"), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Failed", "error"));
        }}
      />
    </div>
  );
}

type RepairPrompt = {
  issueId: string;
  action: string;
  title: string;
  message: string;
};

export function HealthView({
  lang,
  onOpenNote,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  onOpenNote: (path: string) => void;
  onRefresh: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [report, setReport] = useState<AuditReport | null>(null);
  const [loading, setLoading] = useState(true);
  const showSkeleton = useDelayedSkeleton(loading && !report);
  const [repairPrompt, setRepairPrompt] = useState<RepairPrompt | null>(null);
  const [repairing, setRepairing] = useState(false);

  const load = () => {
    setLoading(true);
    void apiClient
      .audit()
      .then(setReport)
      .catch((err) => onToast(err instanceof Error ? err.message : "Health check unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function applyRepair() {
    if (!repairPrompt) return;
    setRepairing(true);
    try {
      await apiClient.repairAudit(repairPrompt.issueId, repairPrompt.action);
      setRepairPrompt(null);
      load();
      onRefresh();
      onToast(tr(lang, "修复已完成", "Repair applied"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Repair failed", "error");
    } finally {
      setRepairing(false);
    }
  }

  return (
    <div className="utility">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "库健康", "Vault health")}</h1>
          <p>{tr(lang, "死链、孤儿、缺失附件与解析错误集中查看与修复。", "Review and repair broken links, orphans, missing attachments and parse errors in one place.")}
            {report && (healthIssueCount(report) > 0
              ? tr(lang, ` 当前共 ${healthIssueCount(report)} 项待处理。`, ` ${healthIssueCount(report)} item(s) to review.`)
              : tr(lang, " 当前没有问题。", " Nothing needs attention."))}
          </p>
        </div>
      </div>
      {showSkeleton && <HealthSkeleton lang={lang} />}
      {report && (
        <>
          <div className="stat-grid health-stats">
            <HealthStat label={tr(lang, "笔记总数", "Notes")} value={report.summary.total_notes} />
            <HealthStat label={tr(lang, "死链", "Broken links")} value={report.summary.broken_link_count} warn={report.summary.broken_link_count > 0} />
            <HealthStat label={tr(lang, "歧义链接", "Ambiguous links")} value={report.summary.ambiguous_link_count} warn={report.summary.ambiguous_link_count > 0} />
            <HealthStat label={tr(lang, "孤儿笔记", "Orphan notes")} value={report.summary.orphan_count} warn={report.summary.orphan_count > 0} />
            <HealthStat label={tr(lang, "孤立笔记（孤儿子集）", "Isolated (subset of orphans)")} value={report.summary.isolated_count} />
            <HealthStat label={tr(lang, "缺失附件", "Missing assets")} value={report.summary.missing_asset_count} warn={report.summary.missing_asset_count > 0} />
            <HealthStat label={tr(lang, "解析错误", "Parse errors")} value={report.summary.diagnostic_count} warn={report.summary.diagnostic_count > 0} />
          </div>
          {healthIssueCount(report) === 0 && (report.file_diagnostics?.length ?? 0) === 0 && (
            <div className="empty-state small">
              <div className="empty-icon">✅</div>
              <h3>{tr(lang, "库很健康", "Vault is healthy")}</h3>
              <p>{tr(lang, "没有死链、孤儿、缺失附件或解析错误。", "No broken links, orphans, missing attachments or parse errors.")}</p>
            </div>
          )}
          <HealthSection title={tr(lang, "死链", "Broken links")} count={report.broken_links.length}>
            {report.broken_links.map((item) => (
              <div key={item.id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.raw_target}</span>
                <div className="health-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "remove-link",
                      title: tr(lang, "移除死链", "Remove broken link"),
                      message: tr(lang, `会移除 ${item.source_id} 中指向「${item.raw_target}」的链接，保留链接文字。`, `Removes the link to “${item.raw_target}” in ${item.source_id} while keeping its text.`),
                    })}
                  >
                    {tr(lang, "移除链接", "Remove link")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "create-note",
                      title: tr(lang, "创建目标笔记", "Create target note"),
                      message: tr(lang, `会创建缺失的目标笔记「${item.raw_target}」。`, `Creates the missing target note “${item.raw_target}”.`),
                    })}
                  >
                    {tr(lang, "创建目标笔记", "Create note")}
                  </button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "歧义链接", "Ambiguous links")} count={report.ambiguous_links.length}>
            {report.ambiguous_links.map((item) => (
              <div key={item.id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.raw_target} → {item.candidates.join(", ")}</span>
                <div className="health-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "full-path",
                      title: tr(lang, "改为全路径链接", "Use full-path link"),
                      message: tr(lang, `会把链接改为指向「${item.candidates[0] ?? item.raw_target}」的全路径。`, `Rewrites the link to the full path of “${item.candidates[0] ?? item.raw_target}”.`),
                    })}
                  >
                    {tr(lang, "改为全路径", "Use full path")}
                  </button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "孤儿笔记", "Orphan notes")} count={report.orphan_notes.length}>
            {(report.orphan_issues ?? report.orphan_notes.map((id) => ({ id: `orphan:${id}:`, note_id: id }))).map((issue) => (
              <div key={issue.id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(issue.note_id)}>{issue.note_id}</button>
                <div className="health-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setRepairPrompt({
                      issueId: issue.id,
                      action: "dismiss",
                      title: tr(lang, "标记为已处理", "Mark as handled"),
                      message: tr(lang, `暂时忽略「${issue.note_id}」的孤儿提示；笔记内容变化后会重新检查。`, `Dismiss the orphan warning for “${issue.note_id}”; it returns if the note content changes.`),
                    })}
                  >
                    {tr(lang, "标记已处理", "Dismiss")}
                  </button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "孤立笔记", "Isolated notes")} count={report.isolated_notes.length}>
            {report.isolated_notes.map((id) => (
              <div key={id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(id)}>{id}</button>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "缺失附件", "Missing assets")} count={report.missing_assets.length}>
            {report.missing_assets.map((item) => (
              <div key={item.id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.target}</span>
                <div className="health-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "remove-reference",
                      title: tr(lang, "移除缺失引用", "Remove missing reference"),
                      message: tr(lang, `会从 ${item.source_id} 中移除对「${item.target}」的引用。`, `Removes the reference to “${item.target}” from ${item.source_id}.`),
                    })}
                  >
                    {tr(lang, "移除引用", "Remove reference")}
                  </button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "解析错误", "Parse errors")} count={report.parse_diagnostics.length}>
            {report.parse_diagnostics.map((item, index) => (
              <div key={index} className="health-row">
                <span className="mono text-xs">{item.path}</span>
                <span className="text-xs">{item.message}</span>
              </div>
            ))}
          </HealthSection>
          {(report.file_diagnostics?.length ?? 0) > 0 && (
            <HealthSection title={tr(lang, "跳过的文件", "Skipped files")} count={report.file_diagnostics?.length ?? 0}>
              {report.file_diagnostics?.map((item, index) => (
                <div key={index} className="health-row">
                  <span className="mono text-xs">{item.path}</span>
                  <span className="text-xs">{item.message}</span>
                </div>
              ))}
            </HealthSection>
          )}
        </>
      )}
      <ConfirmModal
        lang={lang}
        open={!!repairPrompt}
        title={repairPrompt?.title ?? ""}
        message={repairPrompt?.message ?? ""}
        confirmLabel={repairing ? tr(lang, "修复中…", "Repairing…") : tr(lang, "确认修复", "Apply repair")}
        onClose={() => setRepairPrompt(null)}
        onConfirm={() => void applyRepair()}
      />
    </div>
  );
}

function HealthStat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  const reducedMotion = useReducedMotion();
  return (
    <div className={cn("stat-card", warn && "warn")}>
      <div className="stat-num">
        {reducedMotion ? value.toLocaleString() : <NumberTicker value={value} className="tracking-normal text-inherit dark:text-inherit" />}
      </div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function HealthSection({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const reducedMotion = useReducedMotion();
  if (count === 0) return null;
  return (
    <section className="health-section">
      <h2>{title} <span className="cnt">{reducedMotion ? count.toLocaleString() : <NumberTicker value={count} className="tracking-normal text-inherit dark:text-inherit" />}</span></h2>
      <div className="health-list">{children}</div>
    </section>
  );
}

export function AttachmentsView({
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
  const [items, setItems] = useState<AttachmentInfo[]>([]);
  const [orphansOnly, setOrphansOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [previewItem, setPreviewItem] = useState<AttachmentInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleteItem, setDeleteItem] = useState<AttachmentInfo | null>(null);
  const [missing, setMissing] = useState<AuditReport["missing_assets"]>([]);
  const [justUploaded, setJustUploaded] = useState<Set<string>>(new Set());
  const showSkeleton = useDelayedSkeleton(loading && items.length === 0);
  const [cleanupConfirm, setCleanupConfirm] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const load = () => {
    setLoading(true);
    void apiClient
      .attachments()
      .then(setItems)
      .catch((err) => onToast(err instanceof Error ? err.message : "Attachments unavailable", "error"))
      .finally(() => setLoading(false));
    // Missing-asset summary comes from the same audit the health page
    // uses, so the two pages never disagree about what is missing.
    void apiClient
      .audit()
      .then((report) => setMissing(report.missing_assets))
      .catch(() => setMissing([]));
  };
  useEffect(load, []);
  const q = query.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (orphansOnly && !item.is_orphan) return false;
    if (kindFilter !== "all" && item.kind !== kindFilter) return false;
    if (q && !item.path.toLowerCase().includes(q) && !item.referenced_by.some((ref) => ref.toLowerCase().includes(q))) return false;
    return true;
  });
  const orphanCount = items.filter((item) => item.is_orphan).length;
  const referencedCount = items.length - orphanCount;

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    try {
      const result = await apiClient.uploadAttachments(Array.from(files));
      // Switch filters so the just-uploaded files are actually visible
      // (they are unreferenced, so an active search/kind filter or a
      // referenced-only view would hide them), and highlight them.
      setOrphansOnly(false);
      setKindFilter("all");
      setQuery("");
      setJustUploaded(new Set((result.files?.map((file) => file.path) ?? [result.path]).filter(Boolean)));
      onToast(
        tr(lang, `已上传 ${result.files?.length ?? 1} 个附件`, `Uploaded ${result.files?.length ?? 1} attachment(s)`),
        "success",
      );
      load();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Upload failed", "error");
    }
  }

  return (
    <div className="utility">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "附件管理", "Attachments")}</h1>
          <p>{tr(lang, "全库附件列表、引用关系与孤儿附件清理；孤儿只手动清理。", "Browse attachments, references and orphan cleanup. Orphans are only removed manually.")}</p>
        </div>
        <div className="utility-actions">
          <input ref={inputRef} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
          <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
            <Upload className="size-3.5" /> {tr(lang, "上传附件", "Upload")}
          </button>
          <button type="button" className="btn btn-outline" disabled={orphanCount === 0} onClick={() => setCleanupConfirm(true)}>
            <Trash2 className="size-3.5" /> {tr(lang, `清理孤儿（${orphanCount}）`, `Clean orphans (${orphanCount})`)}
          </button>
        </div>
      </div>
      {missing.length > 0 && (
        <div className="missing-assets-summary" role="status">
          <strong>{tr(lang, `缺失附件 ${missing.length} 个`, `${missing.length} missing attachment(s)`)}</strong>
          <span className="muted-text">
            {tr(lang, "笔记引用了不存在的文件：", "Notes reference files that do not exist:")}
          </span>
          {missing.slice(0, 6).map((item) => (
            <span key={item.id} className="missing-asset-item">
              <span className="mono">{item.target}</span>
              <button type="button" className="link-btn mono text-xs" onClick={() => onOpenNote(item.source_id)}>
                {item.source_id}
              </button>
            </span>
          ))}
          {missing.length > 6 && (
            <span className="muted-text">{tr(lang, `等 ${missing.length} 个，详见库健康`, `and ${missing.length - 6} more — see Vault health`)}</span>
          )}
        </div>
      )}
      <div className="filter-row attachment-filters">
        <div className="sc-search">
          <Search className="size-3.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(lang, "搜索附件名或引用笔记…", "Search attachments or referencing notes…")}
            aria-label={tr(lang, "搜索附件", "Search attachments")}
          />
        </div>
        <SettingSelect
          className="kind-select"
          value={kindFilter}
          onChange={setKindFilter}
          ariaLabel={tr(lang, "类型筛选", "Type filter")}
          options={[
            { value: "all", label: tr(lang, "全部类型", "All types") },
            { value: "image", label: tr(lang, "图片", "Images") },
            { value: "document", label: tr(lang, "文档", "Documents") },
            { value: "data", label: tr(lang, "数据", "Data") },
            { value: "other", label: tr(lang, "其他", "Other") },
          ]}
        />
        <button type="button" className={cn("chip-btn", !orphansOnly && "active")} onClick={() => setOrphansOnly(false)}>
          {tr(lang, "全部", "All")} {items.length}
        </button>
        <button type="button" className={cn("chip-btn", orphansOnly && "active")} onClick={() => setOrphansOnly(true)}>
          {tr(lang, "仅孤儿", "Orphans")} {orphanCount}
        </button>
        <span className="muted-text self-center">{tr(lang, `被引用 ${referencedCount}`, `${referencedCount} referenced`)}</span>
      </div>
      {showSkeleton && <AttachmentsSkeleton lang={lang} />}
      {!loading && visible.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon">📎</div>
          <h3>{tr(lang, "没有附件", "No attachments")}</h3>
        </div>
      )}
      <div className="attachment-list">
        {visible.map((item) => (
          <div key={item.path} className={cn("attachment-row", justUploaded.has(item.path) && "just-uploaded")}>
            {item.kind === "image" ? (
              <button
                type="button"
                className="attachment-thumb"
                title={tr(lang, "预览图片", "Preview image")}
                onClick={() => setPreviewItem(item)}
              >
                <img src={`/api/asset/${encodePath(item.path)}`} alt={item.path.split("/").pop() ?? item.path} loading="lazy" />
              </button>
            ) : (
              <div className="attachment-kind">{item.kind === "document" ? "📄" : item.kind === "data" ? "🗂️" : "📎"}</div>
            )}
            <div className="min-w-0 flex-1">
              <div className="font-semibold truncate mono">{item.path}</div>
              <div className="text-xs text-[var(--muted-foreground)]">
                {item.kind} · {formatBytes(item.size)}
                {item.modified ? ` · ${formatDateTime(item.modified, prefs)}` : ""}
                {item.is_orphan ? ` · ${tr(lang, "未被引用", "unreferenced")}` : ""}
              </div>
              {item.referenced_by.length > 0 && (
                <div className="attachment-refs">
                  {item.referenced_by.map((ref) => (
                    <button key={ref} type="button" className="link-btn mono text-xs" onClick={() => onOpenNote(ref)}>
                      {ref}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setDeleteItem(item)}>
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
      <ConfirmModal
        lang={lang}
        open={!!deleteItem}
        title={tr(lang, "删除附件", "Delete attachment")}
        message={
          deleteItem && deleteItem.referenced_by.length > 0
            ? tr(lang, `该附件被 ${deleteItem.referenced_by.length} 篇笔记引用，删除后这些引用会失效。`, `This attachment is referenced by ${deleteItem.referenced_by.length} note(s); deleting it will leave broken references.`)
            : tr(lang, "删除后无法恢复。", "This cannot be undone.")
        }
        confirmLabel={tr(lang, "删除", "Delete")}
        danger
        onClose={() => setDeleteItem(null)}
        onConfirm={() => {
          if (!deleteItem) return;
          void apiClient
            .deleteAttachment(deleteItem.path, deleteItem.referenced_by.length > 0)
            .then(() => {
              load();
              onRefresh();
              onToast(tr(lang, "附件已删除", "Attachment deleted"), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Delete failed", "error"));
        }}
      />
      <Modal
        open={!!previewItem}
        title={previewItem?.path.split("/").pop() ?? ""}
        subtitle={previewItem?.path}
        onClose={() => setPreviewItem(null)}
        wide
      >
        {previewItem && (
          <div className="attachment-preview">
            <Lens className="preview-lens" src={`/api/asset/${encodePath(previewItem.path)}`} alt={previewItem.path} />
            <p className="muted-text mt-2">
              {previewItem.kind} · {formatBytes(previewItem.size)}
              {previewItem.modified ? ` · ${formatDateTime(previewItem.modified, prefs)}` : ""}
            </p>
          </div>
        )}
      </Modal>
      <ConfirmModal
        lang={lang}
        open={cleanupConfirm}
        title={tr(lang, "清理孤儿附件", "Clean orphan attachments")}
        message={tr(lang, `将删除 ${orphanCount} 个未被引用的附件，删除后无法恢复。`, `${orphanCount} unreferenced attachment(s) will be permanently deleted.`)}
        confirmLabel={tr(lang, "清理", "Clean")}
        danger
        onClose={() => setCleanupConfirm(false)}
        onConfirm={() => {
          void apiClient
            .cleanupAttachments(true)
            .then((report) => {
              load();
              onRefresh();
              onToast(tr(lang, `已清理 ${report.removed_count} 个孤儿附件`, `Removed ${report.removed_count} orphan attachment(s)`), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Cleanup failed", "error"));
        }}
      />
    </div>
  );
}


export function GraphView({
  lang,
  onOpenNote,
  onOpenTag,
  onToast,
}: {
  lang: Lang;
  onOpenNote: (path: string) => void;
  onOpenTag: (tag: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const reducedMotion = useReducedMotion();
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const showSkeleton = useDelayedSkeleton(loading && !graph);
  const [layoutTick, setLayoutTick] = useState(0);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 840, height: 560 });
  const [createTarget, setCreateTarget] = useState<{ id: string; title: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const posRef = useRef<Record<string, { x: number; y: number; vx: number; vy: number }>>({});
  const alphaRef = useRef(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; moved: boolean } | null>(null);
  const panRef = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(null);
  // Active pointers for pinch zoom; pan/drag use the same map so a
  // second finger cleanly takes over from a one-finger pan.
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; cx: number; cy: number } | null>(null);
  const fitTransformRef = useRef({ x: 0, y: 0, k: 1 });
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const load = () => {
    setLoading(true);
    void apiClient
      .graph({ scope: "global" })
      .then(setGraph)
      .catch((err) => onToast(err instanceof Error ? err.message : "Graph unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  // Responsive canvas: the viewBox tracks the real container size
  // (1 unit = 1px), so pan follows the pointer exactly at any size and
  // nodes/labels keep a stable on-screen size instead of stretching.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize((current) =>
          Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1
            ? current
            : { width: rect.width, height: rect.height },
        );
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const degrees = useMemo(() => {
    const map = new Map<string, number>();
    if (graph) {
      for (const edge of graph.edges) {
        map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
        map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
      }
    }
    return map;
  }, [graph]);

  // Initialize layout whenever graph/layout changes.
  useEffect(() => {
    if (!graph) {
      posRef.current = {};
      setPositions({});
      return;
    }
    const { width, height } = sizeRef.current;
    const next: Record<string, { x: number; y: number; vx: number; vy: number }> = {};
    // Narrow canvases start tighter: the desktop ring plus label
    // half-widths pushed edge labels off a phone screen.
    const narrow = width < 520;
    graph.nodes.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, graph.nodes.length);
      const ring =
        Math.min(width, height) *
        (narrow ? 0.13 + (index % 4) * 0.07 : 0.16 + (index % 4) * 0.09);
      next[node.id] = {
        x: width / 2 + Math.cos(angle) * ring,
        y: height / 2 + Math.sin(angle) * ring * 0.85,
        vx: 0,
        vy: 0,
      };
    });
    posRef.current = next;
    alphaRef.current = 1;
    if (reducedMotion || (narrow && graph.nodes.length <= 300)) {
      // No animation: settle the layout synchronously, show the result.
      // Narrow canvases also settle up front: repulsion otherwise
      // expands the seeded ring well past the phone width after the
      // initial fit, pushing edge labels off-screen. Dragging a node
      // re-heats the simulation as before.
      for (let i = 0; i < 160; i += 1) stepSimulation(graph, posRef.current, sizeRef.current, 1);
      alphaRef.current = 0;
    }
    const snapshot: Record<string, { x: number; y: number }> = {};
    Object.entries(next).forEach(([id, pos]) => {
      snapshot[id] = { x: pos.x, y: pos.y };
    });
    setPositions(snapshot);
    // Initial fit-to-view over the laid-out positions, allowing room for
    // node radius + truncated label on each side. Never zoom in past
    // 1:1; the % button returns here instead of to an overflowing 1:1.
    const pts = Object.values(snapshot);
    let fit = { x: 0, y: 0, k: 1 };
    if (pts.length > 0) {
      const padX = narrow ? 84 : 70;
      const padY = narrow ? 44 : 34;
      const minX = Math.min(...pts.map((pt) => pt.x)) - padX;
      const maxX = Math.max(...pts.map((pt) => pt.x)) + padX;
      const minY = Math.min(...pts.map((pt) => pt.y)) - padY;
      const maxY = Math.max(...pts.map((pt) => pt.y)) + padY;
      const k = Math.max(
        0.25,
        Math.min(1, width / Math.max(1, maxX - minX), height / Math.max(1, maxY - minY)),
      );
      fit = {
        k,
        x: width / 2 - ((minX + maxX) / 2) * k,
        y: height / 2 - ((minY + maxY) / 2) * k,
      };
    }
    fitTransformRef.current = fit;
    setTransform(fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, layoutTick]);

  // Force simulation loop: repulsion + edge springs + gentle centering.
  // Skipped entirely under prefers-reduced-motion (settled above).
  useEffect(() => {
    if (!graph || graph.nodes.length === 0 || reducedMotion) return;
    let frame = 0;
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      frame += 1;
      if (alphaRef.current <= 0.01) return;
      alphaRef.current = Math.max(0, alphaRef.current * 0.985);
      stepSimulation(graph, posRef.current, sizeRef.current, alphaRef.current);
      if (frame % 2 === 0) {
        const snapshot: Record<string, { x: number; y: number }> = {};
        for (const node of graph.nodes) {
          const p = posRef.current[node.id];
          if (p) snapshot[node.id] = { x: p.x, y: p.y };
        }
        setPositions(snapshot);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [graph, reducedMotion]);

  const hoverNeighbors = useMemo(() => {
    const set = new Set<string>();
    if (!graph || !hoverId) return set;
    set.add(hoverId);
    for (const edge of graph.edges) {
      if (edge.source === hoverId) set.add(edge.target);
      if (edge.target === hoverId) set.add(edge.source);
    }
    return set;
  }, [graph, hoverId]);

  function clientToWorld(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return { x: size.width / 2, y: size.height / 2 };
    const rect = svg.getBoundingClientRect();
    const t = transformRef.current;
    return {
      x: (clientX - rect.left - t.x) / t.k,
      y: (clientY - rect.top - t.y) / t.k,
    };
  }

  /** Zoom keeping the world point under (clientX, clientY) pinned there. */
  function zoomAt(clientX: number, clientY: number, factor: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    setTransform((t) => {
      const k = Math.min(3, Math.max(0.3, t.k * factor));
      const worldX = (px - t.x) / t.k;
      const worldY = (py - t.y) / t.k;
      return { k, x: px - worldX * k, y: py - worldY * k };
    });
  }

  function zoomCenter(factor: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (pointersRef.current.size === 2) {
      // Second finger: pinch takes over from pan/node drag.
      dragRef.current = null;
      panRef.current = null;
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
      };
      return;
    }
    if ((event.target as Element).closest(".graph-node")) return;
    panRef.current = { clientX: event.clientX, clientY: event.clientY, x: transform.x, y: transform.y };
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinchRef.current && pointersRef.current.size >= 2) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const pinch = pinchRef.current;
      if (pinch.dist > 0) {
        // Pan by the centre movement, then zoom around the centre.
        setTransform((t) => ({ ...t, x: t.x + (cx - pinch.cx), y: t.y + (cy - pinch.cy) }));
        zoomAt(cx, cy, dist / pinch.dist);
      }
      pinchRef.current = { dist, cx, cy };
      return;
    }
    if (dragRef.current) {
      const drag = dragRef.current;
      const world = clientToWorld(event.clientX, event.clientY);
      const p = posRef.current[drag.id];
      if (p) {
        if (Math.abs(world.x - p.x) > 2 || Math.abs(world.y - p.y) > 2) drag.moved = true;
        p.x = world.x;
        p.y = world.y;
        p.vx = 0;
        p.vy = 0;
        setPositions((current) => ({ ...current, [drag.id]: { x: p.x, y: p.y } }));
        if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.35);
      }
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      // viewBox units are CSS pixels, so the canvas tracks the pointer 1:1.
      setTransform((t) => ({ ...t, x: pan.x + (event.clientX - pan.clientX), y: pan.y + (event.clientY - pan.clientY) }));
    }
  }

  function endPointer(event: React.PointerEvent<SVGSVGElement>, cancelled: boolean) {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (dragRef.current && !cancelled) {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag.moved) {
        const node = graph?.nodes.find((item) => item.id === drag.id);
        if (node?.kind === "tag" || drag.id.startsWith("#")) {
          onOpenTag(drag.id.replace(/^#/, ""));
        } else if (node && !node.resolved) {
          // Unresolved target: offer to create it instead of navigating
          // to a note that does not exist.
          setCreateTarget({ id: node.id, title: node.title || node.id });
        } else {
          onOpenNote(drag.id);
        }
      }
      if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.6);
    } else if (cancelled) {
      dragRef.current = null;
    }
    panRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  async function createUnresolved() {
    if (!createTarget || creating) return;
    setCreating(true);
    try {
      const created = await apiClient.createNote({ title: createTarget.title });
      setCreateTarget(null);
      onToast(tr(lang, "已创建笔记", "Note created"), "success");
      load();
      onOpenNote(created.path);
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "创建失败", "Create failed"), "error");
    } finally {
      setCreating(false);
    }
  }

  // Labels fade out as you zoom out (hubs and the hovered neighbourhood
  // stay readable), instead of a wall of overlapping text.
  const labelOpacity = (nodeId: string) => {
    if (hoverId) return hoverNeighbors.has(nodeId) ? 1 : 0.15;
    const degree = degrees.get(nodeId) ?? 0;
    if (transform.k >= 0.85) return 1;
    if (transform.k >= 0.55) return degree >= 3 ? 1 : 0.35;
    return degree >= 6 ? 0.9 : 0;
  };

  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <div className="graph-tools">
          <span className="muted-text">{tr(lang, "全部笔记与标签 · 全部深度", "All notes and tags · full depth")}</span>
          <button type="button" className="btn btn-outline btn-xs" onClick={() => setLayoutTick((v) => v + 1)}>
            <RefreshCw className="size-3.5" /> {tr(lang, "重新布局", "Relayout")}
          </button>
        </div>
        <div className="graph-zoom">
          <button type="button" className="btn btn-ghost btn-xs" aria-label={tr(lang, "放大", "Zoom in")} onClick={() => zoomCenter(1.25)}>+</button>
          <button type="button" className="btn btn-ghost btn-xs" aria-label={tr(lang, "缩小", "Zoom out")} onClick={() => zoomCenter(0.8)}>−</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setTransform(fitTransformRef.current)}>
            {Math.round(transform.k * 100)}%
          </button>
        </div>
        <div className="graph-meta">
          {graph ? (
            <>
              {graph.nodes.length} {tr(lang, "个节点", "nodes")} · {graph.edges.length} {tr(lang, "条连线", "edges")}
            </>
          ) : (
            showSkeleton && <PillSkeleton className="h-[16px] w-[120px]" />
          )}
          {graph?.truncated && <Badge variant="secondary" className="badge amber ml-2">{tr(lang, "已截断", "Truncated")}</Badge>}
        </div>
      </div>
      <div className="graph-canvas" ref={canvasRef}>
        {showSkeleton && <GraphCanvasSkeleton lang={lang} />}
        {graph && (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${size.width} ${size.height}`}
            role="img"
            aria-label={tr(lang, "全局图谱", "Global graph")}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => endPointer(event, false)}
            onPointerCancel={(event) => endPointer(event, true)}
            onWheel={(event) => {
              event.preventDefault();
              zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 0.89);
            }}
          >
            <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.k})`}>
              {graph.edges.map((edge, index) => {
                const from = positions[edge.source];
                const to = positions[edge.target];
                if (!from || !to) return null;
                const active = hoverId ? (edge.source === hoverId || edge.target === hoverId) : false;
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${index}`}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={
                      edge.status === "resolved"
                        ? edge.relation === "tag"
                          ? "rgba(124, 92, 255, 0.35)"
                          : "var(--border-strong)"
                        : "rgba(224,62,62,.35)"
                    }
                    strokeDasharray={edge.relation === "tag" ? "4 3" : undefined}
                    strokeWidth={(active ? 2.2 : 1.3) / transform.k}
                    opacity={hoverId && !active ? 0.2 : 0.9}
                  />
                );
              })}
              {graph.nodes.map((node) => {
                const pos = positions[node.id];
                if (!pos) return null;
                const isTag = node.kind === "tag" || node.id.startsWith("#");
                const degree = degrees.get(node.id) ?? 0;
                const radius = isTag ? 8 : Math.min(11, 5.5 + degree * 1.2);
                const dim = hoverId && !hoverNeighbors.has(node.id);
                return (
                  <g
                    key={node.id}
                    className="graph-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    opacity={dim ? 0.22 : 1}
                    onPointerDown={() => {
                      if (pointersRef.current.size > 0) return;
                      dragRef.current = { id: node.id, moved: false };
                      if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.4);
                    }}
                    onPointerEnter={() => setHoverId(node.id)}
                    onPointerLeave={() => setHoverId(null)}
                  >
                    <circle
                      r={radius}
                      fill={
                        isTag
                          ? "var(--brand3)"
                          : node.resolved
                            ? "var(--brand2)"
                            : "var(--muted-foreground)"
                      }
                      stroke={node.resolved || isTag ? "transparent" : "var(--destructive)"}
                      strokeDasharray={node.resolved || isTag ? undefined : "3 2"}
                      strokeWidth={1.5}
                    />
                    <title>{node.title}</title>
                    <text
                      y={radius + 15}
                      textAnchor="middle"
                      opacity={labelOpacity(node.id)}
                      style={reducedMotion ? undefined : { transition: "opacity 0.18s ease" }}
                    >
                      {truncateGraphLabel(node.title, size.width < 520 ? 14 : 20)}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}
        {!graph && !loading && (
          <div className="empty-state small">
            <Network className="size-6" />
            <p>{tr(lang, "没有可显示的节点。", "No nodes to show.")}</p>
          </div>
        )}
      </div>
      <div className="graph-legend">
        <span><i style={{ background: "var(--brand2)" }} /> {tr(lang, "已解析链接", "Resolved link")}</span>
        <span><i style={{ background: "var(--muted-foreground)" }} /> {tr(lang, "未解析（点击可创建）", "Unresolved (click to create)")}</span>
        <span><i style={{ background: "var(--brand3)" }} /> {tr(lang, "标签", "Tag")}</span>
        <span className="ml-auto">{tr(lang, "拖拽节点 / 拖拽空白平移 / 滚轮或双指缩放", "Drag nodes · drag canvas to pan · scroll or pinch to zoom")}</span>
      </div>
      <ConfirmModal
        open={!!createTarget}
        title={tr(lang, "创建这篇笔记？", "Create this note?")}
        message={tr(
          lang,
          `「${createTarget?.title ?? ""}」还不存在。创建后，指向它的链接就会连上。`,
          `“${createTarget?.title ?? ""}” does not exist yet. Creating it will connect the links that point to it.`,
        )}
        confirmLabel={creating ? tr(lang, "创建中…", "Creating…") : tr(lang, "创建笔记", "Create note")}
        onClose={() => setCreateTarget(null)}
        onConfirm={() => void createUnresolved()}
      />
    </div>
  );
}

/** Graph node labels are centred on the node; long titles overlap
 * neighbours and clip at the canvas edge, so cap their length. */
function truncateGraphLabel(title: string, max: number): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

/** One force-simulation tick (repulsion + springs + centering). */
function stepSimulation(
  graph: VaultGraph,
  pos: Record<string, { x: number; y: number; vx: number; vy: number }>,
  size: { width: number; height: number },
  alpha: number,
) {
  const nodes = graph.nodes;
  const force: Record<string, { x: number; y: number }> = {};
  for (const node of nodes) force[node.id] = { x: 0, y: 0 };
  const centerX = size.width / 2;
  const centerY = size.height / 2;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = pos[nodes[i].id];
      const b = pos[nodes[j].id];
      if (!a || !b) continue;
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dist2 = dx * dx + dy * dy;
      if (dist2 < 1) {
        dx = (Math.random() - 0.5) * 2;
        dy = (Math.random() - 0.5) * 2;
        dist2 = dx * dx + dy * dy;
      }
      const dist = Math.sqrt(dist2);
      const rep = 7200 / Math.max(120, dist2);
      const fx = (dx / dist) * rep;
      const fy = (dy / dist) * rep;
      force[nodes[i].id].x += fx;
      force[nodes[i].id].y += fy;
      force[nodes[j].id].x -= fx;
      force[nodes[j].id].y -= fy;
    }
  }
  for (const edge of graph.edges) {
    const a = pos[edge.source];
    const b = pos[edge.target];
    if (!a || !b || !force[edge.source] || !force[edge.target]) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const pull = (dist - 118) * 0.018;
    const fx = (dx / dist) * pull;
    const fy = (dy / dist) * pull;
    force[edge.source].x += fx;
    force[edge.source].y += fy;
    force[edge.target].x -= fx;
    force[edge.target].y -= fy;
  }
  for (const node of nodes) {
    const p = pos[node.id];
    if (!p) continue;
    force[node.id].x += (centerX - p.x) * 0.0045;
    force[node.id].y += (centerY - p.y) * 0.0045;
    p.vx = (p.vx + force[node.id].x * alpha) * 0.86;
    p.vy = (p.vy + force[node.id].y * alpha) * 0.86;
    p.x += p.vx;
    p.y += p.vy;
  }
}
