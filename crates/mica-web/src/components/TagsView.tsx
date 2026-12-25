import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, Check, Hash, Pencil, Search, Trash2, Merge, SlidersHorizontal } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { TagMetadata, TagOpPlan } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ConfirmModal, Modal, SettingSelect } from "./ui";
import { Badge } from "./ui/badge";
import { Input } from "./ui/input";

type SortKey = "usage" | "name" | "recent" | "family";
type PreviewState = {
  title: string;
  plan: TagOpPlan;
  execute: () => Promise<unknown>;
};

export function TagsView({
  lang,
  prefs,
  onOpenTag,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  prefs: Prefs;
  onOpenTag: (tag: string) => void;
  onRefresh: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
}) {
  const [tags, setTags] = useState<TagMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("usage");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [renameState, setRenameState] = useState<{ tag: string; value: string } | null>(null);
  const [mergeState, setMergeState] = useState<{ sources: string[]; target: string } | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [batchDelete, setBatchDelete] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setLoading(true);
    void apiClient
      .tagDetails()
      .then((items) => {
        setTags(items);
        setSelected((current) => new Set([...current].filter((tag) => items.some((item) => item.tag === tag))));
      })
      .catch((err) => onToast(err instanceof Error ? err.message : "Tags unavailable", "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, "");
    const list = tags.filter((tag) => !q || tag.tag.toLowerCase().includes(q));
    return [...list].sort((a, b) => {
      if (sort === "name") return a.tag.localeCompare(b.tag);
      if (sort === "family") return b.family_total - a.family_total || a.tag.localeCompare(b.tag);
      if (sort === "recent") return (b.last_used ?? "").localeCompare(a.last_used ?? "") || a.tag.localeCompare(b.tag);
      return b.count - a.count || a.tag.localeCompare(b.tag);
    });
  }, [tags, query, sort]);

  const families = useMemo(() => {
    const groups = new Map<string, TagMetadata[]>();
    for (const tag of filtered) {
      const root = tag.tag.split("/")[0] ?? tag.tag;
      const list = groups.get(root) ?? [];
      list.push(tag);
      groups.set(root, list);
    }
    return [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([root, list]) => ({
        root,
        hasRoot: list.some((item) => item.tag === root),
        items: [...list].sort((a, b) => a.tag.localeCompare(b.tag)),
      }));
  }, [filtered]);

  const totalUses = tags.reduce((sum, tag) => sum + tag.count, 0);
  const nestedCount = tags.filter((tag) => tag.tag.includes("/")).length;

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
      onToast(err instanceof Error ? err.message : "Preview failed", "error");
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
      load();
      onRefresh();
      onToast(tr(lang, "标签整理已完成", "Tag changes applied"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Operation failed", "error");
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
      load();
      onRefresh();
      onToast(tr(lang, `已删除 ${batchDelete.length} 个标签`, `Removed ${batchDelete.length} tag(s)`), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Delete failed", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="utility tags-workbench">
      <div className="utility-head">
        <div>
          <h1>{tr(lang, "标签管理", "Tags")}</h1>
          <p>{tr(lang, "按家族整理标签：重命名、合并或删除标签，只改标签不删除笔记。", "Organize tags by family: rename, merge or remove tags without deleting notes.")}</p>
        </div>
        <div className="tag-summary">
          <Badge variant="secondary" className="badge">{tags.length} {tr(lang, "个标签", "tags")}</Badge>
          <Badge variant="secondary" className="badge">{totalUses} {tr(lang, "次使用", "uses")}</Badge>
          <Badge variant="secondary" className="badge">{nestedCount} {tr(lang, "个嵌套", "nested")}</Badge>
        </div>
      </div>

      <div className="tag-toolbar">
        <div className="sc-search">
          <Search className="size-3.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(lang, "搜索标签…", "Search tags…")}
            aria-label={tr(lang, "搜索标签", "Search tags")}
          />
        </div>
        <div className="tag-sort">
          <ArrowDownUp className="size-3.5" />
          <SettingSelect
            className="tag-sort-select"
            value={sort}
            onChange={(value) => setSort(value as SortKey)}
            ariaLabel={tr(lang, "排序", "Sort")}
            options={[
              { value: "usage", label: tr(lang, "按用量", "Usage") },
              { value: "name", label: tr(lang, "按名称", "Name") },
              { value: "recent", label: tr(lang, "按最近使用", "Recently used") },
              { value: "family", label: tr(lang, "按家族", "Family") },
            ]}
          />
        </div>
        {selected.size > 0 && (
          <div className="batch-bar">
            <span>{tr(lang, `已选 ${selected.size} 项`, `${selected.size} selected`)}</span>
            <button
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => setMergeState({ sources: [...selected], target: "" })}
            >
              <Merge className="size-3.5" /> {tr(lang, "批量合并", "Merge")}
            </button>
            <button
              type="button"
              className="btn btn-danger btn-xs"
              onClick={() => setBatchDelete([...selected])}
            >
              <Trash2 className="size-3.5" /> {tr(lang, "批量删除", "Delete")}
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelected(new Set())}>
              {tr(lang, "取消选择", "Clear")}
            </button>
          </div>
        )}
      </div>

      {loading && <p className="muted-text">{tr(lang, "加载中…", "Loading…")}</p>}
      {!loading && families.length === 0 && (
        <div className="empty-state small">
          <div className="empty-icon"><Hash className="size-7" /></div>
          <h3>{query ? tr(lang, "没有匹配的标签", "No matching tags") : tr(lang, "还没有标签", "No tags yet")}</h3>
        </div>
      )}

      <div className="tag-family-list">
        {families.map((family) => (
          <section key={family.root} className="tag-family">
            <div className="tag-family-head">
              <SlidersHorizontal className="size-3.5" />
              <span>{tr(lang, `#${family.root} 家族`, `#${family.root} family`)}</span>
              <span className="tag-family-count">{family.items.length}</span>
            </div>
            <div className="tag-rows">
              {family.items.map((tag) => {
                const depth = tag.tag.split("/").length - 1;
                const isChild = depth > 0;
                const isSelected = selected.has(tag.tag);
                return (
                  <div key={tag.tag} className={cn("tag-row", isSelected && "selected")} style={{ paddingLeft: depth * 22 + 10 }}>
                    <button
                      type="button"
                      className={cn("tag-check", isSelected && "on")}
                      aria-pressed={isSelected}
                      aria-label={tr(lang, `选择 #${tag.tag}`, `Select #${tag.tag}`)}
                      onClick={() => toggleSelect(tag.tag)}
                    >
                      {isSelected && <Check className="size-3" />}
                    </button>
                    <button
                      type="button"
                      className={cn("tag-name-link", isChild && "child")}
                      onClick={() => onOpenTag(tag.tag)}
                      title={tr(lang, "点击搜索该标签", "Click to search this tag")}
                    >
                      #{tag.tag}
                    </button>
                    <span className="tag-row-meta">
                      {tag.count} {tr(lang, "篇", "notes")}
                      {tag.family_total > tag.count ? ` · ${tr(lang, `家族 ${tag.family_total}`, `family ${tag.family_total}`)}` : ""}
                      {tag.last_used ? ` · ${formatDisplay(tag.last_used, prefs)}` : ""}
                    </span>
                    <div className="tag-row-actions">
                      <button
                        type="button"
                        className="mini-btn"
                        title={tr(lang, "重命名", "Rename")}
                        onClick={() => setRenameState({ tag: tag.tag, value: tag.tag })}
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        title={tr(lang, "合并到其他标签", "Merge into another tag")}
                        onClick={() => setMergeState({ sources: [tag.tag], target: "" })}
                      >
                        <Merge className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn danger"
                        title={tr(lang, "删除标签（只摘标签）", "Delete tag (removes tag only)")}
                        onClick={() => startDelete(tag.tag)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
              {!family.hasRoot && family.items.length > 0 && (
                <div className="tag-family-note">
                  {tr(lang, `虚拟父级 #${family.root}，下面只列出已使用的子标签。`, `Virtual parent #${family.root}; only used child tags are listed.`)}
                </div>
              )}
            </div>
          </section>
        ))}
      </div>

      <Modal
        open={!!renameState}
        title={tr(lang, "重命名标签", "Rename tag")}
        subtitle={renameState ? `#${renameState.tag}` : undefined}
        onClose={() => setRenameState(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setRenameState(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => renameState && startRename(renameState.tag, renameState.value)}
            >
              {tr(lang, "预览变更", "Preview")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "新标签名（可含 / 表示嵌套）", "New tag name (use / for nesting)")}</label>
        <Input
          className="setting-input"
          value={renameState?.value ?? ""}
          onChange={(e) => renameState && setRenameState({ ...renameState, value: e.target.value })}
          autoFocus
        />
        <p className="muted-text mt-2">
          {tr(lang, "如果目标标签已存在，会自动转为合并预览。", "If the target tag already exists, this becomes a merge preview.")}
        </p>
      </Modal>

      <Modal
        open={!!mergeState}
        title={tr(lang, "合并标签", "Merge tags")}
        subtitle={mergeState ? mergeState.sources.map((s) => `#${s}`).join("、") : undefined}
        onClose={() => setMergeState(null)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setMergeState(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => mergeState && startMerge(mergeState.sources, mergeState.target)}
            >
              {tr(lang, "预览合并", "Preview merge")}
            </button>
          </>
        }
      >
        <label className="field-label">{tr(lang, "合并到", "Merge into")}</label>
        <Input
          className="setting-input"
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
            <button type="button" className="btn btn-outline" onClick={() => setPreview(null)}>
              {tr(lang, "取消", "Cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void executePreview()}>
              {busy ? tr(lang, "处理中…", "Applying…") : tr(lang, "确认执行", "Apply")}
            </button>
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
                <div className="muted-text">… {preview.plan.affected_notes.length - 12} {tr(lang, "篇更多", "more")}</div>
              )}
              {preview.plan.affected_notes.length === 0 && (
                <p className="muted-text">{tr(lang, "没有笔记受影响。", "No notes are affected.")}</p>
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
