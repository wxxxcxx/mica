import { useVaultContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { TrashEntry } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { errorMessage } from "@/lib/errorMessage";
import { ConfirmModal } from "@/components/ui";
import { TrashSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { emptyIconClass, emptyStateSmallClass } from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

export function TrashView() {
  const vault = useVaultContext();
  const { lang, prefs } = usePreferences();
  const onRefresh = () => void vault.invalidateData();
  const onToast = useToast();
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
      .catch((err) => onToast(errorMessage(err, "Trash unavailable"), "error"))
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
        <Button variant="outline" type="button" className="btn btn-danger h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:rgba(224,62,62,0.4)] bg-card text-destructive shadow-none hover:bg-[rgba(224,62,62,0.08)] hover:text-destructive" disabled={entries.length === 0} onClick={() => setEmptyConfirm(true)}>
          <Trash2 className="size-3.5" /> {tr(lang, "清空回收站", "Empty trash")}
        </Button>
      </div>
      {showSkeleton && <TrashSkeleton />}
      {!loading && entries.length === 0 && (
        <div className={emptyStateSmallClass}>
          <div className={emptyIconClass}>🗑️</div>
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
            <Button variant="outline"
              type="button"
              className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
              onClick={() => {
                void apiClient
                  .restoreTrash(entry.id)
                  .then(() => {
                    load();
                    onRefresh();
                    onToast(tr(lang, "已恢复", "Restored"), "success");
                  })
                  .catch((err) => onToast(errorMessage(err, "Restore failed"), "error"));
              }}
            >
              <RotateCcw className="size-3.5" /> {tr(lang, "恢复", "Restore")}
            </Button>
            <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => setPurgeId(entry.id)}>
              <Trash2 className="size-3.5" />
            </Button>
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
            .catch((err) => onToast(errorMessage(err, "Delete failed"), "error"));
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
            .catch((err) => onToast(errorMessage(err, "Failed"), "error"));
        }}
      />
    </div>
  );
}
