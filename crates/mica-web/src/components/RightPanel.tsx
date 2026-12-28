import { useAppContext } from "@/app/context";
import { useEffect, useRef, useState } from "react";
import { Download, Link2, Network, Paperclip, Plus, Trash2, Unlink, Upload } from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, UnlinkedMention, VaultGraph } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Lens, useSlidingThumb } from "./ui";
import { formatBytes } from "@/lib/format";
import { useReducedMotion } from "motion/react";
import {
  GraphCanvasSkeleton,
  PreviewLinesSkeleton,
  useDelayedSkeleton,
} from "@/components/LoadingSkeleton";

type Tab = "outline" | "links" | "attachments";

export function RightPanel({ note, onClose }: { note: NoteDetail | null; onClose: () => void }) {
  const app = useAppContext();
  const { lang, attachments } = app;
  const onOpenNote = app.openNote;
  const onOpenTag = app.openTagSearch;
  const onOpenGraphPage = () => app.navigate("graph");
  const onOpenAttachments = () => app.navigate("attachments");
  const onRefreshNote = () => {
    void (async () => {
      if (!(await app.flushEditor())) return;
      app.reloadSelectedNote();
      void app.refreshData();
    })();
  };
  const onBeforeAction = app.flushEditor;
  const onToast = app.toast;
  const [tab, setTab] = useState<Tab>("outline");
  const { ref: tabsRef, thumb: tabsThumb, hasThumb } = useSlidingThumb(tab);
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [mentions, setMentions] = useState<UnlinkedMention[]>([]);
  const [mentionsLoading, setMentionsLoading] = useState(false);
  const showGraphSkeleton = useDelayedSkeleton(!graph && !graphError);
  const showMentionsSkeleton = useDelayedSkeleton(mentionsLoading && mentions.length === 0);
  const reducedMotion = useReducedMotion();
  const uploadRef = useRef<HTMLInputElement>(null);
  const [attBusy, setAttBusy] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);

  const loadMentions = () => {
    if (!note) {
      setMentions([]);
      return;
    }
    setMentionsLoading(true);
    void apiClient
      .mentions(note.path)
      .then(setMentions)
      .catch(() => setMentions([]))
      .finally(() => setMentionsLoading(false));
  };

  useEffect(() => {
    loadMentions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.path, note?.content_hash]);

  async function convertMention(mention: UnlinkedMention) {
    if (!note) return;
    if (onBeforeAction && !(await onBeforeAction())) return;
    const key = `${mention.source_id}:${mention.span.start}`;
    setLinking(key);
    try {
      await apiClient.linkMention(note.path, mention.source_id, mention.span);
      onToast(tr(lang, "已转为双链", "Converted to link"), "success");
      onRefreshNote();
      loadMentions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not link mention", "error");
    } finally {
      setLinking(null);
    }
  }

  const noteAttachments = note
    ? attachments.filter((item) => item.referenced_by.includes(note.path))
    : [];

  useEffect(() => {
    if (!note) {
      setGraph(null);
      return;
    }
    let cancelled = false;
    setGraphError(null);
    void apiClient
      .graph({ scope: "local", center: note.path, depth: 1 })
      .then((result) => {
        if (!cancelled) setGraph(result);
      })
      .catch((err) => {
        if (!cancelled) setGraphError(err instanceof Error ? err.message : "Graph unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [note?.path, note?.content_hash]);

  // Local graph (depth 1, in the Links tab): force-directed like the
  // global graph, centre pinned. Reduced motion settles synchronously.
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  const posRef = useRef(new Map<string, { x: number; y: number; vx: number; vy: number }>());
  const dragNodeRef = useRef<string | null>(null);
  const alphaRef = useRef(1);

  useEffect(() => {
    if (!graph || !note) {
      setPositions(new Map());
      return;
    }
    const width = 220;
    const height = 200;
    const center = { x: width / 2, y: height / 2 };
    const map = new Map<string, { x: number; y: number; vx: number; vy: number }>();
    graph.nodes.forEach((node, index) => {
      if (node.id === note.path) {
        map.set(node.id, { ...center, vx: 0, vy: 0 });
      } else {
        const angle = (Math.PI * 2 * index) / Math.max(1, graph.nodes.length) - Math.PI / 2;
        map.set(node.id, {
          x: center.x + Math.cos(angle) * 72,
          y: center.y + Math.sin(angle) * 64,
          vx: 0,
          vy: 0,
        });
      }
    });
    posRef.current = map;
    alphaRef.current = 1;
    const tick = (alpha: number) => {
      const nodes = graph.nodes;
      const force = new Map(nodes.map((node) => [node.id, { x: 0, y: 0 }]));
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = map.get(nodes[i].id);
          const b = map.get(nodes[j].id);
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
          const rep = 2600 / Math.max(60, dist2);
          const fa = force.get(nodes[i].id)!;
          const fb = force.get(nodes[j].id)!;
          fa.x += (dx / dist) * rep;
          fa.y += (dy / dist) * rep;
          fb.x -= (dx / dist) * rep;
          fb.y -= (dy / dist) * rep;
        }
      }
      for (const edge of graph.edges) {
        const a = map.get(edge.source);
        const b = map.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const pull = (dist - 74) * 0.03;
        const fa = force.get(edge.source)!;
        const fb = force.get(edge.target)!;
        fa.x += (dx / dist) * pull;
        fa.y += (dy / dist) * pull;
        fb.x -= (dx / dist) * pull;
        fb.y -= (dy / dist) * pull;
      }
      for (const node of nodes) {
        const pos = map.get(node.id);
        const f = force.get(node.id);
        if (!pos || !f) continue;
        if (node.id === note.path || dragNodeRef.current === node.id) {
          pos.vx = 0;
          pos.vy = 0;
          continue;
        }
        f.x += (center.x - pos.x) * 0.01;
        f.y += (center.y - pos.y) * 0.01;
        pos.vx = (pos.vx + f.x * alpha) * 0.82;
        pos.vy = (pos.vy + f.y * alpha) * 0.82;
        pos.x = Math.max(16, Math.min(width - 16, pos.x + pos.vx));
        pos.y = Math.max(14, Math.min(height - 18, pos.y + pos.vy));
      }
    };
    const snapshot = () =>
      setPositions(new Map([...map.entries()].map(([id, pos]) => [id, { x: pos.x, y: pos.y }])));
    if (reducedMotion) {
      for (let i = 0; i < 140; i += 1) tick(1);
      snapshot();
      return;
    }
    let raf = 0;
    let frame = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      frame += 1;
      if (alphaRef.current <= 0.01 && !dragNodeRef.current) return;
      alphaRef.current = Math.max(0, alphaRef.current * 0.98);
      tick(Math.max(alphaRef.current, dragNodeRef.current ? 0.4 : 0));
      if (frame % 2 === 0) snapshot();
    };
    raf = requestAnimationFrame(step);
    snapshot();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, note?.path, reducedMotion]);

  async function insertAttachment(path: string) {
    if (!note || attBusy) return;
    if (onBeforeAction && !(await onBeforeAction())) return;
    setAttBusy(true);
    try {
      await apiClient.patchNote(note.path, { append: `![[${path}]]` });
      onToast(tr(lang, "附件已插入正文", "Attachment inserted"), "success");
      onRefreshNote();
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "插入失败", "Insert failed"), "error");
    } finally {
      setAttBusy(false);
    }
  }

  async function uploadAndInsert(files: FileList | null) {
    if (!files || files.length === 0 || attBusy) return;
    setAttBusy(true);
    try {
      const result = await apiClient.uploadAttachments(Array.from(files));
      const paths = result.files?.map((file) => file.path) ?? [result.path];
      setAttBusy(false);
      for (const path of paths) {
        if (path) await insertAttachment(path);
      }
    } catch (err) {
      setAttBusy(false);
      onToast(err instanceof Error ? err.message : tr(lang, "上传失败", "Upload failed"), "error");
    }
  }

  async function removeFromNote(item: AttachmentInfo) {
    if (!note || attBusy) return;
    if (onBeforeAction && !(await onBeforeAction())) return;
    setAttBusy(true);
    try {
      const detail = await apiClient.note(note.path);
      const escaped = item.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const next = detail.content
        .replace(new RegExp(`!?\\[\\[${escaped}(?:\\|[^\\]]*)?\\]\\]\\n?`, "g"), "")
        .replace(new RegExp(`!?\\[[^\\]]*\\]\\(${escaped}(?:\\s+"[^"]*")?\\)\\n?`, "g"), "");
      if (next === detail.content) {
        onToast(tr(lang, "正文里没有找到这个附件的引用", "No reference to this attachment in the note"), "info");
        return;
      }
      await apiClient.patchNote(note.path, {
        content: next,
        expected_hash: detail.content_hash,
      });
      onToast(tr(lang, "已从本篇移除（文件保留）", "Removed from this note (file kept)"), "success");
      onRefreshNote();
    } catch (err) {
      onToast(err instanceof Error ? err.message : tr(lang, "移除失败", "Remove failed"), "error");
    } finally {
      setAttBusy(false);
    }
  }

  if (!note) return null;

  return (
    <>
    <div className="rp-scrim" onClick={onClose} aria-hidden="true" />
    <aside className="right-panel" aria-label={tr(lang, "右侧面板", "Right panel")}>
      <div className="rp-grab" aria-hidden="true" />
      <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="contents">
        <TabsList ref={tabsRef as React.Ref<HTMLDivElement>} className={cn("rp-tabs", hasThumb && "has-seg-thumb")} aria-label={tr(lang, "右侧面板", "Right panel")}>
          {tabsThumb}
          <TabsTrigger value="outline" className={cn(tab === "outline" && "active")}>
            {tr(lang, "大纲", "Outline")}
          </TabsTrigger>
          <TabsTrigger value="links" className={cn(tab === "links" && "active")}>
            {tr(lang, "关联", "Links")}
            <span className="rp-count">{note.backlinks.length}</span>
          </TabsTrigger>
          <TabsTrigger value="attachments" className={cn(tab === "attachments" && "active")}>
            {tr(lang, "附件", "Files")}
            <span className="rp-count">{noteAttachments.length}</span>
          </TabsTrigger>
          <button type="button" className="rp-close" onClick={onClose} aria-label={tr(lang, "关闭面板", "Close panel")}>
            ×
          </button>
        </TabsList>
      </Tabs>
      <div className="rp-scroll">
        {tab === "outline" && (
          <>
            <div className="rp-section-title">{tr(lang, "本页大纲", "On this page")}</div>
            {(note.headings ?? []).length === 0 && (
              <p className="rp-empty">{tr(lang, "这篇笔记没有标题。", "No headings in this note.")}</p>
            )}
            <div className="outline-list">
              {(note.headings ?? []).map((heading, index) => (
                <button
                  key={`${heading.span.start}-${index}`}
                  type="button"
                  className={cn("outline-item", heading.level >= 3 ? "l3" : heading.level === 2 && "l2")}
                  onClick={() => {
                    const element = document.querySelector(`[data-heading-index="${index}"]`);
                    element?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  {heading.text}
                </button>
              ))}
            </div>
            <div className="rp-section-title mt-4">{tr(lang, "本页信息", "Details")}</div>
            <div className="rp-stats">
              <span>{tr(lang, "标签", "Tags")}</span>
              <strong>{note.tags.length}</strong>
              <span>{tr(lang, "双链", "Links")}</span>
              <strong>{(note.outgoing_links ?? []).length}</strong>
              <span>{tr(lang, "待办", "Tasks")}</span>
              <strong>{(note.tasks ?? []).length}</strong>
            </div>
          </>
        )}

        {tab === "links" && (
          <>
            <div className="rp-section-title">{tr(lang, "局部图谱", "Local graph")}</div>
            {graphError && <p className="rp-empty">{tr(lang, "局部图谱暂时加载不了。", "Local graph is unavailable right now.")}</p>}
            <div className="mini-graph relative">
              {graph && (
                <svg
                  viewBox="0 0 220 200"
                  role="img"
                  aria-label={tr(lang, "局部图谱", "Local graph")}
                  style={{ touchAction: "none" }}
                  onPointerMove={(event) => {
                    const id = dragNodeRef.current;
                    if (!id) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const pos = posRef.current.get(id);
                    if (!pos) return;
                    pos.x = ((event.clientX - rect.left) / rect.width) * 220;
                    pos.y = ((event.clientY - rect.top) / rect.height) * 200;
                    alphaRef.current = Math.max(alphaRef.current, 0.5);
                    setPositions(new Map([...posRef.current.entries()].map(([key, value]) => [key, { x: value.x, y: value.y }])));
                  }}
                  onPointerUp={() => {
                    dragNodeRef.current = null;
                  }}
                >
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
                        stroke="var(--border-strong)"
                        strokeWidth={1.2}
                      />
                    );
                  })}
                  {graph.nodes.map((node) => {
                    const pos = positions.get(node.id);
                    if (!pos) return null;
                    const isCenter = node.id === note.path;
                    return (
                      <g
                        key={node.id}
                        className="graph-node"
                        transform={`translate(${pos.x}, ${pos.y})`}
                        onPointerDown={(event) => {
                          if (isCenter) return;
                          dragNodeRef.current = node.id;
                          event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId);
                        }}
                        onClick={() => {
                          if (isCenter) return;
                          if (node.kind === "tag" || node.id.startsWith("#")) {
                            onOpenTag(node.id.replace(/^#/, ""));
                          } else if (!node.resolved) {
                            onToast(
                              tr(lang, `「${node.title}」还不存在，在全局图谱里点击它可创建。`, `“${node.title}” does not exist yet; click it in the global graph to create it.`),
                              "info",
                            );
                          } else {
                            onOpenNote(node.id);
                          }
                        }}
                      >
                        <circle
                          r={isCenter ? 8 : 5.5}
                          fill={isCenter ? "var(--brand1)" : node.resolved ? "var(--brand2)" : "var(--muted-foreground)"}
                          stroke={node.resolved ? "transparent" : "var(--destructive)"}
                          strokeDasharray={node.resolved ? undefined : "3 2"}
                        />
                        <text y={isCenter ? 18 : 14} textAnchor="middle">
                          {node.title.length > 9 ? `${node.title.slice(0, 8)}…` : node.title}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
              {!graph && !graphError && showGraphSkeleton && (
                <GraphCanvasSkeleton lang={lang} compact />
              )}
            </div>
            <button type="button" className="btn btn-outline w-full mt-3" onClick={onOpenGraphPage}>
              <Network className="size-3.5" /> {tr(lang, "打开全局图谱", "Open global graph")}
            </button>
            <div className="rp-section-title mt-4">{tr(lang, "已链接", "Linked from")}</div>
            {note.backlinks.length === 0 && (
              <p className="rp-empty">{tr(lang, "还没有笔记链接到这里。", "No notes link here yet.")}</p>
            )}
            {note.backlinks.map((source) => (
              <button key={source} type="button" className="backlink-item" onClick={() => onOpenNote(source)}>
                <span className="backlink-icon">↗</span>
                <span className="mono">{source}</span>
              </button>
            ))}
            <div className="rp-section-title mt-4">
              <span className="inline-flex items-center gap-1"><Unlink className="size-3" /> {tr(lang, "未链接提及", "Unlinked mentions")}</span>
              <span>{mentions.length}</span>
            </div>
            {mentions.length === 0 &&
              (showMentionsSkeleton ? (
                <PreviewLinesSkeleton lang={lang} />
              ) : (
                !mentionsLoading && (
                  <p className="rp-empty">{tr(lang, "没有未链接的提及。", "No unlinked mentions.")}</p>
                )
              ))}
            {mentions.map((mention) => {
              const key = `${mention.source_id}:${mention.span.start}`;
              return (
                <div key={key} className="mention-card">
                  <button type="button" className="link-btn mono text-xs" onClick={() => onOpenNote(mention.source_id)}>
                    {mention.source_title || mention.source_id}
                  </button>
                  <p className="mention-snippet">{mention.snippet}</p>
                  <div className="mention-actions">
                    <span className="mono text-[10px] text-[var(--muted-foreground)]">{mention.source_id}</span>
                    <button
                      type="button"
                      className="btn btn-outline btn-xs ml-auto"
                      disabled={linking === key}
                      onClick={() => void convertMention(mention)}
                    >
                      <Link2 className="size-3" /> {linking === key ? tr(lang, "转换中…", "Linking…") : tr(lang, "转为双链", "Link")}
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}

        {tab === "attachments" && (
          <>
            <div className="rp-section-title">
              <span>{tr(lang, "本页附件", "Attachments on this page")}</span>
              <span>{noteAttachments.length}</span>
            </div>
            <p className="rp-empty">
              {tr(lang, "这里只看本篇引用的附件；全部附件与孤儿清理在附件管理页。", "Only attachments referenced by this note. See Attachments for the full list and orphan cleanup.")}
            </p>
            <button type="button" className="btn btn-outline w-full mb-2" onClick={onOpenAttachments}>
              <Paperclip className="size-3.5" /> {tr(lang, "全库附件管理", "Manage all attachments")}
            </button>
            <input
              ref={uploadRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                void uploadAndInsert(event.target.files);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-outline w-full mb-3"
              disabled={attBusy}
              onClick={() => uploadRef.current?.click()}
            >
              <Upload className="size-3.5" /> {attBusy ? tr(lang, "处理中…", "Working…") : tr(lang, "添加附件并插入正文", "Add attachment and insert")}
            </button>
            {noteAttachments.length === 0 && (
              <p className="rp-empty">{tr(lang, "这篇笔记还没有附件。添加后可以插入正文一起看。", "No attachments yet. Add one to insert it into the note.")}</p>
            )}
            {noteAttachments.map((item) => (
              <div key={item.path} className="rp-attachment">
                {item.kind === "image" ? (
                  <Lens
                    className="rp-attachment-lens"
                    src={`/api/asset/${encodePath(item.path)}`}
                    alt={item.path.split("/").pop() ?? item.path}
                  />
                ) : (
                  <span className="rp-attachment-icon">📎</span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="mono text-xs truncate">{item.path.split("/").pop()}</div>
                  <div className="text-[10.5px] text-[var(--muted-foreground)]">
                    {item.kind} · {formatBytes(item.size)}
                  </div>
                </div>
                <div className="rp-attachment-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    title={tr(lang, "再插入一处引用", "Insert another reference")}
                    aria-label={tr(lang, "插入正文", "Insert into note")}
                    disabled={attBusy}
                    onClick={() => void insertAttachment(item.path)}
                  >
                    <Plus className="size-3.5" />
                  </button>
                  <a
                    className="btn btn-ghost btn-xs"
                    href={`/api/asset/${encodePath(item.path)}`}
                    download={item.path.split("/").pop()}
                    title={tr(lang, "下载", "Download")}
                    aria-label={tr(lang, "下载附件", "Download attachment")}
                  >
                    <Download className="size-3.5" />
                  </a>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    title={tr(lang, "打开", "Open")}
                    onClick={() => window.open(`/api/asset/${encodePath(item.path)}`, "_blank", "noopener,noreferrer")}
                  >
                    {tr(lang, "打开", "Open")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    title={tr(lang, "从本篇移除（文件保留）", "Remove from this note (file kept)")}
                    aria-label={tr(lang, "从本篇移除", "Remove from this note")}
                    disabled={attBusy}
                    onClick={() => void removeFromNote(item)}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

      </div>
    </aside>
    </>
  );
}
