import { useVaultContext, useNavigationContext, useEditorContext } from "@/app/context";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useRef, useState } from "react";
import { Download, Link2, Network, Paperclip, Plus, Trash2, Unlink, Upload } from "lucide-react";
import { apiClient, assetUrl } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, UnlinkedMention, VaultGraph } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Lens, useSlidingThumb } from "./ui";
import { formatBytes } from "@/lib/format";
import { stepForceLayout, type ForceNodeState } from "@/lib/forceLayout";
import { errorMessage } from "@/lib/errorMessage";
import { useReducedMotion } from "motion/react";
import {
  GraphCanvasSkeleton,
  PreviewLinesSkeleton,
  useDelayedSkeleton,
} from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";

type Tab = "outline" | "links" | "attachments";

export function RightPanel({ note, onClose }: { note: NoteDetail | null; onClose: () => void }) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const editor = useEditorContext();
  const { attachments } = vault;
  const { lang } = useTranslation();
  const onOpenNote = navigation.openNote;
  const onOpenTag = navigation.openTagSearch;
  const onOpenGraphPage = () => navigation.navigate("graph");
  const onOpenAttachments = () => navigation.navigate("attachments");
  const onRefreshNote = () => {
    void (async () => {
      if (!(await editor.flushEditor())) return;
      editor.reloadSelectedNote();
      void vault.invalidateData();
    })();
  };
  const onBeforeAction = editor.flushEditor;
  const onToast = useToast();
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
      onToast(errorMessage(err, "Could not link mention"), "error");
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
        if (!cancelled) setGraphError(errorMessage(err, "Graph unavailable"));
      });
    return () => {
      cancelled = true;
    };
  }, [note?.path, note?.content_hash]);

  // Local graph (depth 1, in the Links tab): force-directed like the
  // global graph, centre pinned. Reduced motion settles synchronously.
  const [positions, setPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  const posRef = useRef(new Map<string, ForceNodeState>());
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
    const map = new Map<string, ForceNodeState>();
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
    const tick = (alpha: number) =>
      stepForceLayout(graph, map, {
        width,
        height,
        alpha,
        repulsion: 2600,
        minDist2: 60,
        springLength: 74,
        springStrength: 0.03,
        centerStrength: 0.01,
        damping: 0.82,
        pinned: (id) => id === note.path || dragNodeRef.current === id,
        bounds: { minX: 16, maxX: width - 16, minY: 14, maxY: height - 18 },
      });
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
      onToast(errorMessage(err, tr(lang, "插入失败", "Insert failed")), "error");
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
      onToast(errorMessage(err, tr(lang, "上传失败", "Upload failed")), "error");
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
      onToast(errorMessage(err, tr(lang, "移除失败", "Remove failed")), "error");
    } finally {
      setAttBusy(false);
    }
  }

  if (!note) return null;

  return (
    <>
    <div className="rp-scrim" onClick={onClose} aria-hidden="true" />
    <aside className="right-panel flex min-h-0 w-72 shrink-0 flex-col border-l border-[color:var(--border)] bg-background" aria-label={tr(lang, "右侧面板", "Right panel")}>
      <div className="rp-grab" aria-hidden="true" />
      <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="contents">
        <TabsList ref={tabsRef as React.Ref<HTMLDivElement>} className={cn("rp-tabs mx-3 mt-2.5 mb-1 flex h-auto! w-auto items-center gap-0.5 rounded-lg bg-secondary p-[3px] [&>button]:h-[27px] [&>button]:min-h-[27px] [&>button]:flex-1 [&>button]:gap-1 [&>button]:rounded-md [&>button]:text-[13px] [&>button]:font-medium [&>button]:whitespace-nowrap [&>button]:text-muted-foreground [&>button]:transition-[background-color,color] [&>button]:duration-150 [&>button:hover]:text-muted-foreground [&>button.active]:bg-card [&>button.active]:text-foreground [&>button.active]:shadow-[var(--shadow-sm)] [&>button.active:hover]:text-foreground", hasThumb && "has-seg-thumb")} aria-label={tr(lang, "右侧面板", "Right panel")}>
          {tabsThumb}
          <TabsTrigger value="outline" className={cn(tab === "outline" && "active")}>
            {tr(lang, "大纲", "Outline")}
          </TabsTrigger>
          <TabsTrigger value="links" className={cn(tab === "links" && "active")}>
            {tr(lang, "关联", "Links")}
            <span className="rp-count text-[10px] text-muted-foreground">{note.backlinks.length}</span>
          </TabsTrigger>
          <TabsTrigger value="attachments" className={cn(tab === "attachments" && "active")}>
            {tr(lang, "附件", "Files")}
            <span className="rp-count text-[10px] text-muted-foreground">{noteAttachments.length}</span>
          </TabsTrigger>
          <button type="button" className="rp-close hidden w-7 shrink-0 text-base max-xl:inline-flex" onClick={onClose} aria-label={tr(lang, "关闭面板", "Close panel")}>
            ×
          </button>
        </TabsList>
      </Tabs>
      <div className="rp-scroll flex-1 overflow-y-auto pt-2.5 pr-[max(14px,env(safe-area-inset-right,0px))] pb-[30px] pl-3.5">
        {tab === "outline" && (
          <>
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">{tr(lang, "本页大纲", "On this page")}</div>
            {(note.headings ?? []).length === 0 && (
              <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">{tr(lang, "这篇笔记没有标题。", "No headings in this note.")}</p>
            )}
            <div className="outline-list flex flex-col gap-px">
              {(note.headings ?? []).map((heading, index) => (
                <button
                  key={`${heading.span.start}-${index}`}
                  type="button"
                  className={cn("outline-item block min-h-[30px] w-full truncate rounded-md px-2 py-[4.5px] text-left text-[13.5px] text-muted-foreground hover:bg-[var(--sidebar-hover)] hover:text-foreground [&.l2]:pl-[15px]! [&.l3]:pl-[22px]! [&.l3]:text-[13px]", heading.level >= 3 ? "l3" : heading.level === 2 && "l2")}
                  onClick={() => {
                    const element = document.querySelector(`[data-heading-index="${index}"]`);
                    element?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  {heading.text}
                </button>
              ))}
            </div>
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">{tr(lang, "本页信息", "Details")}</div>
            <div className="rp-stats grid grid-cols-[1fr_auto] gap-x-2.5 gap-y-[5px] text-xs text-muted-foreground [&_strong]:text-foreground">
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
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">{tr(lang, "局部图谱", "Local graph")}</div>
            {graphError && <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">{tr(lang, "局部图谱暂时加载不了。", "Local graph is unavailable right now.")}</p>}
            <div className="mini-graph relative min-h-[190px] overflow-hidden rounded-xl border border-[color:var(--border)] bg-muted [&_svg]:block [&_svg]:h-[200px] [&_svg]:w-full">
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
                        className="graph-node cursor-pointer [&_text]:fill-[var(--foreground)] [&_text]:text-[9px] [&_circle]:transition-[r] [&_circle]:duration-150"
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
                <GraphCanvasSkeleton compact />
              )}
            </div>
            <Button variant="outline" type="button" className="btn btn-outline w-full mt-3 h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={onOpenGraphPage}>
              <Network className="size-3.5" /> {tr(lang, "打开全局图谱", "Open global graph")}
            </Button>
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">{tr(lang, "已链接", "Linked from")}</div>
            {note.backlinks.length === 0 && (
              <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">{tr(lang, "还没有笔记链接到这里。", "No notes link here yet.")}</p>
            )}
            {note.backlinks.map((source) => (
              <button key={source} type="button" className="backlink-item flex w-full items-center gap-1.5 rounded-[5px] px-1.5 py-[5px] text-left text-xs text-foreground hover:bg-[var(--sidebar-hover)] hover:text-[var(--link)]" onClick={() => onOpenNote(source)}>
                <span className="backlink-icon text-muted-foreground">↗</span>
                <span className="mono">{source}</span>
              </button>
            ))}
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">
              <span className="inline-flex items-center gap-1"><Unlink className="size-3" /> {tr(lang, "未链接提及", "Unlinked mentions")}</span>
              <span>{mentions.length}</span>
            </div>
            {mentions.length === 0 &&
              (showMentionsSkeleton ? (
                <PreviewLinesSkeleton />
              ) : (
                !mentionsLoading && (
                  <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">{tr(lang, "没有未链接的提及。", "No unlinked mentions.")}</p>
                )
              ))}
            {mentions.map((mention) => {
              const key = `${mention.source_id}:${mention.span.start}`;
              return (
                <div key={key} className="mention-card">
                  <Button variant="link" type="button" className="link-btn mono text-xs h-auto gap-[3px] p-0 font-normal text-[var(--link)] hover:text-[var(--link)] hover:underline [&_svg:not([class*='size-'])]:size-auto" onClick={() => onOpenNote(mention.source_id)}>
                    {mention.source_title || mention.source_id}
                  </Button>
                  <p className="mention-snippet">{mention.snippet}</p>
                  <div className="mention-actions">
                    <span className="mono text-[10px] text-[var(--muted-foreground)]">{mention.source_id}</span>
                    <Button variant="outline"
                      type="button"
                      className="btn btn-outline btn-xs ml-auto h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                      disabled={linking === key}
                      onClick={() => void convertMention(mention)}
                    >
                      <Link2 className="size-3" /> {linking === key ? tr(lang, "转换中…", "Linking…") : tr(lang, "转为双链", "Link")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </>
        )}

        {tab === "attachments" && (
          <>
            <div className="rp-section-title mt-4 mb-[7px] flex items-center justify-between text-[11.5px] font-semibold tracking-[0.03em] text-muted-foreground first:mt-0.5">
              <span>{tr(lang, "本页附件", "Attachments on this page")}</span>
              <span>{noteAttachments.length}</span>
            </div>
            <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">
              {tr(lang, "这里只看本篇引用的附件；全部附件与孤儿清理在附件管理页。", "Only attachments referenced by this note. See Attachments for the full list and orphan cleanup.")}
            </p>
            <Button variant="outline" type="button" className="btn btn-outline w-full mb-2 h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={onOpenAttachments}>
              <Paperclip className="size-3.5" /> {tr(lang, "全库附件管理", "Manage all attachments")}
            </Button>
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
            <Button variant="outline"
              type="button"
              className="btn btn-outline w-full mb-3 h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
              disabled={attBusy}
              onClick={() => uploadRef.current?.click()}
            >
              <Upload className="size-3.5" /> {attBusy ? tr(lang, "处理中…", "Working…") : tr(lang, "添加附件并插入正文", "Add attachment and insert")}
            </Button>
            {noteAttachments.length === 0 && (
              <p className="rp-empty py-1.5 text-[12.5px] text-muted-foreground">{tr(lang, "这篇笔记还没有附件。添加后可以插入正文一起看。", "No attachments yet. Add one to insert it into the note.")}</p>
            )}
            {noteAttachments.map((item) => (
              <div key={item.path} className="rp-attachment">
                {item.kind === "image" ? (
                  <Lens
                    className="rp-attachment-lens"
                    src={assetUrl(item.path)}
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
                  <Button variant="ghost"
                    type="button"
                    className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                    title={tr(lang, "再插入一处引用", "Insert another reference")}
                    aria-label={tr(lang, "插入正文", "Insert into note")}
                    disabled={attBusy}
                    onClick={() => void insertAttachment(item.path)}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                  <Button variant="ghost" asChild>
                  <a
                    className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                    href={assetUrl(item.path)}
                    download={item.path.split("/").pop()}
                    title={tr(lang, "下载", "Download")}
                    aria-label={tr(lang, "下载附件", "Download attachment")}
                  >
                    <Download className="size-3.5" />
                  </a>
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                    title={tr(lang, "打开", "Open")}
                    onClick={() => window.open(assetUrl(item.path), "_blank", "noopener,noreferrer")}
                  >
                    {tr(lang, "打开", "Open")}
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                    title={tr(lang, "从本篇移除（文件保留）", "Remove from this note (file kept)")}
                    aria-label={tr(lang, "从本篇移除", "Remove from this note")}
                    disabled={attBusy}
                    onClick={() => void removeFromNote(item)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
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
