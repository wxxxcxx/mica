import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { stripFrontmatter } from "@/lib/markdown";
import {
  Archive,
  ArchiveRestore,
  Check,
  FileText,
  FolderInput,
  HeartPulse,
  Inbox,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  Search,
  Copy,
  Pencil,
  X,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type {
  AttachmentInfo,
  AuditReport,
  InboxGroup,
  NoteSummary,
  TemplateDetail,
  TemplateInfo,
  TrashEntry,
  VaultGraph,
} from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatBytes, formatDateTime, formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useReducedMotion } from "motion/react";
import { ConfirmModal, Lens, Modal, Segmented, SettingSelect } from "./ui";
import { Badge } from "./ui/badge";
import { Confetti, type ConfettiRef } from "./ui/confetti";
import { Input } from "./ui/input";
import { NumberTicker } from "./ui/number-ticker";
import { RippleButton } from "./ui/ripple-button";
import { Slider } from "./ui/slider";
import { Textarea } from "./ui/textarea";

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
  const emptyRef = useRef<HTMLDivElement>(null);
  const confettiRef = useRef<ConfettiRef>(null);
  const prevTotalRef = useRef<number | null>(null);

  // Confetti once when the last active capture leaves the inbox
  // (archive / delete / promote), never on an initially empty load.
  useEffect(() => {
    if (loading) return;
    if (archivedView) {
      prevTotalRef.current = null;
      return;
    }
    const total = groups.reduce((sum, group) => sum + group.items.length, 0);
    if (prevTotalRef.current !== null && prevTotalRef.current > 0 && total === 0) {
      const rect = emptyRef.current?.getBoundingClientRect();
      void confettiRef.current?.fire({
        particleCount: 90,
        spread: 75,
        startVelocity: 38,
        ticks: 220,
        colors: ["#7c5cff", "#0ea5b7", "#f59e0b", "#2383e2", "#0f9d7a"],
        disableForReducedMotion: true,
        origin: rect
          ? {
              x: (rect.left + rect.width / 2) / window.innerWidth,
              y: (rect.top + Math.min(90, rect.height / 2)) / window.innerHeight,
            }
          : { x: 0.5, y: 0.33 },
      });
    }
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
        />
        <RippleButton type="button" className="btn btn-primary ripple-btn" onClick={() => void capture()} disabled={!text.trim()}>
          {tr(lang, "捕获", "Capture")}
        </RippleButton>
      </div>}
      {loading && <p className="muted-text mt-4">{tr(lang, "加载中…", "Loading…")}</p>}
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
                <div className="mono inbox-path">{item.path}</div>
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
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setDeleteItem(item.path)}>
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
        <label className="field-label mt-3">{tr(lang, "目标目录（留空为库根目录）", "Destination folder (blank for vault root)")}</label>
        <Input className="setting-input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="notes" />
        <p className="muted-text mt-2">
          {tr(lang, "转为笔记时会保留时间戳文件名，并登记一个时间戳别名，原有双链不会断。", "Promoting keeps the timestamp file name and registers it as an alias so existing links stay intact.")}
        </p>
      </Modal>

      <ConfirmModal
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
      {loading && <p className="muted-text">{tr(lang, "加载中…", "Loading…")}</p>}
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
          <p>{tr(lang, "死链、孤儿、缺失附件与解析错误集中查看与修复。", "Review and repair broken links, orphans, missing attachments and parse errors in one place.")}</p>
        </div>
      </div>
      {loading && <p className="muted-text">{tr(lang, "检查中…", "Checking…")}</p>}
      {report && (
        <>
          <div className="stat-grid health-stats">
            <HealthStat label={tr(lang, "笔记总数", "Notes")} value={report.summary.total_notes} />
            <HealthStat label={tr(lang, "死链", "Broken links")} value={report.summary.broken_link_count} warn={report.summary.broken_link_count > 0} />
            <HealthStat label={tr(lang, "歧义链接", "Ambiguous links")} value={report.summary.ambiguous_link_count} warn={report.summary.ambiguous_link_count > 0} />
            <HealthStat label={tr(lang, "孤儿笔记", "Orphan notes")} value={report.summary.orphan_count} warn={report.summary.orphan_count > 0} />
            <HealthStat label={tr(lang, "缺失附件", "Missing assets")} value={report.summary.missing_asset_count} warn={report.summary.missing_asset_count > 0} />
            <HealthStat label={tr(lang, "解析错误", "Parse errors")} value={report.summary.diagnostic_count} warn={report.summary.diagnostic_count > 0} />
          </div>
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
  const [cleanupConfirm, setCleanupConfirm] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const load = () => {
    setLoading(true);
    void apiClient
      .attachments()
      .then(setItems)
      .catch((err) => onToast(err instanceof Error ? err.message : "Attachments unavailable", "error"))
      .finally(() => setLoading(false));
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
      {loading && <p className="muted-text">{tr(lang, "加载中…", "Loading…")}</p>}
      {!loading && visible.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon">📎</div>
          <h3>{tr(lang, "没有附件", "No attachments")}</h3>
        </div>
      )}
      <div className="attachment-list">
        {visible.map((item) => (
          <div key={item.path} className="attachment-row">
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

const TEMPLATE_VARS = [
  "{{title}}",
  "{{date}}",
  "{{time}}",
  "{{datetime}}",
  "{{weekday}}",
  "{{week}}",
  "{{date:+1d}}",
  "{{filename}}",
  "{{folder}}",
  "{{cursor}}",
  "{{clipboard}}",
];

function previewTemplate(content: string, lang: Lang): string {
  const body = stripFrontmatter(content);
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const weekday = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", { weekday: "long" }).format(now);
  return body
    .replace(/\{\{title\}\}/g, tr(lang, "示例标题", "Sample title"))
    .replace(/\{\{date(?::[^}]*)?\}\}/g, date)
    .replace(/\{\{time\}\}/g, time)
    .replace(/\{\{datetime\}\}/g, `${date} ${time}`)
    .replace(/\{\{weekday\}\}/g, weekday)
    .replace(/\{\{week\}\}/g, "52")
    .replace(/\{\{filename\}\}/g, "sample-note")
    .replace(/\{\{folder\}\}/g, "notes")
    .replace(/\{\{cursor\}\}/g, "")
    .replace(/\{\{clipboard\}\}/g, tr(lang, "剪贴板文本", "Clipboard text"));
}

export function TemplatesView({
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
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ name: string; content: string; description: string; isNew: boolean } | null>(null);
  const [mobileTab, setMobileTab] = useState<"edit" | "preview">("edit");
  const [completion, setCompletion] = useState<{ start: number; end: number; query: string } | null>(null);
  const [copyFrom, setCopyFrom] = useState<TemplateInfo | null>(null);
  const [copyName, setCopyName] = useState("");
  const [deleteName, setDeleteName] = useState<string | null>(null);
  const [useTemplate, setUseTemplate] = useState<TemplateInfo | null>(null);
  const [useTitle, setUseTitle] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const load = () => {
    setLoading(true);
    void apiClient
      .templates()
      .then((items) => {
        setTemplates(items);
        void Promise.allSettled(items.map((item) => apiClient.template(item.name))).then((results) => {
          const next: Record<string, string> = {};
          results.forEach((result, index) => {
            if (result.status === "fulfilled") {
              next[items[index].name] = stripFrontmatter(result.value.content).trim().slice(0, 180);
            }
          });
          setPreviews(next);
        });
      })
      .catch((err) => onToast(err instanceof Error ? err.message : "Templates unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  function openEdit(tpl: TemplateInfo) {
    void apiClient
      .template(tpl.name)
      .then((detail: TemplateDetail) => {
        setEditing({ name: detail.name, content: detail.content, description: detail.description ?? "", isNew: false });
        setMobileTab("edit");
        setCompletion(null);
      })
      .catch((err) => onToast(err instanceof Error ? err.message : "Template unavailable", "error"));
  }

  function insertText(before: string, after = "") {
    const textarea = textareaRef.current;
    if (!editing) return;
    const start = textarea?.selectionStart ?? editing.content.length;
    const end = textarea?.selectionEnd ?? editing.content.length;
    const next = `${editing.content.slice(0, start)}${before}${editing.content.slice(start, end)}${after}${editing.content.slice(end)}`;
    setEditing({ ...editing, content: next });
    const cursor = start + before.length;
    setCompletion(null);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(cursor, cursor);
    });
  }

  function handleContentChange(value: string, cursor: number) {
    if (!editing) return;
    setEditing({ ...editing, content: value });
    const before = value.slice(0, cursor);
    const match = before.match(/\{\{([^}\n]*)$/);
    if (match) {
      setCompletion({ start: cursor - match[0].length, end: cursor, query: match[1] });
    } else {
      setCompletion(null);
    }
  }

  function applyCompletion(variable: string) {
    if (!editing || !completion) return;
    const next = `${editing.content.slice(0, completion.start)}${variable}${editing.content.slice(completion.end)}`;
    setEditing({ ...editing, content: next });
    const cursor = completion.start + variable.length;
    setCompletion(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(cursor, cursor);
    });
  }

  const completionOptions = completion
    ? TEMPLATE_VARS.filter((variable) => variable.toLowerCase().includes(completion.query.toLowerCase()))
    : [];

  if (editing) {
    const preview = previewTemplate(editing.content, lang);
    return (
      <div className="utility template-editor-page">
        <div className="utility-head">
          <div className="flex items-center gap-3">
            <button type="button" className="btn btn-outline btn-xs" onClick={() => setEditing(null)}>
              ← {tr(lang, "模板管理", "Templates")}
            </button>
            <div>
              <h1>{editing.isNew ? tr(lang, "新建模板", "New template") : tr(lang, "编辑模板", "Edit template")}</h1>
              <p className="mono">{editing.name || "…"}</p>
            </div>
          </div>
          <div className="utility-actions">
            <Segmented
              className="tpl-mobile-toggle"
              label={tr(lang, "编辑或预览", "Edit or preview")}
              value={mobileTab}
              onChange={setMobileTab}
              options={[
                { value: "edit", label: tr(lang, "编辑", "Edit") },
                { value: "preview", label: tr(lang, "预览", "Preview") },
              ]}
            />
            <button type="button" className="btn btn-outline" onClick={() => setEditing(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const action = editing.isNew
                  ? apiClient.createTemplate({
                      name: editing.name.trim(),
                      content: editing.content,
                      description: editing.description.trim() || undefined,
                    })
                  : apiClient.updateTemplate(editing.name, {
                      content: editing.content,
                      description: editing.description.trim() || undefined,
                    });
                void action
                  .then(() => {
                    setEditing(null);
                    load();
                    onRefresh();
                    onToast(tr(lang, "模板已保存", "Template saved"), "success");
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Save failed", "error"));
              }}
            >
              {tr(lang, "保存模板", "Save template")}
            </button>
          </div>
        </div>

        <div className="tpl-editor-meta">
          <label className="field-label">{tr(lang, "名称", "Name")}</label>
          <Input
            className="setting-input"
            value={editing.name}
            disabled={!editing.isNew}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            placeholder="meeting"
          />
          <label className="field-label">{tr(lang, "说明", "Description")}</label>
          <Input
            className="setting-input"
            value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            placeholder={tr(lang, "一句话说明这个模板的用途", "One line about this template")}
          />
        </div>

        <div className="tpl-editor-grid">
          <section className={cn("tpl-editor-pane", mobileTab === "preview" && "mobile-hidden")}>
            <div className="tpl-var-bar">
              <span>{tr(lang, "插入变量", "Insert variable")}</span>
              {TEMPLATE_VARS.slice(0, 8).map((variable) => (
                <button key={variable} type="button" className="var-chip mono" onClick={() => insertText(variable)}>
                  {variable}
                </button>
              ))}
            </div>
            <div className="tpl-textarea-wrap">
              <Textarea
                ref={textareaRef}
                className="source-editor template-editor min-h-0 rounded-none border-0 px-0 py-0 text-inherit shadow-none md:text-inherit"
                value={editing.content}
                onChange={(e) => handleContentChange(e.target.value, e.target.selectionStart)}
                onClick={(e) => handleContentChange(e.currentTarget.value, e.currentTarget.selectionStart)}
                onKeyUp={(e) => {
                  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
                  handleContentChange(e.currentTarget.value, e.currentTarget.selectionStart);
                }}
                spellCheck={false}
                placeholder={tr(lang, "写模板内容，输入 {{ 可补全变量", "Write template content; type {{ to complete variables")}
              />
              {completion && (
                <div className="tpl-completion">
                  {completionOptions.map((variable) => (
                    <button key={variable} type="button" className="menu-item mono" onClick={() => applyCompletion(variable)}>
                      {variable}
                    </button>
                  ))}
                  {completionOptions.length === 0 && (
                    <div className="muted-text p-2">{tr(lang, "没有匹配的变量", "No matching variables")}</div>
                  )}
                </div>
              )}
            </div>
          </section>
          <section className={cn("tpl-preview-pane", mobileTab === "edit" && "mobile-hidden")}>
            <div className="tpl-preview-head">{tr(lang, "校样预览", "Preview")}</div>
            <div className="tpl-preview-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{preview}</ReactMarkdown>
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="utility">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "模板管理", "Templates")}</h1>
          <p>{tr(lang, "模板是普通 Markdown 文件，新建笔记时可先选模板。", "Templates are plain Markdown files you can pick when creating a note.")}</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setEditing({ name: "", content: "# {{title}}\n\n{{cursor}}\n", description: "", isNew: true });
            setMobileTab("edit");
          }}
        >
          <Plus className="size-3.5" /> {tr(lang, "新建模板", "New template")}
        </button>
      </div>
      {loading && <p className="muted-text">{tr(lang, "加载中…", "Loading…")}</p>}
      {!loading && templates.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon">📝</div>
          <h3>{tr(lang, "还没有模板", "No templates yet")}</h3>
        </div>
      )}
      <div className="template-grid">
        {templates.map((tpl) => (
          <div key={tpl.name} className="template-card">
            <div className="template-card-head">
              <span className="template-icon">{tpl.icon || "📝"}</span>
              <div className="min-w-0">
                <div className="font-semibold truncate">{tpl.name}</div>
                <div className="mono text-xs text-[var(--muted-foreground)] truncate">{tpl.path}</div>
              </div>
            </div>
            <div className="template-sample">
              {previews[tpl.name] ? (
                <pre>{previews[tpl.name]}</pre>
              ) : (
                <span className="muted-text">{tr(lang, "加载样张…", "Loading preview…")}</span>
              )}
            </div>
            <p className="template-desc">{tpl.description || tr(lang, "没有说明", "No description")}</p>
            <div className="template-meta">
              {tpl.tags.map((tag) => (
                <span key={tag} className="tag-badge tier-sm">#{tag}</span>
              ))}
              <span className="ml-auto text-xs text-[var(--muted-foreground)]">
                {tr(lang, `用过 ${tpl.use_count} 次`, `Used ${tpl.use_count} time(s)`)}
              </span>
            </div>
            <div className="template-actions">
              <button type="button" className="btn btn-primary btn-xs" onClick={() => { setUseTemplate(tpl); setUseTitle(""); }}>
                <FileText className="size-3.5" /> {tr(lang, "用此新建", "Use")}
              </button>
              <button type="button" className="btn btn-outline btn-xs" onClick={() => openEdit(tpl)}>
                <Pencil className="size-3.5" /> {tr(lang, "编辑", "Edit")}
              </button>
              <button type="button" className="btn btn-outline btn-xs" onClick={() => { setCopyFrom(tpl); setCopyName(`${tpl.name}-copy`); }}>
                <Copy className="size-3.5" />
              </button>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setDeleteName(tpl.name)}>
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={!!useTemplate}
        title={tr(lang, "用模板新建笔记", "New note from template")}
        subtitle={useTemplate?.name}
        onClose={() => setUseTemplate(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setUseTemplate(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!useTemplate}
              onClick={() => {
                if (!useTemplate) return;
                void apiClient
                  .createNote({ title: useTitle.trim() || undefined, template: useTemplate.name })
                  .then((created) => {
                    setUseTemplate(null);
                    onRefresh();
                    onOpenNote(created.path);
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Create failed", "error"));
              }}
            >
              {tr(lang, "创建", "Create")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "标题（可留空，由模板生成）", "Title (optional if the template generates it)")}</label>
        <Input className="setting-input" value={useTitle} onChange={(e) => setUseTitle(e.target.value)} autoFocus />
      </Modal>

      <Modal
        open={!!copyFrom}
        title={tr(lang, "复制模板", "Copy template")}
        onClose={() => setCopyFrom(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setCopyFrom(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!copyName.trim()}
              onClick={() => {
                if (!copyFrom) return;
                void apiClient
                  .copyTemplate(copyFrom.name, copyName.trim())
                  .then(() => {
                    setCopyFrom(null);
                    load();
                    onRefresh();
                    onToast(tr(lang, "模板已复制", "Template copied"), "success");
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Copy failed", "error"));
              }}
            >
              {tr(lang, "复制", "Copy")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "新模板名称", "New template name")}</label>
        <Input className="setting-input" value={copyName} onChange={(e) => setCopyName(e.target.value)} autoFocus />
      </Modal>

      <ConfirmModal
        open={!!deleteName}
        title={tr(lang, "删除模板", "Delete template")}
        message={tr(lang, "模板会移到回收站，可随时恢复。", "The template moves to the trash and can be restored.")}
        confirmLabel={tr(lang, "删除", "Delete")}
        danger
        onClose={() => setDeleteName(null)}
        onConfirm={() => {
          if (!deleteName) return;
          void apiClient
            .deleteTemplate(deleteName)
            .then(() => {
              load();
              onRefresh();
              onToast(tr(lang, "模板已删除", "Template deleted"), "success");
            })
            .catch((err) => onToast(err instanceof Error ? err.message : "Delete failed", "error"));
        }}
      />
    </div>
  );
}

export function GraphView({
  lang,
  notes,
  selected,
  onOpenNote,
  onOpenTag,
  onToast,
}: {
  lang: Lang;
  notes: NoteSummary[];
  selected: string | null;
  onOpenNote: (path: string) => void;
  onOpenTag: (tag: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const center = selected && notes.some((note) => note.path === selected) ? selected : notes[0]?.path ?? null;
  const [scope, setScope] = useState<"local" | "global">("local");
  const [depth, setDepth] = useState(2);
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [layoutTick, setLayoutTick] = useState(0);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const posRef = useRef<Record<string, { x: number; y: number; vx: number; vy: number }>>({});
  const alphaRef = useRef(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ id: string; moved: boolean } | null>(null);
  const panRef = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(null);
  const hoverRef = useRef<string | null>(null);
  const transformRef = useRef(transform);
  transformRef.current = transform;
  hoverRef.current = hoverId;

  const load = () => {
    if (scope === "local" && !center) {
      setGraph(null);
      return;
    }
    setLoading(true);
    void apiClient
      .graph({
        scope,
        center: scope === "local" ? (center ?? undefined) : undefined,
        depth: scope === "local" ? depth : undefined,
      })
      .then(setGraph)
      .catch((err) => onToast(err instanceof Error ? err.message : "Graph unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, [center, depth, scope]);

  // Initialize layout whenever graph/layout changes.
  useEffect(() => {
    if (!graph) {
      posRef.current = {};
      setPositions({});
      return;
    }
    const next: Record<string, { x: number; y: number; vx: number; vy: number }> = {};
    const anchor = scope === "local" ? center : null;
    const others = graph.nodes.filter((node) => node.id !== anchor);
    if (anchor) {
      next[anchor] = { x: 420, y: 280, vx: 0, vy: 0 };
    }
    others.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, others.length);
      const ring = scope === "global" ? 90 + (index % 4) * 50 : 120 + (index % 3) * 45;
      next[node.id] = {
        x: 420 + Math.cos(angle) * ring,
        y: 280 + Math.sin(angle) * ring * 0.8,
        vx: 0,
        vy: 0,
      };
    });
    posRef.current = next;
    const snapshot: Record<string, { x: number; y: number }> = {};
    Object.entries(next).forEach(([id, pos]) => {
      snapshot[id] = { x: pos.x, y: pos.y };
    });
    setPositions(snapshot);
    setTransform({ x: 0, y: 0, k: 1 });
    alphaRef.current = 1;
  }, [graph, center, scope, layoutTick]);

  // Force simulation loop: repulsion + edge springs + gentle centering.
  useEffect(() => {
    if (!graph || graph.nodes.length === 0) return;
    let frame = 0;
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      frame += 1;
      const pos = posRef.current;
      const nodes = graph.nodes;
      const alpha = alphaRef.current;
      if (alpha <= 0.01) return;
      alphaRef.current = Math.max(0, alpha * 0.985);
      const force: Record<string, { x: number; y: number }> = {};
      for (const node of nodes) force[node.id] = { x: 0, y: 0 };
      const centerX = 420;
      const centerY = 280;
      // repulsion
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
      // springs
      for (const edge of graph.edges) {
        const a = pos[edge.source];
        const b = pos[edge.target];
        if (!a || !b || !force[edge.source] || !force[edge.target]) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const target = 118;
        const pull = (dist - target) * 0.018;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        force[edge.source].x += fx;
        force[edge.source].y += fy;
        force[edge.target].x -= fx;
        force[edge.target].y -= fy;
      }
      // center gravity
      for (const node of nodes) {
        const p = pos[node.id];
        if (!p) continue;
        force[node.id].x += (centerX - p.x) * 0.0045;
        force[node.id].y += (centerY - p.y) * 0.0045;
        p.vx = (p.vx + force[node.id].x * alpha) * 0.86;
        p.vy = (p.vy + force[node.id].y * alpha) * 0.86;
        if (scope === "local" && node.id === center && !dragRef.current) {
          p.vx += (centerX - p.x) * 0.08;
          p.vy += (centerY - p.y) * 0.08;
        }
        p.x += p.vx;
        p.y += p.vy;
      }
      if (frame % 2 === 0) {
        const snapshot: Record<string, { x: number; y: number }> = {};
        for (const node of nodes) {
          const p = pos[node.id];
          if (p) snapshot[node.id] = { x: p.x, y: p.y };
        }
        setPositions(snapshot);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [graph, center, scope]);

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
    if (!svg) return { x: 420, y: 280 };
    const rect = svg.getBoundingClientRect();
    const t = transformRef.current;
    return {
      x: ((clientX - rect.left) / rect.width) * 840 / t.k - t.x / t.k,
      y: ((clientY - rect.top) / rect.height) * 560 / t.k - t.y / t.k,
    };
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (dragRef.current) {
      const drag = dragRef.current;
      const world = clientToWorld(event.clientX, event.clientY);
      const p = posRef.current[drag.id];
      if (p) {
        if (Math.abs(world.x - p.x) > 1 || Math.abs(world.y - p.y) > 1) drag.moved = true;
        p.x = world.x;
        p.y = world.y;
        p.vx = 0;
        p.vy = 0;
        setPositions((current) => ({ ...current, [drag.id]: { x: p.x, y: p.y } }));
        alphaRef.current = Math.max(alphaRef.current, 0.35);
      }
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      setTransform((t) => ({ ...t, x: pan.x + (event.clientX - pan.clientX), y: pan.y + (event.clientY - pan.clientY) }));
    }
  }

  function onPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    if (dragRef.current) {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag.moved) {
        const node = graph?.nodes.find((item) => item.id === drag.id);
        if (node?.kind === "tag" || drag.id.startsWith("#")) {
          onOpenTag(drag.id.replace(/^#/, ""));
        } else {
          onOpenNote(drag.id);
        }
      }
      alphaRef.current = 1;
    }
    if (panRef.current) panRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  if (scope === "local" && !center) {
    return (
      <div className="utility">
        <div className="empty-state">
          <div className="empty-icon">🕸️</div>
          <h3>{tr(lang, "还没有可显示的图谱", "No graph to show yet")}</h3>
          <p>{tr(lang, "先创建一篇笔记。", "Create a note first.")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <Segmented
          label={tr(lang, "图谱范围", "Graph scope")}
          value={scope}
          onChange={setScope}
          options={[
            { value: "local", label: tr(lang, "局部图谱", "Local graph") },
            { value: "global", label: tr(lang, "全局图谱", "Global graph") },
          ]}
        />
        <div className="graph-tools">
          {scope === "local" ? (
            <>
              <span>{tr(lang, "深度", "Depth")}</span>
              <Slider min={1} max={3} step={1} value={[depth]} onValueChange={([next]) => setDepth(next)} aria-label={tr(lang, "图谱深度", "Graph depth")} className="w-[90px]" />
              <span>{depth}</span>
            </>
          ) : (
            <span className="muted-text">{tr(lang, "全部笔记与标签 · 全部深度", "All notes and tags · full depth")}</span>
          )}
          <button type="button" className="btn btn-outline btn-xs" onClick={() => setLayoutTick((v) => v + 1)}>
            <RefreshCw className="size-3.5" /> {tr(lang, "重新布局", "Relayout")}
          </button>
        </div>
        <div className="graph-zoom">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setTransform((t) => ({ ...t, k: Math.min(2.4, t.k * 1.2) }))}>+</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setTransform((t) => ({ ...t, k: Math.max(0.45, t.k / 1.2) }))}>−</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setTransform({ x: 0, y: 0, k: 1 })}>
            {Math.round(transform.k * 100)}%
          </button>
        </div>
        <div className="graph-meta">
          {graph?.nodes.length ?? 0} {tr(lang, "个节点", "nodes")} · {graph?.edges.length ?? 0} {tr(lang, "条连线", "edges")}
          {graph?.truncated && <Badge variant="secondary" className="badge amber ml-2">{tr(lang, "已截断", "Truncated")}</Badge>}
        </div>
      </div>
      <div className="graph-canvas">
        {loading && <div className="graph-loading">{tr(lang, "加载中…", "Loading…")}</div>}
        {graph && (
          <svg
            ref={svgRef}
            viewBox="0 0 840 560"
            role="img"
            aria-label={tr(lang, scope === "global" ? "全局图谱" : "局部图谱", scope === "global" ? "Global graph" : "Local graph")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
            onPointerDown={(event) => {
              if ((event.target as Element).closest(".graph-node")) return;
              panRef.current = { clientX: event.clientX, clientY: event.clientY, x: transform.x, y: transform.y };
              event.currentTarget.setPointerCapture?.(event.pointerId);
            }}
            onWheel={(event) => {
              event.preventDefault();
              const factor = event.deltaY < 0 ? 1.1 : 0.9;
              setTransform((t) => ({ ...t, k: Math.min(2.4, Math.max(0.45, t.k * factor)) }));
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
                    strokeWidth={active ? 2.2 : 1.3}
                    opacity={hoverId && !active ? 0.2 : 0.9}
                  />
                );
              })}
              {graph.nodes.map((node) => {
                const pos = positions[node.id];
                if (!pos) return null;
                const isCenter = scope === "local" && node.id === center;
                const isTag = node.kind === "tag" || node.id.startsWith("#");
                const degree = graph.edges.filter((edge) => edge.source === node.id || edge.target === node.id).length;
                const radius = isCenter ? 15 : isTag ? 8 : Math.min(11, 5.5 + degree * 1.2);
                const dim = hoverId && !hoverNeighbors.has(node.id);
                return (
                  <g
                    key={node.id}
                    className="graph-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    opacity={dim ? 0.22 : 1}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      dragRef.current = { id: node.id, moved: false };
                      event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId);
                      alphaRef.current = Math.max(alphaRef.current, 0.4);
                    }}
                    onPointerEnter={() => setHoverId(node.id)}
                    onPointerLeave={() => setHoverId(null)}
                  >
                    <circle
                      r={radius}
                      fill={
                        isCenter
                          ? "var(--brand1)"
                          : isTag
                            ? "var(--brand3)"
                            : node.resolved
                              ? "var(--brand2)"
                              : "var(--muted-foreground)"
                      }
                      stroke={isCenter ? "var(--card)" : "transparent"}
                      strokeWidth={2}
                    />
                    <text y={radius + 15} textAnchor="middle">{node.title}</text>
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
        <span><i style={{ background: "var(--brand1)" }} /> {tr(lang, "当前笔记", "Current note")}</span>
        <span><i style={{ background: "var(--brand2)" }} /> {tr(lang, "已解析链接", "Resolved link")}</span>
        <span><i style={{ background: "var(--muted-foreground)" }} /> {tr(lang, "未解析", "Unresolved")}</span>
        <span><i style={{ background: "var(--brand3)" }} /> {tr(lang, "标签", "Tag")}</span>
        <span className="ml-auto">{tr(lang, "拖拽节点 / 拖拽空白平移 / 滚轮缩放", "Drag nodes · drag canvas to pan · scroll to zoom")}</span>
      </div>
    </div>
  );
}

export { encodePath, HeartPulse, Check, X };
