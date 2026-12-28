import { useVaultContext, useNavigationContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useRef, useState } from "react";
import { Trash2, Upload, Search } from "lucide-react";
import { apiClient, assetUrl } from "@/lib/api";
import type { AttachmentInfo, AuditReport } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatBytes, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { ConfirmModal, Lens, Modal, SettingSelect } from "@/components/ui";
import { AttachmentsSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { emptyIconClass, emptyStateSmallClass } from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

export function AttachmentsView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const { lang, prefs } = usePreferences();
  const onRefresh = () => void vault.invalidateData();
  const onToast = useToast();
  const onOpenNote = navigation.openNote;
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
      .catch((err) => onToast(errorMessage(err, "Attachments unavailable"), "error"))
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
      onToast(errorMessage(err, "Upload failed"), "error");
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
          <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={() => inputRef.current?.click()}>
            <Upload className="size-3.5" /> {tr(lang, "上传附件", "Upload")}
          </Button>
          <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" disabled={orphanCount === 0} onClick={() => setCleanupConfirm(true)}>
            <Trash2 className="size-3.5" /> {tr(lang, `清理孤儿（${orphanCount}）`, `Clean orphans (${orphanCount})`)}
          </Button>
        </div>
      </div>
      {missing.length > 0 && (
        <div className="missing-assets-summary" role="status">
          <strong>{tr(lang, `缺失附件 ${missing.length} 个`, `${missing.length} missing attachment(s)`)}</strong>
          <span className="muted-text text-[12.5px] text-muted-foreground">
            {tr(lang, "笔记引用了不存在的文件：", "Notes reference files that do not exist:")}
          </span>
          {missing.slice(0, 6).map((item) => (
            <span key={item.id} className="missing-asset-item">
              <span className="mono">{item.target}</span>
              <Button variant="link" type="button" className="link-btn mono text-xs h-auto gap-[3px] p-0 font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(item.source_id)}>
                {item.source_id}
              </Button>
            </span>
          ))}
          {missing.length > 6 && (
            <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, `等 ${missing.length} 个，详见库健康`, `and ${missing.length - 6} more — see Vault health`)}</span>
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
        <span className="muted-text self-center text-[12.5px] text-muted-foreground">{tr(lang, `被引用 ${referencedCount}`, `${referencedCount} referenced`)}</span>
      </div>
      {showSkeleton && <AttachmentsSkeleton />}
      {!loading && visible.length === 0 && (
        <div className={emptyStateSmallClass}>
          <div className={emptyIconClass}>📎</div>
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
                <img src={assetUrl(item.path)} alt={item.path.split("/").pop() ?? item.path} loading="lazy" />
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
                    <Button variant="link" key={ref} type="button" className="link-btn mono text-xs h-auto gap-[3px] p-0 font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(ref)}>
                      {ref}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => setDeleteItem(item)}>
              <Trash2 className="size-3.5" />
            </Button>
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
            .catch((err) => onToast(errorMessage(err, "Delete failed"), "error"));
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
            <Lens className="preview-lens" src={assetUrl(previewItem.path)} alt={previewItem.path} />
            <p className="muted-text mt-2 text-[12.5px] text-muted-foreground">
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
            .catch((err) => onToast(errorMessage(err, "Cleanup failed"), "error"));
        }}
      />
    </div>
  );
}
