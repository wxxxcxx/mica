import { useEffect, useMemo, useState } from "react";
import { List, Link2, Network, Maximize2 } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { NoteDetail, VaultGraph } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Tab = "outline" | "backlinks" | "graph";

export function RightPanel({
  lang,
  note,
  onOpenNote,
  onOpenGraphPage,
  onClose,
}: {
  lang: Lang;
  note: NoteDetail | null;
  onOpenNote: (path: string) => void;
  onOpenGraphPage: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("outline");
  const [depth, setDepth] = useState(2);
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);

  useEffect(() => {
    if (!note) {
      setGraph(null);
      return;
    }
    let cancelled = false;
    setGraphError(null);
    void apiClient
      .graph(note.path, depth)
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
    <aside className="right-panel">
      <div className="rp-tabs" role="tablist">
        <button type="button" className={cn(tab === "outline" && "active")} onClick={() => setTab("outline")}>
          <List className="size-3.5" /> {tr(lang, "大纲", "Outline")}
        </button>
        <button type="button" className={cn(tab === "backlinks" && "active")} onClick={() => setTab("backlinks")}>
          <Link2 className="size-3.5" /> {tr(lang, "反链", "Backlinks")}
          <span className="rp-count">{note.backlinks.length}</span>
        </button>
        <button type="button" className={cn(tab === "graph" && "active")} onClick={() => setTab("graph")}>
          <Network className="size-3.5" /> {tr(lang, "图谱", "Graph")}
        </button>
        <button type="button" className="rp-close" onClick={onClose} title={tr(lang, "关闭面板", "Close panel")}>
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
                  className="outline-item"
                  style={{ paddingLeft: `${(heading.level - 1) * 12 + 8}px` }}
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
            <div className="rp-section-title">{tr(lang, "反向链接", "Linked from")}</div>
            {note.backlinks.length === 0 && (
              <p className="rp-empty">{tr(lang, "还没有笔记链接到这里。", "No notes link here yet.")}</p>
            )}
            {note.backlinks.map((source) => (
              <button key={source} type="button" className="backlink-item" onClick={() => onOpenNote(source)}>
                <span className="backlink-icon">↗</span>
                <span className="mono">{source}</span>
              </button>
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
  );
}
