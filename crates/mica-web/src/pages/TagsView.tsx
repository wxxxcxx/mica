import { useVaultContext, useNavigationContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Check,
  ChevronDown,
  Hash,
  Pencil,
  Search,
  Trash2,
  Merge,
  SlidersHorizontal,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { TagMetadata, TagOpPlan } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { ConfirmModal, Modal, Segmented } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { TagRowsSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { emptyIconClass, emptyStateSmallClass } from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

type SortKey = "usage" | "name" | "recent" | "family";
type FilterKey = "all" | "tidy" | "nested" | "parent";
type PreviewState = {
  title: string;
  plan: TagOpPlan;
  execute: () => Promise<unknown>;
};

/** 待整理: directly used on at most this many notes (design). */
const TIDY_MAX = 2;

type TagRow = {
  tag: TagMetadata;
  depth: number;
  parent: string;
  root: string;
  children: TagMetadata[];
  descendants: number;
};

function buildRows(tags: TagMetadata[]): TagRow[] {
  return tags.map((tag) => {
    const parts = tag.tag.split("/");
    const prefix = `${tag.tag.toLowerCase()}/`;
    const children = tags.filter((item) => {
      const lower = item.tag.toLowerCase();
      return lower.startsWith(prefix) && !lower.slice(prefix.length).includes("/");
    });
    return {
      tag,
      depth: parts.length - 1,
      parent: parts.length > 1 ? parts.slice(0, -1).join("/") : "",
      root: parts[0] ?? tag.tag,
      children,
      descendants: tags.filter((item) => item.tag.toLowerCase().startsWith(prefix)).length,
    };
  });
}

/**
 * Family-block ordering (design): families are placed as blocks, inside a
 * block depth-first so children sit right under their parent. A child
 * whose parent was filtered out becomes its own block head.
 */
function orderFamilies(
  rows: TagRow[],
  familyCmp: (a: TagRow, b: TagRow) => number,
  siblingCmp: (a: TagRow, b: TagRow) => number,
): TagRow[] {
  const groups = new Map<string, TagRow[]>();
  for (const row of rows) {
    const key = row.root.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const ordered: TagRow[] = [];
  const groupList = [...groups.values()].sort((a, b) => familyCmp(a[0], b[0]));
  for (const group of groupList) {
    const present = new Set(group.map((row) => row.tag.tag.toLowerCase()));
    const emitted = new Set<string>();
    const emit = (row: TagRow) => {
      const key = row.tag.tag.toLowerCase();
      if (emitted.has(key)) return;
      emitted.add(key);
      ordered.push(row);
      group
        .filter((child) => child.parent.toLowerCase() === key)
        .sort(siblingCmp)
        .forEach(emit);
    };
    group
      .filter((row) => !row.parent || !present.has(row.parent.toLowerCase()))
      .sort(siblingCmp)
      .forEach(emit);
    group.filter((row) => !emitted.has(row.tag.tag.toLowerCase())).sort(siblingCmp).forEach(emit);
  }
  return ordered;
}

function highlightName(name: string, query: string): React.ReactNode {
  const q = query.trim().replace(/^#/, "").toLowerCase();
  if (!q) return name;
  const index = name.toLowerCase().indexOf(q);
  if (index === -1) return name;
  return (
    <>
      {name.slice(0, index)}
      <mark>{name.slice(index, index + q.length)}</mark>
      {name.slice(index + q.length)}
    </>
  );
}

export function TagsView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const { notes, tags } = vault;
  const { lang, prefs } = usePreferences();
  const onOpenTag = navigation.openTagSearch;
  const onOpenNote = navigation.openNote;
  const onToast = useToast();
  const loading = !vault.collectionReady.tags;
  const showSkeleton = useDelayedSkeleton(loading && tags.length === 0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("usage");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [renameState, setRenameState] = useState<{ tag: string; value: string } | null>(null);
  const [mergeState, setMergeState] = useState<{ sources: string[]; target: string } | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [batchDelete, setBatchDelete] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  // Selection only names tags that still exist after a reload.
  useEffect(() => {
    setSelected((current) => {
      const next = new Set([...current].filter((tag) => tags.some((item) => item.tag === tag)));
      return next.size === current.size ? current : next;
    });
  }, [tags]);

  const tagsError = vault.collectionError.tags;
  const reportedError = useRef<Error | null>(null);
  useEffect(() => {
    if (tagsError && reportedError.current !== tagsError) {
      reportedError.current = tagsError;
      onToast(errorMessage(tagsError, "Tags unavailable"), "error");
    }
  }, [tagsError, onToast]);

  const allRows = useMemo(() => buildRows(tags), [tags]);
  const maxFamily = Math.max(0, ...tags.map((tag) => tag.family_total));

  const { rows, counts } = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, "");
    const searched = allRows.filter((row) => !q || row.tag.tag.toLowerCase().includes(q));
    const counts: Record<FilterKey, number> = {
      all: searched.length,
      tidy: searched.filter((row) => row.tag.count <= TIDY_MAX).length,
      nested: searched.filter((row) => row.depth > 0).length,
      parent: searched.filter((row) => row.children.length > 0).length,
    };
    const filtered = searched.filter((row) => {
      if (filter === "tidy") return row.tag.count <= TIDY_MAX;
      if (filter === "nested") return row.depth > 0;
      if (filter === "parent") return row.children.length > 0;
      return true;
    });
    const byName = (a: TagRow, b: TagRow) => a.tag.tag.localeCompare(b.tag.tag);
    let ordered: TagRow[];
    if (sort === "name") {
      ordered = [...filtered].sort(byName);
    } else if (sort === "recent") {
      ordered = [...filtered].sort(
        (a, b) =>
          (b.tag.last_used ?? "").localeCompare(a.tag.last_used ?? "") ||
          b.tag.family_total - a.tag.family_total ||
          byName(a, b),
      );
    } else if (sort === "family") {
      ordered = orderFamilies(
        filtered,
        (a, b) => a.root.localeCompare(b.root),
        byName,
      );
    } else {
      // Usage: family blocks by total use, children stay with parents.
      const rootTotal = new Map<string, number>();
      for (const row of allRows) {
        const key = row.root.toLowerCase();
        rootTotal.set(key, Math.max(rootTotal.get(key) ?? 0, row.tag.family_total));
      }
      ordered = orderFamilies(
        filtered,
        (a, b) =>
          (rootTotal.get(b.root.toLowerCase()) ?? 0) - (rootTotal.get(a.root.toLowerCase()) ?? 0) ||
          a.root.localeCompare(b.root),
        (a, b) => b.tag.family_total - a.tag.family_total || byName(a, b),
      );
    }
    return { rows: ordered, counts };
  }, [allRows, query, filter, sort]);

  const totalUses = tags.reduce((sum, tag) => sum + tag.count, 0);
  const nestedCount = tags.filter((tag) => tag.tag.includes("/")).length;
  const tidyTags = allRows
    .filter((row) => row.tag.count <= TIDY_MAX)
    .sort((a, b) => a.tag.count - b.tag.count || a.tag.tag.localeCompare(b.tag.tag));

  // Parent/child linkage: relatives of the hovered/focused row light up,
  // and the expanded row's relatives stay lit.
  const relativesOf = (name: string | null): Set<string> => {
    if (!name) return new Set();
    const row = allRows.find((item) => item.tag.tag.toLowerCase() === name.toLowerCase());
    if (!row) return new Set();
    const names = new Set(row.children.map((child) => child.tag.toLowerCase()));
    if (row.parent) names.add(row.parent.toLowerCase());
    return names;
  };
  const hotRelatives = relativesOf(hot);
  const expandedRelatives = relativesOf(expanded);

  function toggleSelect(tag: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  async function startPreview(title: string, planPromise: Promise<TagOpPlan | unknown>, execute: () => Promise<unknown>) {
    try {
      const plan = (await planPromise) as TagOpPlan;
      setPreview({ title, plan, execute });
    } catch (err) {
      onToast(errorMessage(err, "Preview failed"), "error");
    }
  }

  function startRename(tag: string, value: string) {
    const target = value.trim().replace(/^#/, "");
    if (!target || target === tag) {
      setRenameState(null);
      return;
    }
    const exists = tags.some((item) => item.tag.toLowerCase() === target.toLowerCase() && item.tag !== tag);
    if (exists) {
      void startPreview(
        tr(lang, `重命名冲突，转为合并到 #${target}`, `Rename conflicts — merge into #${target}`),
        apiClient.mergeTags([tag], target, true),
        () => apiClient.mergeTags([tag], target, false),
      );
    } else {
      void startPreview(
        tr(lang, `重命名 #${tag} → #${target}`, `Rename #${tag} → #${target}`),
        apiClient.renameTag(tag, target, true),
        () => apiClient.renameTag(tag, target, false),
      );
    }
    setRenameState(null);
  }

  function startMerge(sources: string[], target: string) {
    const cleanTarget = target.trim().replace(/^#/, "");
    const cleanSources = sources.filter((source) => source !== cleanTarget);
    if (!cleanTarget || cleanSources.length === 0) {
      onToast(tr(lang, "请填写合并到的目标标签", "Enter a target tag"), "error");
      return;
    }
    setMergeState(null);
    void startPreview(
      tr(lang, `合并 ${cleanSources.map((s) => `#${s}`).join("、")} → #${cleanTarget}`, `Merge ${cleanSources.map((s) => `#${s}`).join(", ")} → #${cleanTarget}`),
      apiClient.mergeTags(cleanSources, cleanTarget, true),
      () => apiClient.mergeTags(cleanSources, cleanTarget, false),
    );
  }

  function startDelete(tag: string) {
    void startPreview(
      tr(lang, `删除标签 #${tag}`, `Delete tag #${tag}`),
      apiClient.deleteTag(tag, true),
      () => apiClient.deleteTag(tag, false),
    );
  }

  async function executePreview() {
    if (!preview) return;
    setBusy(true);
    try {
      await preview.execute();
      setPreview(null);
      setSelected(new Set());
      void vault.invalidateData(["tags", "notes", "audit"]);
      onToast(tr(lang, "标签整理已完成", "Tag changes applied"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Operation failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function executeBatchDelete() {
    if (!batchDelete) return;
    setBusy(true);
    try {
      for (const tag of batchDelete) {
        await apiClient.deleteTag(tag, false);
      }
      setBatchDelete(null);
      setSelected(new Set());
      void vault.invalidateData(["tags", "notes", "audit"]);
      onToast(tr(lang, `已删除 ${batchDelete.length} 个标签`, `Removed ${batchDelete.length} tag(s)`), "success");
    } catch (err) {
      onToast(errorMessage(err, "Delete failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  function renderDetail(row: TagRow) {
    const { tag } = row;
    const taggedNotes = notes
      .filter((note) =>
        note.tags.some(
          (item) =>
            item.toLowerCase() === tag.tag.toLowerCase() ||
            item.toLowerCase().startsWith(`${tag.tag.toLowerCase()}/`),
        ),
      )
      .sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""))
      .slice(0, 8);
    return (
      <div className="tag-detail">
        <div className="tag-detail-meta">
          <span>
            {tr(lang, "自身", "Direct")} <strong>{tag.count}</strong> {tr(lang, "篇", "notes")}
          </span>
          {row.descendants > 0 && (
            <span>
              {tr(lang, "含子标签", "Incl. nested")} <strong>{tag.family_total}</strong>{" "}
              {tr(lang, "篇次", "uses")} · {row.descendants} {tr(lang, "个子标签", "nested tag(s)")}
            </span>
          )}
          {tag.last_used && (
            <span>
              {tr(lang, "最近使用", "Last used")} {formatDisplay(tag.last_used, prefs)}
            </span>
          )}
          {row.parent && (
            <span>
              {tr(lang, "上级", "Parent")}{" "}
              <button type="button" className="tag-link" onClick={() => onOpenTag(row.parent)}>
                #{row.parent}
              </button>
            </span>
          )}
          {row.children.length > 0 && (
            <span className="tag-detail-children">
              {tr(lang, "子标签", "Children")}{" "}
              {row.children.map((child) => (
                <button
                  key={child.tag}
                  type="button"
                  className="tag-link"
                  onClick={() => onOpenTag(child.tag)}
                >
                  #{child.tag}
                </button>
              ))}
            </span>
          )}
        </div>
        {taggedNotes.length > 0 && (
          <div className="tag-detail-notes">
            {taggedNotes.map((note) => (
              <button
                key={note.path}
                type="button"
                className="tag-detail-note"
                onClick={() => onOpenNote(note.path)}
              >
                <span className="truncate">{note.title || note.path}</span>
                <span className="tag-row-meta">
                  {formatDisplay(note.updated ?? note.created ?? "", prefs)}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="tag-detail-actions">
          <Button variant="outline"
            type="button"
            className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
            onClick={() => setRenameState({ tag: tag.tag, value: tag.tag })}
          >
            <Pencil className="size-3.5" /> {tr(lang, "重命名", "Rename")}
          </Button>
          <Button variant="outline"
            type="button"
            className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
            onClick={() => setMergeState({ sources: [tag.tag], target: "" })}
          >
            <Merge className="size-3.5" /> {tr(lang, "合并到其他标签", "Merge into…")}
          </Button>
          <Button variant="ghost"
            type="button"
            className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
            onClick={() => startDelete(tag.tag)}
          >
            <Trash2 className="size-3.5" /> {tr(lang, "删除标签（只摘标签）", "Delete tag (tag only)")}
          </Button>
          <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => onOpenTag(tag.tag)}>
            <Search className="size-3.5" /> {tr(lang, "搜索此标签", "Search this tag")}
          </Button>
        </div>
      </div>
    );
  }

  let lastRoot: string | null = null;

  return (
    <div className="utility tags-workbench">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "标签管理", "Tags")}</h1>
          <p>
            {tr(
              lang,
              "找标签、看用量、改名、合并、清理低频都在这一页：点标签名打开标签搜索，点「管理」在行内展开笔记与操作。改父标签时子标签跟随，删除只摘标签，不删笔记。",
              "Find tags, see usage, rename, merge and clean up low-use tags here. Click a tag to search it; “Manage” expands its notes and actions inline. Renaming a parent moves its children; deleting removes only the tag, never notes.",
            )}
          </p>
        </div>
        <div className="tag-summary">
          <Badge variant="secondary" className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">{tags.length} {tr(lang, "个标签", "tags")}</Badge>
          <Badge variant="secondary" className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">{totalUses} {tr(lang, "次使用", "uses")}</Badge>
          {nestedCount > 0 && (
            <Badge variant="secondary" className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">{nestedCount} {tr(lang, "个嵌套", "nested")}</Badge>
          )}
          <Badge variant="secondary" className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">
            {tr(lang, `待整理（≤${TIDY_MAX} 篇）`, `To tidy (≤${TIDY_MAX})`)} {tidyTags.length}
          </Badge>
        </div>
      </div>

      {tidyTags.length > 0 && filter !== "tidy" && (
        <div className="tag-insight">
          <span>
            {tr(
              lang,
              `有 ${tidyTags.length} 个标签只标注了 ≤${TIDY_MAX} 篇：`,
              `${tidyTags.length} tag(s) are used on ≤${TIDY_MAX} notes:`,
            )}
          </span>
          {tidyTags.slice(0, 4).map((row) => (
            <button
              key={row.tag.tag}
              type="button"
              className="tag-link"
              onClick={() => onOpenTag(row.tag.tag)}
            >
              #{row.tag.tag} <span className="tag-row-meta">{row.tag.count}</span>
            </button>
          ))}
          {tidyTags.length > 4 && <span>{tr(lang, "等", "…")}</span>}
          <span className="muted-text text-[12.5px] text-muted-foreground">
            {tr(lang, "低频标签往往是同义词或一次性标记，合并或删除能让标签更干净。", "Low-use tags are often synonyms or one-offs; merging or removing them keeps tags clean.")}
          </span>
          <Button variant="outline"
            type="button"
            className="btn btn-outline btn-xs ml-auto h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
            onClick={() => {
              setFilter("tidy");
              setQuery("");
            }}
          >
            {tr(lang, "查看待整理", "View to-tidy")}
          </Button>
        </div>
      )}

      <div className="tag-toolbar">
        <div className="sc-search">
          <Search className="size-3.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(lang, "过滤标签名，如 rust 或 前端…", "Filter by tag name…")}
            aria-label={tr(lang, "搜索标签", "Search tags")}
          />
        </div>
        <Segmented
          label={tr(lang, "标签排序", "Sort tags")}
          value={sort}
          onChange={setSort}
          options={[
            { value: "usage", label: tr(lang, "按用量", "Usage") },
            { value: "name", label: tr(lang, "按名称", "Name") },
            { value: "recent", label: tr(lang, "最近使用", "Recent") },
            { value: "family", label: tr(lang, "按家族", "Family") },
          ]}
        />
        {selected.size > 0 && (
          <div className="batch-bar">
            <span>{tr(lang, `已选 ${selected.size} 项`, `${selected.size} selected`)}</span>
            <Button variant="outline"
              type="button"
              className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
              onClick={() => setMergeState({ sources: [...selected], target: "" })}
            >
              <Merge className="size-3.5" /> {tr(lang, "批量合并", "Merge")}
            </Button>
            <Button variant="outline"
              type="button"
              className="btn btn-danger btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:rgba(224,62,62,0.4)] bg-card text-destructive shadow-none hover:bg-[rgba(224,62,62,0.08)] hover:text-destructive h-[27px] px-2 text-xs"
              onClick={() => setBatchDelete([...selected])}
            >
              <Trash2 className="size-3.5" /> {tr(lang, "批量删除", "Delete")}
            </Button>
            <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => setSelected(new Set())}>
              {tr(lang, "取消选择", "Clear")}
            </Button>
          </div>
        )}
      </div>
      <div className="tag-filters" role="group" aria-label={tr(lang, "标签筛选", "Filter tags")}>
        <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "筛选", "Filter")}</span>
        {(
          [
            ["all", tr(lang, "全部", "All")],
            ["tidy", tr(lang, "待整理", "To tidy")],
            ["nested", tr(lang, "嵌套", "Nested")],
            ["parent", tr(lang, "有子标签", "Has children")],
          ] as [FilterKey, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={cn("tag-filter", filter === key && "active")}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label} <span className="tag-filter-count">{counts[key]}</span>
          </button>
        ))}
        <span className="tag-row-meta ml-auto">
          {tr(lang, `显示 ${rows.length} / ${tags.length} 个标签`, `Showing ${rows.length} / ${tags.length} tags`)}
        </span>
      </div>

      {showSkeleton && <TagRowsSkeleton />}
      {!loading && rows.length === 0 && (
        <div className={emptyStateSmallClass}>
          <div className={emptyIconClass}><Hash className="size-7" /></div>
          <h3>
            {tags.length === 0
              ? tr(lang, "还没有标签", "No tags yet")
              : query
                ? tr(lang, `没有匹配「${query.trim()}」的标签`, `No tags match “${query.trim()}”`)
                : tr(lang, "当前筛选下没有标签", "No tags under this filter")}
          </h3>
          {tags.length > 0 && (
            <Button variant="outline"
              type="button"
              className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              {tr(lang, "清除搜索与筛选", "Clear search and filters")}
            </Button>
          )}
        </div>
      )}

      <div
        className="tag-list"
        onMouseLeave={() => setHot(null)}
        onBlur={() => setHot(null)}
      >
        {rows.map((row) => {
          const { tag } = row;
          const isSelected = selected.has(tag.tag);
          const isExpanded = expanded === tag.tag;
          const lower = tag.tag.toLowerCase();
          const pct = maxFamily ? Math.max(3, Math.round((tag.family_total / maxFamily) * 100)) : 0;
          const showFamilyHead = sort === "family" && row.root.toLowerCase() !== lastRoot;
          if (showFamilyHead) lastRoot = row.root.toLowerCase();
          const familyRows = allRows.filter((item) => item.root.toLowerCase() === row.root.toLowerCase());
          const hasRoot = familyRows.some((item) => item.tag.tag === row.root);
          return (
            <Fragment key={tag.tag}>
              {showFamilyHead && (
                <div className="tag-family-head tag-list-family-head">
                  <SlidersHorizontal className="size-3.5" />
                  <button type="button" className="tag-link" onClick={() => onOpenTag(row.root)}>
                    #{row.root}
                  </button>
                  <span>
                    {tr(
                      lang,
                      `家族 · ${familyRows.length} 个标签 · 共 ${Math.max(...familyRows.map((item) => item.tag.family_total))} 篇次`,
                      `Family · ${familyRows.length} tag(s) · ${Math.max(...familyRows.map((item) => item.tag.family_total))} uses`,
                    )}
                    {!hasRoot &&
                      tr(lang, " · 根标签未直接使用，只作层级前缀", " · root unused, prefix only")}
                  </span>
                </div>
              )}
              <div
                className={cn(
                  "tag-row",
                  isSelected && "selected",
                  isExpanded && "expanded",
                  expandedRelatives.has(lower) && "rel-linked",
                  hotRelatives.has(lower) && "rel-hot",
                )}
                style={{ "--tag-depth": row.depth } as CSSProperties}
                onMouseEnter={() => setHot(tag.tag)}
                onFocus={() => setHot(tag.tag)}
              >
                <button
                  type="button"
                  className={cn("tag-check", isSelected && "on")}
                  aria-pressed={isSelected}
                  aria-label={tr(lang, `选择 #${tag.tag}`, `Select #${tag.tag}`)}
                  onClick={() => toggleSelect(tag.tag)}
                >
                  {isSelected && <Check className="size-3" />}
                </button>
                <div className="tag-name-cell">
                  <button
                    type="button"
                    className={cn("tag-name-link", row.depth > 0 && "child")}
                    onClick={() => onOpenTag(tag.tag)}
                    title={tr(lang, "点击搜索该标签", "Click to search this tag")}
                  >
                    {query.trim() ? (
                      <>#{highlightName(tag.tag, query)}</>
                    ) : row.parent ? (
                      <>
                        <span className="tag-seg-parent">#{row.parent}/</span>
                        <span className="tag-seg-leaf">{tag.tag.slice(row.parent.length + 1)}</span>
                      </>
                    ) : (
                      <>#{tag.tag}</>
                    )}
                  </button>
                  {tag.count <= TIDY_MAX && (
                    <span className="tag-tidy-mark">
                      {tr(lang, `待整理 · 只标 ${tag.count} 篇`, `To tidy · only ${tag.count} note(s)`)}
                    </span>
                  )}
                </div>
                <div className="tag-usage">
                  <span className="tag-usage-num">
                    <strong>{tag.family_total}</strong>{" "}
                    {row.descendants > 0
                      ? tr(lang, `篇次（含子标签）· 自身 ${tag.count} 篇`, `uses (incl. nested) · ${tag.count} direct`)
                      : tr(lang, "篇", "notes")}
                  </span>
                  <span className="tag-usage-bar" aria-hidden="true">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                </div>
                <span className="tag-row-meta tag-recent">
                  {tag.last_used
                    ? `${tr(lang, "最近使用", "Last used")} ${formatDisplay(tag.last_used, prefs)}`
                    : tr(lang, "未使用", "Unused")}
                </span>
                <Button variant="outline"
                  type="button"
                  className="btn btn-outline btn-xs tag-manage-btn h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                  aria-expanded={isExpanded}
                  aria-label={tr(
                    lang,
                    `${isExpanded ? "收起" : "管理"}标签 #${tag.tag}`,
                    `${isExpanded ? "Collapse" : "Manage"} tag #${tag.tag}`,
                  )}
                  onClick={() => setExpanded(isExpanded ? null : tag.tag)}
                >
                  {isExpanded ? tr(lang, "收起", "Collapse") : tr(lang, "管理", "Manage")}
                  <ChevronDown className={cn("size-3.5", isExpanded && "rotate-180")} />
                </Button>
              </div>
              {isExpanded && renderDetail(row)}
            </Fragment>
          );
        })}
      </div>

      <Modal
        open={!!renameState}
        title={tr(lang, "重命名标签", "Rename tag")}
        subtitle={renameState ? `#${renameState.tag}` : undefined}
        onClose={() => setRenameState(null)}
        footer={
          <>
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setRenameState(null)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button variant="default"
              type="button"
              className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
              onClick={() => renameState && startRename(renameState.tag, renameState.value)}
            >
              {tr(lang, "预览变更", "Preview")}
            </Button>
          </>
        }
      >
        <label className="field-label mb-[5px] block text-xs font-semibold">{tr(lang, "新标签名（可含 / 表示嵌套）", "New tag name (use / for nesting)")}</label>
        <Input
          className="setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
          value={renameState?.value ?? ""}
          onChange={(e) => renameState && setRenameState({ ...renameState, value: e.target.value })}
          autoFocus
        />
        <p className="muted-text mt-2 text-[12.5px] text-muted-foreground">
          {tr(lang, "如果目标标签已存在，会自动转为合并预览。子标签会跟随父标签一起改名。", "If the target tag already exists, this becomes a merge preview. Child tags follow a renamed parent.")}
        </p>
      </Modal>

      <Modal
        open={!!mergeState}
        title={tr(lang, "合并标签", "Merge tags")}
        subtitle={mergeState ? mergeState.sources.map((s) => `#${s}`).join("、") : undefined}
        onClose={() => setMergeState(null)}
        footer={
          <>
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setMergeState(null)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button variant="default"
              type="button"
              className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
              onClick={() => mergeState && startMerge(mergeState.sources, mergeState.target)}
            >
              {tr(lang, "预览合并", "Preview merge")}
            </Button>
          </>
        }
      >
        <label className="field-label mb-[5px] block text-xs font-semibold">{tr(lang, "合并到", "Merge into")}</label>
        <Input
          className="setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
          list="mica-tag-targets"
          value={mergeState?.target ?? ""}
          onChange={(e) => mergeState && setMergeState({ ...mergeState, target: e.target.value })}
          placeholder={tr(lang, "输入或选择目标标签", "Type or pick a target tag")}
          autoFocus
        />
        <datalist id="mica-tag-targets">
          {tags.map((tag) => (
            <option key={tag.tag} value={tag.tag} />
          ))}
        </datalist>
      </Modal>

      <Modal
        open={!!preview}
        title={preview?.title ?? ""}
        subtitle={tr(lang, "预览变更，确认后才会写入笔记。", "Preview the changes before writing to your notes.")}
        onClose={() => setPreview(null)}
        footer={
          <>
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setPreview(null)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" disabled={busy} onClick={() => void executePreview()}>
              {busy ? tr(lang, "处理中…", "Applying…") : tr(lang, "确认执行", "Apply")}
            </Button>
          </>
        }
      >
        {preview && (
          <>
            <div className="preview-stats">
              <span><strong>{preview.plan.op}</strong></span>
              <span><strong>{preview.plan.affected_notes.length}</strong> {tr(lang, "篇笔记受影响", "note(s) affected")}</span>
            </div>
            <div className="preview-note-list">
              {preview.plan.affected_notes.slice(0, 12).map((note, index) => (
                <div key={index} className="preview-note-row mono">
                  {note.note_id ?? note.id ?? JSON.stringify(note)}
                </div>
              ))}
              {preview.plan.affected_notes.length > 12 && (
                <div className="muted-text text-[12.5px] text-muted-foreground">… {preview.plan.affected_notes.length - 12} {tr(lang, "篇更多", "more")}</div>
              )}
              {preview.plan.affected_notes.length === 0 && (
                <p className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "没有笔记受影响。", "No notes are affected.")}</p>
              )}
            </div>
          </>
        )}
      </Modal>

      <ConfirmModal
        open={!!batchDelete}
        title={tr(lang, "批量删除标签", "Delete tags")}
        message={tr(lang, `将删除 ${batchDelete?.length ?? 0} 个标签，只从笔记中摘掉标签，不会删除任何笔记。`, `Remove ${batchDelete?.length ?? 0} tag(s) from notes. No notes are deleted.`)}
        confirmLabel={tr(lang, "删除标签", "Delete tags")}
        danger
        onClose={() => setBatchDelete(null)}
        onConfirm={() => void executeBatchDelete()}
      />
    </div>
  );
}
