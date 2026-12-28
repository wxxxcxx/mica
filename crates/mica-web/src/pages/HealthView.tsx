import { useVaultContext, useNavigationContext } from "@/app/context";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api";
import type { AuditReport } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { healthIssueCount } from "@/lib/health";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { useReducedMotion } from "motion/react";
import { ConfirmModal } from "@/components/ui";
import { NumberTicker } from "@/components/ui/number-ticker";
import { HealthSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import {
  emptyIconClass,
  emptyStateSmallClass,
  statCardClass,
  statGridClass,
  statLabelClass,
  statNumClass,
} from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

type RepairPrompt = {
  issueId: string;
  action: string;
  title: string;
  message: string;
};

export function HealthView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const { lang } = useTranslation();
  const onOpenNote = navigation.openNote;
  const onRefresh = () => void vault.invalidateData();
  const onToast = useToast();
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
      .catch((err) => onToast(errorMessage(err, "Health check unavailable"), "error"))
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
      onToast(errorMessage(err, "Repair failed"), "error");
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
      {showSkeleton && <HealthSkeleton />}
      {report && (
        <>
          <div className={cn(statGridClass, "health-stats")}>
            <HealthStat label={tr(lang, "笔记总数", "Notes")} value={report.summary.total_notes} />
            <HealthStat label={tr(lang, "死链", "Broken links")} value={report.summary.broken_link_count} warn={report.summary.broken_link_count > 0} />
            <HealthStat label={tr(lang, "歧义链接", "Ambiguous links")} value={report.summary.ambiguous_link_count} warn={report.summary.ambiguous_link_count > 0} />
            <HealthStat label={tr(lang, "孤儿笔记", "Orphan notes")} value={report.summary.orphan_count} warn={report.summary.orphan_count > 0} />
            <HealthStat label={tr(lang, "孤立笔记（孤儿子集）", "Isolated (subset of orphans)")} value={report.summary.isolated_count} />
            <HealthStat label={tr(lang, "缺失附件", "Missing assets")} value={report.summary.missing_asset_count} warn={report.summary.missing_asset_count > 0} />
            <HealthStat label={tr(lang, "解析错误", "Parse errors")} value={report.summary.diagnostic_count} warn={report.summary.diagnostic_count > 0} />
          </div>
          {healthIssueCount(report) === 0 && (report.file_diagnostics?.length ?? 0) === 0 && (
            <div className={emptyStateSmallClass}>
              <div className={emptyIconClass}>✅</div>
              <h3>{tr(lang, "库很健康", "Vault is healthy")}</h3>
              <p>{tr(lang, "没有死链、孤儿、缺失附件或解析错误。", "No broken links, orphans, missing attachments or parse errors.")}</p>
            </div>
          )}
          <HealthSection title={tr(lang, "死链", "Broken links")} count={report.broken_links.length}>
            {report.broken_links.map((item) => (
              <div key={item.id} className="health-row">
                <Button variant="link" type="button" className="link-btn mono h-auto gap-[3px] p-0 text-xs font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</Button>
                <span className="mono text-xs">{item.raw_target}</span>
                <div className="health-actions">
                  <Button variant="outline"
                    type="button"
                    className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "remove-link",
                      title: tr(lang, "移除死链", "Remove broken link"),
                      message: tr(lang, `会移除 ${item.source_id} 中指向「${item.raw_target}」的链接，保留链接文字。`, `Removes the link to “${item.raw_target}” in ${item.source_id} while keeping its text.`),
                    })}
                  >
                    {tr(lang, "移除链接", "Remove link")}
                  </Button>
                  <Button variant="outline"
                    type="button"
                    className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "create-note",
                      title: tr(lang, "创建目标笔记", "Create target note"),
                      message: tr(lang, `会创建缺失的目标笔记「${item.raw_target}」。`, `Creates the missing target note “${item.raw_target}”.`),
                    })}
                  >
                    {tr(lang, "创建目标笔记", "Create note")}
                  </Button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "歧义链接", "Ambiguous links")} count={report.ambiguous_links.length}>
            {report.ambiguous_links.map((item) => (
              <div key={item.id} className="health-row">
                <Button variant="link" type="button" className="link-btn mono h-auto gap-[3px] p-0 text-xs font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</Button>
                <span className="mono text-xs">{item.raw_target} → {item.candidates.join(", ")}</span>
                <div className="health-actions">
                  <Button variant="outline"
                    type="button"
                    className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "full-path",
                      title: tr(lang, "改为全路径链接", "Use full-path link"),
                      message: tr(lang, `会把链接改为指向「${item.candidates[0] ?? item.raw_target}」的全路径。`, `Rewrites the link to the full path of “${item.candidates[0] ?? item.raw_target}”.`),
                    })}
                  >
                    {tr(lang, "改为全路径", "Use full path")}
                  </Button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "孤儿笔记", "Orphan notes")} count={report.orphan_notes.length}>
            {(report.orphan_issues ?? report.orphan_notes.map((id) => ({ id: `orphan:${id}:`, note_id: id }))).map((issue) => (
              <div key={issue.id} className="health-row">
                <Button variant="link" type="button" className="link-btn mono h-auto gap-[3px] p-0 text-xs font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(issue.note_id)}>{issue.note_id}</Button>
                <div className="health-actions">
                  <Button variant="outline"
                    type="button"
                    className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                    onClick={() => setRepairPrompt({
                      issueId: issue.id,
                      action: "dismiss",
                      title: tr(lang, "标记为已处理", "Mark as handled"),
                      message: tr(lang, `暂时忽略「${issue.note_id}」的孤儿提示；笔记内容变化后会重新检查。`, `Dismiss the orphan warning for “${issue.note_id}”; it returns if the note content changes.`),
                    })}
                  >
                    {tr(lang, "标记已处理", "Dismiss")}
                  </Button>
                </div>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "孤立笔记", "Isolated notes")} count={report.isolated_notes.length}>
            {report.isolated_notes.map((id) => (
              <div key={id} className="health-row">
                <Button variant="link" type="button" className="link-btn mono h-auto gap-[3px] p-0 text-xs font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(id)}>{id}</Button>
              </div>
            ))}
          </HealthSection>
          <HealthSection title={tr(lang, "缺失附件", "Missing assets")} count={report.missing_assets.length}>
            {report.missing_assets.map((item) => (
              <div key={item.id} className="health-row">
                <Button variant="link" type="button" className="link-btn mono h-auto gap-[3px] p-0 text-xs font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(item.source_id)}>{item.source_id}</Button>
                <span className="mono text-xs">{item.target}</span>
                <div className="health-actions">
                  <Button variant="outline"
                    type="button"
                    className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                    onClick={() => setRepairPrompt({
                      issueId: item.id,
                      action: "remove-reference",
                      title: tr(lang, "移除缺失引用", "Remove missing reference"),
                      message: tr(lang, `会从 ${item.source_id} 中移除对「${item.target}」的引用。`, `Removes the reference to “${item.target}” from ${item.source_id}.`),
                    })}
                  >
                    {tr(lang, "移除引用", "Remove reference")}
                  </Button>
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
    <div className={cn(statCardClass, warn && "warn")}>
      <div className={statNumClass}>
        {reducedMotion ? value.toLocaleString() : <NumberTicker value={value} className="tracking-normal text-inherit dark:text-inherit" />}
      </div>
      <div className={statLabelClass}>{label}</div>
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
