import { useEffect, useState } from "react";
import { GitCommit, History, RefreshCw, RotateCcw, AlertTriangle, Check } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { HistoryCommit, HistoryRevisionContent, HistoryStatus } from "@/lib/types";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { formatDateTime } from "@/lib/format";
import { ConfirmModal, Modal } from "./ui";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { stripFrontmatter } from "@/lib/markdown";
import { diffLineCounts } from "@/lib/historyDiff";
import { HistorySkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { emptyIconClass } from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

export function HistoryModal({
  path,
  onBeforeRestore,
  onClose,
  onRestored,
}: {
  path: string | null;
  onBeforeRestore?: () => Promise<boolean>;
  onClose: () => void;
  onRestored: () => void;
}) {
  const { prefs, t } = usePreferences();
  const toast = useToast();
  const [status, setStatus] = useState<HistoryStatus | null>(null);
  const [commits, setCommits] = useState<HistoryCommit[]>([]);
  const [selectedRev, setSelectedRev] = useState<string | null>(null);
  const [revision, setRevision] = useState<HistoryRevisionContent | null>(null);
  const [loading, setLoading] = useState(false);
  const showSkeleton = useDelayedSkeleton(loading && !status);
  const [initializing, setInitializing] = useState(false);
  const [restoreRev, setRestoreRev] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [diff, setDiff] = useState<{ added: number; removed: number } | null>(null);

  const load = () => {
    if (!path) return;
    setLoading(true);
    void apiClient
      .historyStatus()
      .then((nextStatus) => {
        setStatus(nextStatus);
        if (!nextStatus.enabled) {
          setCommits([]);
          setSelectedRev(null);
          setRevision(null);
          return;
        }
        return apiClient.noteHistory(path, 50).then((items) => {
          setCommits(items);
          setSelectedRev((current) => current ?? items[0]?.rev ?? null);
        });
      })
      .catch(() => toast(t("版本历史暂时读不到。", "History is unavailable right now."), "error"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setStatus(null);
    setCommits([]);
    setRevision(null);
    setSelectedRev(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    if (!path || !selectedRev) {
      setRevision(null);
      setDiff(null);
      return;
    }
    let cancelled = false;
    const index = commits.findIndex((commit) => commit.rev === selectedRev);
    const previousRev = index >= 0 ? commits[index + 1]?.rev : undefined;
    void Promise.all([
      apiClient.noteRevision(path, selectedRev),
      previousRev
        ? apiClient.noteRevision(path, previousRev).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([content, previous]) => {
        if (cancelled) return;
        setRevision(content);
        setDiff(
          previous
            ? diffLineCounts(previous.content, content.content)
            : { added: content.content === "" ? 0 : content.content.split("\n").length, removed: 0 },
        );
      })
      .catch(() => {
        if (!cancelled) toast(t("这个旧版本暂时读不到。", "That version is unavailable right now."), "error");
      });
    return () => {
      cancelled = true;
    };
  }, [path, selectedRev, commits, t, toast]);

  async function initHistory() {
    setInitializing(true);
    try {
      const next = await apiClient.historyInit();
      setStatus(next);
      load();
      onRestored();
      toast(t("版本历史已开启", "Version history enabled"), "success");
    } catch (err) {
      toast(t("开启版本历史失败，请稍后重试。", "Could not enable history; try again later."), "error");
    } finally {
      setInitializing(false);
    }
  }

  async function restore() {
    if (!path || !restoreRev) return;
    setRestoring(true);
    try {
      if (onBeforeRestore && !(await onBeforeRestore())) return;
      const report = await apiClient.restoreRevision(path, restoreRev);
      setRestoreRev(null);
      onRestored();
      load();
      toast(
        report.pre_restore_commit
          ? t("已恢复到旧版本（当前修改已先自动记录）", "Restored (current edits were saved first)")
          : t("已恢复到旧版本", "Restored to older version"),
        "success",
      );
    } catch (err) {
      toast(t("恢复失败，请稍后重试。", "Restore failed; try again later."), "error");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <Modal
        open={!!path}
        title={t("版本历史", "Version history")}
        onClose={onClose}
        wide
        footer={
          <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={onClose}>
            {t("关闭", "Close")}
          </Button>
        }
      >
        {showSkeleton && <HistorySkeleton />}
        {status && !status.enabled && (
          <div className="history-off">
            <div className={emptyIconClass}><History className="size-7" /></div>
            <h3>{t("版本历史尚未开启", "Version history is off")}</h3>
            <p>
              {status.git_available
                ? t("开启后，停止编辑 5 分钟会自动记录一个版本；也可以随时查看和恢复旧版本。", "Once enabled, a version is recorded 5 minutes after you stop editing, and older versions can be restored.")
                : t("当前环境不支持版本历史，无法开启。", "Version history is not supported in this environment.")}
            </p>
            {(status.warnings ?? []).length > 0 && (
              <p className="history-warning">
                <AlertTriangle className="size-3.5" />{" "}
                {t("版本历史有需要注意的状态，请检查备份设置。", "Version history needs attention; check the backup settings.")}
              </p>
            )}
            <div className="flex gap-2 justify-center mt-3">
              <Button variant="default"
                type="button"
                className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
                disabled={!status.git_available || initializing}
                onClick={() => void initHistory()}
              >
                {initializing ? t("正在开启…", "Enabling…") : t("开启版本历史", "Enable version history")}
              </Button>
              <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={load}>
                <RefreshCw className="size-3.5" /> {t("刷新", "Refresh")}
              </Button>
            </div>
          </div>
        )}
        {status?.enabled && (
          <div className="history-layout">
            <div className="history-status-grid">
              <div className="history-stat">
                <span>{t("最近记录", "Latest version")}</span>
                <strong>{status.last_auto_commit_at ? formatDateTime(status.last_auto_commit_at, prefs) : t("尚无记录", "Not yet")}</strong>
              </div>
              <div className="history-stat">
                <span>{t("未记录修改", "Unrecorded changes")}</span>
                <strong>{status.dirty_files}</strong>
              </div>
              <div className="history-stat">
                <span>{t("远程推送", "Remote push")}</span>
                <strong className={status.last_push_error ? "text-[var(--destructive)]" : undefined}>
                  {status.last_push_error
                    ? t("上次备份失败", "Last backup failed")
                    : t("无错误", "No errors")}
                </strong>
              </div>
              {status.in_progress_op && (
                <div className="history-stat warn">
                  <span>{t("版本历史状态", "History state")}</span>
                  <strong>{t("有未完成的操作", "Operation in progress")}</strong>
                </div>
              )}
            </div>
            {(status.warnings ?? []).length > 0 && (
              <div className="history-warnings">
                <div className="history-warning">
                  <AlertTriangle className="size-3.5" />{" "}
                  {t("版本历史有需要注意的状态，请检查备份设置。", "Version history needs attention; check the backup settings.")}
                </div>
              </div>
            )}
            <div className="history-columns">
              <div className="history-commits">
                <div className="history-col-head">
                  <span>{t("版本记录", "Versions")}</span>
                  <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={load} disabled={loading}>
                    <RefreshCw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
                  </Button>
                </div>
                {commits.length === 0 && (
                  <p className="muted-text p-2 text-[12.5px] text-muted-foreground">{t("这篇笔记还没有历史记录。", "No history for this note yet.")}</p>
                )}
                {commits.map((commit) => (
                  <button
                    key={commit.rev}
                    type="button"
                    className={selectedRev === commit.rev ? "history-commit active" : "history-commit"}
                    onClick={() => setSelectedRev(commit.rev)}
                  >
                    <GitCommit className="size-3.5" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{commit.message}</span>
                      <span className="block text-xs text-[var(--muted-foreground)]">
                        {commit.short_rev} · {commit.author_name} · {formatDateTime(commit.timestamp, prefs)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              <div className="history-preview">
                <div className="history-col-head">
                  <span>
                    {revision
                      ? `${t("旧版本预览", "Preview")} · ${revision.rev.slice(0, 8)}`
                      : t("旧版本预览", "Preview")}
                  </span>
                  {diff && (
                    <span className="history-diff-counts" title={t("与上一个版本相比", "Compared with the previous version")}>
                      <span className="diff-added">+{diff.added}</span>{" "}
                      <span className="diff-removed">−{diff.removed}</span>
                    </span>
                  )}
                  {selectedRev && (
                    <Button variant="outline" type="button" className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs" onClick={() => setRestoreRev(selectedRev)}>
                      <RotateCcw className="size-3.5" /> {t("恢复到此版本", "Restore this version")}
                    </Button>
                  )}
                </div>
                {revision ? (
                  <div className="history-content history-rendered">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {stripFrontmatter(revision.content)}
                    </ReactMarkdown>
                  </div>
                ) : (
                  <p className="muted-text p-2 text-[12.5px] text-muted-foreground">{t("选择一个版本查看当时的内容。", "Pick a version to view the note at that time.")}</p>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
      <ConfirmModal
        open={!!restoreRev}
        title={t("恢复到旧版本", "Restore older version")}
        message={t(
          "恢复会覆盖当前笔记内容；如果当前有未提交的修改，会先自动记录一个版本。确定继续吗？",
          "Restoring replaces the current note content. Uncommitted edits are recorded first. Continue?",
        )}
        confirmLabel={restoring ? t("恢复中…", "Restoring…") : t("确认恢复", "Restore")}
        onClose={() => setRestoreRev(null)}
        onConfirm={() => void restore()}
      />
      <span className="sr-only"><Check className="size-3" /></span>
    </>
  );
}
