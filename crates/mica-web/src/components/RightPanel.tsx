import { useEffect, useMemo, useState } from "react";
import { Link2, Network, Maximize2, Unlink } from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, UnlinkedMention, VaultGraph } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SlidingThumb } from "./ui";

type Tab = "outline" | "backlinks" | "attachments" | "graph";

export function RightPanel({
  lang,
  note,
  attachments,
  onOpenNote,
  onOpenGraphPage,
  onRefreshNote,
  onBeforeAction,
  onToast,
  onClose,
}: {
  lang: Lang;
  note: NoteDetail | null;
  attachments: AttachmentInfo[];
  onOpenNote: (path: string) => void;
  onOpenGraphPage: () => void;
  onRefreshNote: () => void;
  onBeforeAction?: () => Promise<boolean>;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("outline");
  const [depth, setDepth] = useState(2);
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [mentions, setMentions] = useState<UnlinkedMention[]>([]);
  const [linking, setLinking] = useState<string | null>(null);

  const loadMentions = () => {
    if (!note) {
      setMentions([]);
      return;
    }
    void apiClient
      .mentions(note.path)
      .then(setMentions)
      .catch(() => setMentions([]));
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
      .graph({ scope: "local", center: note.path, depth })
      .then((result) => {
        if (!cancelled) setGraph(result);
      })
      .catch((err) => {
        if (!cancelled) setGraphError(err instanceof Error ? err.message : "Graph unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [note?.path, note?.content_hash, depth]);

  const positions = useMemo(() => {
    if (!graph) return new Map<string, { x: number; y: number }>();
    const map = new Map<string, { x: number; y: number }>();
    const width = 220;
    const height = 200;
    const center = { x: width / 2, y: height / 2 };
    const others = graph.nodes.filter((node) => node.id !== note?.path);
    const centerNode = graph.nodes.find((node) => node.id === note?.path);
    if (centerNode) map.set(centerNode.id, center);
    const radius = Math.min(width, height) / 2 - 26;
    others.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, others.length) - Math.PI / 2;
      const ring = index % 2 === 0 ? radius : radius * 0.62;
      map.set(node.id, { x: center.x + Math.cos(angle) * ring, y: center.y + Math.sin(angle) * ring });
    });
    if (!centerNode) {
      graph.nodes.forEach((node, index) => {
        const angle = (Math.PI * 2 * index) / Math.max(1, graph.nodes.length);
        map.set(node.id, {
          x: center.x + Math.cos(angle) * radius,
          y: center.y + Math.sin(angle) * radius,
        });
      });
    }
    return map;
  }, [graph, note?.path]);

  if (!note) return null;

  return (
    <>
    <div className="rp-scrim" onClick={onClose} aria-hidden="true" />
    <aside className="right-panel" aria-label={tr(lang, "右侧面板", "Right panel")}>
      <div className="rp-grab" aria-hidden="true" />
      <div className="rp-tabs" role="tablist">
        <SlidingThumb deps={[tab, note.backlinks.length, noteAttachments.length]} />
        <button type="button" role="tab" aria-selected={tab === "outline"} className={cn(tab === "outline" && "active")} onClick={() => setTab("outline")}>
          {tr(lang, "大纲", "Outline")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "backlinks"} className={cn(tab === "backlinks" && "active")} onClick={() => setTab("backlinks")}>
          {tr(lang, "反链", "Backlinks")}
          <span className="rp-count">{note.backlinks.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === "graph"} className={cn(tab === "graph" && "active")} onClick={() => setTab("graph")}>
          {tr(lang, "图谱", "Graph")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "attachments"} className={cn(tab === "attachments" && "active")} onClick={() => setTab("attachments")}>
          {tr(lang, "附件", "Files")}
          <span className="rp-count">{noteAttachments.length}</span>
        </button>
        <button type="button" className="rp-close" onClick={onClose} title={tr(lang, "关闭面板", "Close panel")} aria-label={tr(lang, "关闭面板", "Close panel")}>
          ×
        </button>
      </div>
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
            <div className="rp-file-path mono">{note.path}</div>
          </>
        )}

        {tab === "backlinks" && (
          <>
            <div className="rp-section-title">{tr(lang, "已链接", "Linked from")}</div>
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
            {mentions.length === 0 && (
              <p className="rp-empty">{tr(lang, "没有未链接的提及。", "No unlinked mentions.")}</p>
            )}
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
            {noteAttachments.length === 0 && (
              <p className="rp-empty">{tr(lang, "这篇笔记没有引用附件。", "No attachments referenced here.")}</p>
            )}
            {noteAttachments.map((item) => (
              <div key={item.path} className="rp-attachment">
                <span className="rp-attachment-icon">{item.kind === "image" ? "🖼️" : "📎"}</span>
                <div className="min-w-0 flex-1">
                  <div className="mono text-xs truncate">{item.path}</div>
                  <div className="text-[10.5px] text-[var(--muted-foreground)]">{item.kind}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => window.open(`/api/asset/${encodePath(item.path)}`, "_blank", "noopener,noreferrer")}
                >
                  {tr(lang, "打开", "Open")}
                </button>
              </div>
            ))}
          </>
        )}

        {tab === "graph" && (
          <>
            <div className="rp-section-title">
              {tr(lang, "局部图谱", "Local graph")}
              <button type="button" className="link-btn" onClick={onOpenGraphPage}>
                <Maximize2 className="size-3" /> {tr(lang, "打开", "Open")}
              </button>
            </div>
            <div className="rp-depth">
              <span>{tr(lang, "深度", "Depth")}</span>
              <input
                type="range"
                min={1}
                max={3}
                value={depth}
                onChange={(e) => setDepth(Number(e.target.value))}
                aria-label={tr(lang, "图谱深度", "Graph depth")}
              />
              <span>{depth}</span>
            </div>
            {graphError && <p className="rp-empty">{graphError}</p>}
            <div className="mini-graph">
              {graph && (
                <svg viewBox="0 0 220 200" role="img" aria-label={tr(lang, "局部图谱", "Local graph")}>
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
                        onClick={() => !isCenter && onOpenNote(node.id)}
                      >
                        <circle r={isCenter ? 8 : 5.5} fill={isCenter ? "var(--brand1)" : "var(--brand2)"} />
                        <text y={isCenter ? 18 : 14} textAnchor="middle">
                          {node.title.length > 9 ? `${node.title.slice(0, 8)}…` : node.title}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
              {!graph && !graphError && (
                <div className="rp-empty p-4">{tr(lang, "正在加载图谱…", "Loading graph…")}</div>
              )}
            </div>
            <button type="button" className="btn btn-outline w-full mt-3" onClick={onOpenGraphPage}>
              <Network className="size-3.5" /> {tr(lang, "打开局部图谱", "Open local graph")}
            </button>
          </>
        )}
      </div>
    </aside>
    </>
  );
}
