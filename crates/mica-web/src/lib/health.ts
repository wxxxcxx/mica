import type { AuditReport } from "./types";

/**
 * The one health badge calibre used by the sidebar, top bar, home card,
 * settings entry and the health page itself.
 *
 * Isolated notes (no links in or out) are a subset of orphan notes (no
 * incoming links), so they are shown as their own section/stat but are
 * not counted twice here. Skipped-file diagnostics are likewise listed
 * on the health page without inflating the badge.
 */
export function healthIssueCount(report: AuditReport | null | undefined): number {
  if (!report) return 0;
  const s = report.summary;
  return (
    s.broken_link_count +
    s.ambiguous_link_count +
    s.orphan_count +
    s.missing_asset_count +
    s.diagnostic_count
  );
}
