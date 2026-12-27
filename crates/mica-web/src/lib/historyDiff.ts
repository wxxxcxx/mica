/**
 * Line-level added/removed counts between two note revisions, via an
 * LCS over lines. Revision contents are note-sized, but the DP table is
 * capped: very large inputs fall back to a multiset comparison so the
 * history modal never janks on a huge note.
 */
export function diffLineCounts(
  before: string,
  after: string,
): { added: number; removed: number } {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  if (a.length * b.length > 400_000) {
    const counts = new Map<string, number>();
    for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1);
    let added = 0;
    for (const line of b) {
      const left = counts.get(line) ?? 0;
      if (left > 0) counts.set(line, left - 1);
      else added += 1;
    }
    let removed = 0;
    for (const left of counts.values()) removed += left;
    return { added, removed };
  }
  // Trim common prefix/suffix first; typical edits touch a few lines.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const dp: number[] = new Array(midB.length + 1).fill(0);
  for (let i = 1; i <= midA.length; i += 1) {
    let prev = 0;
    for (let j = 1; j <= midB.length; j += 1) {
      const saved = dp[j];
      dp[j] =
        midA[i - 1] === midB[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = saved;
    }
  }
  const common = dp[midB.length];
  return { added: midB.length - common, removed: midA.length - common };
}
