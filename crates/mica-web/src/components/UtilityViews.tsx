import { useEffect, useMemo, useRef, useState } from "react";
import {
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
import { ConfirmModal, Modal } from "./ui";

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
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    void apiClient
      .inbox()
      .then(setGroups)
      .catch((err) => onToast(err instanceof Error ? err.message : "Inbox unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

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
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "收件箱", "Inbox")}</h1>
          <p>{tr(lang, "先把想法放进来，之后再整理成笔记。", "Capture first, organize into notes later.")}</p>
        </div>
      </div>
      <div className="quick">
        <Inbox className="size-4" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void capture();
          }}
          placeholder={tr(lang, "写一句话，回车放进收件箱…", "Jot a line and press Enter…")}
        />
        <button type="button" className="btn btn-primary" onClick={() => void capture()} disabled={!text.trim()}>
          {tr(lang, "捕获", "Capture")}
        </button>
      </div>
      {loading && <p className="muted-text mt-4">{tr(lang, "加载中…", "Loading…")}</p>}
      {!loading && groups.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon">📥</div>
          <h3>{tr(lang, "收件箱是空的", "Inbox is empty")}</h3>
          <p>{tr(lang, "快速捕获的想法会出现在这里。", "Quick captures will show up here.")}</p>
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
                  <button type="button" className="btn btn-outline btn-xs" onClick={() => onOpenNote(item.path)}>
                    {tr(lang, "打开", "Open")}
                  </button>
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
        <input className="setting-input" value={promoteTitle} onChange={(e) => setPromoteTitle(e.target.value)} />
        <label className="field-label mt-3">{tr(lang, "目标目录（留空为库根目录）", "Destination folder (blank for vault root)")}</label>
        <input className="setting-input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="notes" />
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

export function HealthView({
  lang,
  onOpenNote,
  onToast,
}: {
  lang: Lang;
  onOpenNote: (path: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [report, setReport] = useState<AuditReport | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    void apiClient
      .audit()
      .then(setReport)
      .catch((err) => onToast(err instanceof Error ? err.message : "Health check unavailable", "error"))
      .finally(() => setLoading(false));
  }, [onToast]);

  return (
    <div className="utility">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "库健康", "Vault health")}</h1>
          <p>{tr(lang, "死链、孤儿、缺失附件与解析错误集中查看。", "Broken links, orphans, missing attachments and parse errors in one place.")}</p>
        </div>
        <span className="scope-badge">
          {tr(lang, "一键修复即将推出", "One-click fixes coming soon")}
        </span>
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
            {report.broken_links.map((item, index) => (
              <div key={index} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.raw_target}</span>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "歧义链接", "Ambiguous links")} count={report.ambiguous_links.length}>
            {report.ambiguous_links.map((item, index) => (
              <div key={index} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.raw_target} → {item.candidates.join(", ")}</span>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "孤儿笔记", "Orphan notes")} count={report.orphan_notes.length}>
            {report.orphan_notes.map((id) => (
              <div key={id} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(id)}>{id}</button>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "缺失附件", "Missing assets")} count={report.missing_assets.length}>
            {report.missing_assets.map((item, index) => (
              <div key={index} className="health-row">
                <button type="button" className="link-btn mono" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</button>
                <span className="mono text-xs">{item.target}</span>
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
    </div>
  );
}

function HealthStat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className={cn("stat-card", warn && "warn")}>
      <div className="stat-num">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function HealthSection({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="health-section">
      <h2>{title} <span className="cnt">{count}</span></h2>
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
  const visible = orphansOnly ? items.filter((item) => item.is_orphan) : items;
  const orphanCount = items.filter((item) => item.is_orphan).length;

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
      <div className="filter-row">
        <button type="button" className={cn("chip-btn", !orphansOnly && "active")} onClick={() => setOrphansOnly(false)}>
          {tr(lang, "全部", "All")} {items.length}
        </button>
        <button type="button" className={cn("chip-btn", orphansOnly && "active")} onClick={() => setOrphansOnly(true)}>
          {tr(lang, "仅孤儿", "Orphans")} {orphanCount}
        </button>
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
            <div className="attachment-kind">{item.kind === "image" ? "🖼️" : item.kind === "document" ? "📄" : "📎"}</div>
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
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ name: string; content: string; description: string; isNew: boolean } | null>(null);
  const [copyFrom, setCopyFrom] = useState<TemplateInfo | null>(null);
  const [copyName, setCopyName] = useState("");
  const [deleteName, setDeleteName] = useState<string | null>(null);
  const [useTemplate, setUseTemplate] = useState<TemplateInfo | null>(null);
  const [useTitle, setUseTitle] = useState("");
  const load = () => {
    setLoading(true);
    void apiClient
      .templates()
      .then(setTemplates)
      .catch((err) => onToast(err instanceof Error ? err.message : "Templates unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  function openEdit(tpl: TemplateInfo) {
    void apiClient
      .template(tpl.name)
      .then((detail: TemplateDetail) => {
        setEditing({ name: detail.name, content: detail.content, description: detail.description ?? "", isNew: false });
      })
      .catch((err) => onToast(err instanceof Error ? err.message : "Template unavailable", "error"));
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
          onClick={() => setEditing({ name: "", content: "# {{title}}\n", description: "", isNew: true })}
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
        open={!!editing}
        title={editing?.isNew ? tr(lang, "新建模板", "New template") : tr(lang, "编辑模板", "Edit template")}
        onClose={() => setEditing(null)}
        wide
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setEditing(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (!editing) return;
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
                    onToast(tr(lang, "模板已保存", "Template saved"), "success");
                  })
                  .catch((err) => onToast(err instanceof Error ? err.message : "Save failed", "error"));
              }}
            >
              {tr(lang, "保存", "Save")}
            </button>
          </>
        }
      >
        {editing && (
          <>
            <label className="field-label">{tr(lang, "名称", "Name")}</label>
            <input
              className="setting-input"
              value={editing.name}
              disabled={!editing.isNew}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              placeholder="meeting"
            />
            <label className="field-label mt-3">{tr(lang, "说明", "Description")}</label>
            <input
              className="setting-input"
              value={editing.description}
              onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              placeholder={tr(lang, "一句话说明这个模板的用途", "One line about this template")}
            />
            <label className="field-label mt-3">{tr(lang, "模板内容", "Template content")}</label>
            <textarea
              className="source-editor template-editor"
              value={editing.content}
              onChange={(e) => setEditing({ ...editing, content: e.target.value })}
              spellCheck={false}
            />
          </>
        )}
      </Modal>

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
        <input className="setting-input" value={useTitle} onChange={(e) => setUseTitle(e.target.value)} autoFocus />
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
        <input className="setting-input" value={copyName} onChange={(e) => setCopyName(e.target.value)} autoFocus />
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
  onToast,
}: {
  lang: Lang;
  notes: NoteSummary[];
  selected: string | null;
  onOpenNote: (path: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const center = selected && notes.some((note) => note.path === selected) ? selected : notes[0]?.path ?? null;
  const [depth, setDepth] = useState(2);
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [layoutTick, setLayoutTick] = useState(0);
  const load = () => {
    if (!center) {
      setGraph(null);
      return;
    }
    setLoading(true);
    void apiClient
      .graph(center, depth)
      .then(setGraph)
      .catch((err) => onToast(err instanceof Error ? err.message : "Graph unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, [center, depth, layoutTick]);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    if (!graph) return map;
    const centerNode = graph.nodes.find((node) => node.id === center);
    const others = graph.nodes.filter((node) => node.id !== center);
    if (centerNode) map.set(centerNode.id, { x: 420, y: 280 });
    others.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, others.length) + layoutTick * 0.35;
      const ring = index % 3 === 0 ? 190 : index % 3 === 1 ? 130 : 85;
      map.set(node.id, { x: 420 + Math.cos(angle) * ring, y: 280 + Math.sin(angle) * ring * 0.82 });
    });
    return map;
  }, [graph, center, layoutTick]);

  if (!center) {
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
        <div className="seg-control">
          <button type="button" className="active">{tr(lang, "局部图谱", "Local graph")}</button>
          <button type="button" disabled title={tr(lang, "即将推出", "Coming soon")}>
            {tr(lang, "全局图谱 · 即将推出", "Global graph · Coming soon")}
          </button>
        </div>
        <div className="graph-tools">
          <span>{tr(lang, "深度", "Depth")}</span>
          <input type="range" min={1} max={3} value={depth} onChange={(e) => setDepth(Number(e.target.value))} />
          <span>{depth}</span>
          <button type="button" className="btn btn-outline btn-xs" onClick={() => setLayoutTick((v) => v + 1)}>
            <RefreshCw className="size-3.5" /> {tr(lang, "重新布局", "Relayout")}
          </button>
        </div>
        <div className="graph-meta">
          {graph?.nodes.length ?? 0} {tr(lang, "个节点", "nodes")} · {graph?.edges.length ?? 0} {tr(lang, "条连线", "edges")}
        </div>
      </div>
      <div className="graph-canvas">
        {loading && <div className="graph-loading">{tr(lang, "加载中…", "Loading…")}</div>}
        {graph && (
          <svg viewBox="0 0 840 560" role="img" aria-label={tr(lang, "局部图谱", "Local graph")}>
            {graph.edges.map((edge, index) => {
              const from = positions.get(edge.source);
              const to = positions.get(edge.target);
              if (!from || !to) return null;
              return (
                <line
                  key={`${edge.source}-${edge.target}-${index}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={edge.status === "resolved" ? "var(--border-strong)" : "rgba(224,62,62,.35)"}
                  strokeWidth={1.4}
                />
              );
            })}
            {graph.nodes.map((node) => {
              const pos = positions.get(node.id);
              if (!pos) return null;
              const isCenter = node.id === center;
              const degree = graph.edges.filter((edge) => edge.source === node.id || edge.target === node.id).length;
              const radius = isCenter ? 15 : Math.min(11, 5 + degree * 1.2);
              return (
                <g
                  key={node.id}
                  className="graph-node"
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onClick={() => onOpenNote(node.id)}
                >
                  <circle r={radius} fill={isCenter ? "var(--brand1)" : node.resolved ? "var(--brand2)" : "var(--muted-foreground)"} />
                  <text y={radius + 15} textAnchor="middle">{node.title}</text>
                </g>
              );
            })}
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
      </div>
    </div>
  );
}

export { encodePath, HeartPulse, Check, X };
