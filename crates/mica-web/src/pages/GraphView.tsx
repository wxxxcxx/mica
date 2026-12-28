import { useNavigationContext } from "@/app/context";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useMemo, useRef, useState } from "react";
import { Network, RefreshCw } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { VaultGraph } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { useReducedMotion } from "motion/react";
import { ConfirmModal } from "@/components/ui";
import { Badge } from "@/components/ui/badge";
import { GraphCanvasSkeleton, PillSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { stepForceLayout, type ForceNodeState } from "@/lib/forceLayout";
import { errorMessage } from "@/lib/errorMessage";
import { emptyStateSmallClass } from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

export function GraphView() {
  const navigation = useNavigationContext();
  const { lang } = useTranslation();
  const onOpenNote = navigation.openNote;
  const onOpenTag = navigation.openTagSearch;
  const onToast = useToast();
  const reducedMotion = useReducedMotion();
  const [graph, setGraph] = useState<VaultGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const showSkeleton = useDelayedSkeleton(loading && !graph);
  const [layoutTick, setLayoutTick] = useState(0);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 840, height: 560 });
  const [createTarget, setCreateTarget] = useState<{ id: string; title: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const posRef = useRef(new Map<string, ForceNodeState>());
  const alphaRef = useRef(1);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; moved: boolean } | null>(null);
  const panRef = useRef<{ clientX: number; clientY: number; x: number; y: number } | null>(null);
  // Active pointers for pinch zoom; pan/drag use the same map so a
  // second finger cleanly takes over from a one-finger pan.
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; cx: number; cy: number } | null>(null);
  const fitTransformRef = useRef({ x: 0, y: 0, k: 1 });
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const load = () => {
    setLoading(true);
    void apiClient
      .graph({ scope: "global" })
      .then(setGraph)
      .catch((err) => onToast(errorMessage(err, "Graph unavailable"), "error"))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  // Responsive canvas: the viewBox tracks the real container size
  // (1 unit = 1px), so pan follows the pointer exactly at any size and
  // nodes/labels keep a stable on-screen size instead of stretching.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize((current) =>
          Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1
            ? current
            : { width: rect.width, height: rect.height },
        );
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const degrees = useMemo(() => {
    const map = new Map<string, number>();
    if (graph) {
      for (const edge of graph.edges) {
        map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
        map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
      }
    }
    return map;
  }, [graph]);

  // Initialize layout whenever graph/layout changes.
  useEffect(() => {
    if (!graph) {
      posRef.current = new Map();
      setPositions({});
      return;
    }
    const { width, height } = sizeRef.current;
    const next = new Map<string, ForceNodeState>();
    // Narrow canvases start tighter: the desktop ring plus label
    // half-widths pushed edge labels off a phone screen.
    const narrow = width < 520;
    graph.nodes.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, graph.nodes.length);
      const ring =
        Math.min(width, height) *
        (narrow ? 0.13 + (index % 4) * 0.07 : 0.16 + (index % 4) * 0.09);
      next.set(node.id, {
        x: width / 2 + Math.cos(angle) * ring,
        y: height / 2 + Math.sin(angle) * ring * 0.85,
        vx: 0,
        vy: 0,
      });
    });
    posRef.current = next;
    alphaRef.current = 1;
    if (reducedMotion || (narrow && graph.nodes.length <= 300)) {
      // No animation: settle the layout synchronously, show the result.
      // Narrow canvases also settle up front: repulsion otherwise
      // expands the seeded ring well past the phone width after the
      // initial fit, pushing edge labels off-screen. Dragging a node
      // re-heats the simulation as before.
      for (let i = 0; i < 160; i += 1) stepGraphLayout(graph, posRef.current, sizeRef.current, 1);
      alphaRef.current = 0;
    }
    const snapshot: Record<string, { x: number; y: number }> = {};
    next.forEach((pos, id) => {
      snapshot[id] = { x: pos.x, y: pos.y };
    });
    setPositions(snapshot);
    // Initial fit-to-view over the laid-out positions, allowing room for
    // node radius + truncated label on each side. Never zoom in past
    // 1:1; the % button returns here instead of to an overflowing 1:1.
    const pts = Object.values(snapshot);
    let fit = { x: 0, y: 0, k: 1 };
    if (pts.length > 0) {
      const padX = narrow ? 84 : 70;
      const padY = narrow ? 44 : 34;
      const minX = Math.min(...pts.map((pt) => pt.x)) - padX;
      const maxX = Math.max(...pts.map((pt) => pt.x)) + padX;
      const minY = Math.min(...pts.map((pt) => pt.y)) - padY;
      const maxY = Math.max(...pts.map((pt) => pt.y)) + padY;
      const k = Math.max(
        0.25,
        Math.min(1, width / Math.max(1, maxX - minX), height / Math.max(1, maxY - minY)),
      );
      fit = {
        k,
        x: width / 2 - ((minX + maxX) / 2) * k,
        y: height / 2 - ((minY + maxY) / 2) * k,
      };
    }
    fitTransformRef.current = fit;
    setTransform(fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, layoutTick]);

  // Force simulation loop: repulsion + edge springs + gentle centering.
  // Skipped entirely under prefers-reduced-motion (settled above).
  useEffect(() => {
    if (!graph || graph.nodes.length === 0 || reducedMotion) return;
    let frame = 0;
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      frame += 1;
      if (alphaRef.current <= 0.01) return;
      alphaRef.current = Math.max(0, alphaRef.current * 0.985);
      stepGraphLayout(graph, posRef.current, sizeRef.current, alphaRef.current);
      if (frame % 2 === 0) {
        const snapshot: Record<string, { x: number; y: number }> = {};
        for (const node of graph.nodes) {
          const p = posRef.current.get(node.id);
          if (p) snapshot[node.id] = { x: p.x, y: p.y };
        }
        setPositions(snapshot);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [graph, reducedMotion]);

  const hoverNeighbors = useMemo(() => {
    const set = new Set<string>();
    if (!graph || !hoverId) return set;
    set.add(hoverId);
    for (const edge of graph.edges) {
      if (edge.source === hoverId) set.add(edge.target);
      if (edge.target === hoverId) set.add(edge.source);
    }
    return set;
  }, [graph, hoverId]);

  function clientToWorld(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return { x: size.width / 2, y: size.height / 2 };
    const rect = svg.getBoundingClientRect();
    const t = transformRef.current;
    return {
      x: (clientX - rect.left - t.x) / t.k,
      y: (clientY - rect.top - t.y) / t.k,
    };
  }

  /** Zoom keeping the world point under (clientX, clientY) pinned there. */
  function zoomAt(clientX: number, clientY: number, factor: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    setTransform((t) => {
      const k = Math.min(3, Math.max(0.3, t.k * factor));
      const worldX = (px - t.x) / t.k;
      const worldY = (py - t.y) / t.k;
      return { k, x: px - worldX * k, y: py - worldY * k };
    });
  }

  function zoomCenter(factor: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (pointersRef.current.size === 2) {
      // Second finger: pinch takes over from pan/node drag.
      dragRef.current = null;
      panRef.current = null;
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
      };
      return;
    }
    if ((event.target as Element).closest(".graph-node")) return;
    panRef.current = { clientX: event.clientX, clientY: event.clientY, x: transform.x, y: transform.y };
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (pointersRef.current.has(event.pointerId)) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinchRef.current && pointersRef.current.size >= 2) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const pinch = pinchRef.current;
      if (pinch.dist > 0) {
        // Pan by the centre movement, then zoom around the centre.
        setTransform((t) => ({ ...t, x: t.x + (cx - pinch.cx), y: t.y + (cy - pinch.cy) }));
        zoomAt(cx, cy, dist / pinch.dist);
      }
      pinchRef.current = { dist, cx, cy };
      return;
    }
    if (dragRef.current) {
      const drag = dragRef.current;
      const world = clientToWorld(event.clientX, event.clientY);
      const p = posRef.current.get(drag.id);
      if (p) {
        if (Math.abs(world.x - p.x) > 2 || Math.abs(world.y - p.y) > 2) drag.moved = true;
        p.x = world.x;
        p.y = world.y;
        p.vx = 0;
        p.vy = 0;
        setPositions((current) => ({ ...current, [drag.id]: { x: p.x, y: p.y } }));
        if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.35);
      }
      return;
    }
    if (panRef.current) {
      const pan = panRef.current;
      // viewBox units are CSS pixels, so the canvas tracks the pointer 1:1.
      setTransform((t) => ({ ...t, x: pan.x + (event.clientX - pan.clientX), y: pan.y + (event.clientY - pan.clientY) }));
    }
  }

  function endPointer(event: React.PointerEvent<SVGSVGElement>, cancelled: boolean) {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (dragRef.current && !cancelled) {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag.moved) {
        const node = graph?.nodes.find((item) => item.id === drag.id);
        if (node?.kind === "tag" || drag.id.startsWith("#")) {
          onOpenTag(drag.id.replace(/^#/, ""));
        } else if (node && !node.resolved) {
          // Unresolved target: offer to create it instead of navigating
          // to a note that does not exist.
          setCreateTarget({ id: node.id, title: node.title || node.id });
        } else {
          onOpenNote(drag.id);
        }
      }
      if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.6);
    } else if (cancelled) {
      dragRef.current = null;
    }
    panRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  async function createUnresolved() {
    if (!createTarget || creating) return;
    setCreating(true);
    try {
      const created = await apiClient.createNote({ title: createTarget.title });
      setCreateTarget(null);
      onToast(tr(lang, "已创建笔记", "Note created"), "success");
      load();
      onOpenNote(created.path);
    } catch (err) {
      onToast(errorMessage(err, tr(lang, "创建失败", "Create failed")), "error");
    } finally {
      setCreating(false);
    }
  }

  // Labels fade out as you zoom out (hubs and the hovered neighbourhood
  // stay readable), instead of a wall of overlapping text.
  const labelOpacity = (nodeId: string) => {
    if (hoverId) return hoverNeighbors.has(nodeId) ? 1 : 0.15;
    const degree = degrees.get(nodeId) ?? 0;
    if (transform.k >= 0.85) return 1;
    if (transform.k >= 0.55) return degree >= 3 ? 1 : 0.35;
    return degree >= 6 ? 0.9 : 0;
  };

  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <div className="graph-tools">
          <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "全部笔记与标签 · 全部深度", "All notes and tags · full depth")}</span>
          <Button variant="outline" type="button" className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs" onClick={() => setLayoutTick((v) => v + 1)}>
            <RefreshCw className="size-3.5" /> {tr(lang, "重新布局", "Relayout")}
          </Button>
        </div>
        <div className="graph-zoom">
          <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" aria-label={tr(lang, "放大", "Zoom in")} onClick={() => zoomCenter(1.25)}>+</Button>
          <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" aria-label={tr(lang, "缩小", "Zoom out")} onClick={() => zoomCenter(0.8)}>−</Button>
          <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => setTransform(fitTransformRef.current)}>
            {Math.round(transform.k * 100)}%
          </Button>
        </div>
        <div className="graph-meta">
          {graph ? (
            <>
              {graph.nodes.length} {tr(lang, "个节点", "nodes")} · {graph.edges.length} {tr(lang, "条连线", "edges")}
            </>
          ) : (
            showSkeleton && <PillSkeleton className="h-[16px] w-[120px]" />
          )}
          {graph?.truncated && <Badge variant="secondary" className="badge amber ml-2 inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">{tr(lang, "已截断", "Truncated")}</Badge>}
        </div>
      </div>
      <div className="graph-canvas" ref={canvasRef}>
        {showSkeleton && <GraphCanvasSkeleton />}
        {graph && (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${size.width} ${size.height}`}
            role="img"
            aria-label={tr(lang, "全局图谱", "Global graph")}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => endPointer(event, false)}
            onPointerCancel={(event) => endPointer(event, true)}
            onWheel={(event) => {
              event.preventDefault();
              zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 0.89);
            }}
          >
            <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.k})`}>
              {graph.edges.map((edge, index) => {
                const from = positions[edge.source];
                const to = positions[edge.target];
                if (!from || !to) return null;
                const active = hoverId ? (edge.source === hoverId || edge.target === hoverId) : false;
                return (
                  <line
                    key={`${edge.source}-${edge.target}-${index}`}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={
                      edge.status === "resolved"
                        ? edge.relation === "tag"
                          ? "rgba(124, 92, 255, 0.35)"
                          : "var(--border-strong)"
                        : "rgba(224,62,62,.35)"
                    }
                    strokeDasharray={edge.relation === "tag" ? "4 3" : undefined}
                    strokeWidth={(active ? 2.2 : 1.3) / transform.k}
                    opacity={hoverId && !active ? 0.2 : 0.9}
                  />
                );
              })}
              {graph.nodes.map((node) => {
                const pos = positions[node.id];
                if (!pos) return null;
                const isTag = node.kind === "tag" || node.id.startsWith("#");
                const degree = degrees.get(node.id) ?? 0;
                const radius = isTag ? 8 : Math.min(11, 5.5 + degree * 1.2);
                const dim = hoverId && !hoverNeighbors.has(node.id);
                return (
                  <g
                    key={node.id}
                    className="graph-node cursor-pointer [&_text]:fill-[var(--foreground)] [&_text]:text-[9px] [&_circle]:transition-[r] [&_circle]:duration-150"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    opacity={dim ? 0.22 : 1}
                    onPointerDown={() => {
                      if (pointersRef.current.size > 0) return;
                      dragRef.current = { id: node.id, moved: false };
                      if (!reducedMotion) alphaRef.current = Math.max(alphaRef.current, 0.4);
                    }}
                    onPointerEnter={() => setHoverId(node.id)}
                    onPointerLeave={() => setHoverId(null)}
                  >
                    <circle
                      r={radius}
                      fill={
                        isTag
                          ? "var(--brand3)"
                          : node.resolved
                            ? "var(--brand2)"
                            : "var(--muted-foreground)"
                      }
                      stroke={node.resolved || isTag ? "transparent" : "var(--destructive)"}
                      strokeDasharray={node.resolved || isTag ? undefined : "3 2"}
                      strokeWidth={1.5}
                    />
                    <title>{node.title}</title>
                    <text
                      y={radius + 15}
                      textAnchor="middle"
                      opacity={labelOpacity(node.id)}
                      style={reducedMotion ? undefined : { transition: "opacity 0.18s ease" }}
                    >
                      {truncateGraphLabel(node.title, size.width < 520 ? 14 : 20)}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        )}
        {!graph && !loading && (
          <div className={emptyStateSmallClass}>
            <Network className="size-6" />
            <p>{tr(lang, "没有可显示的节点。", "No nodes to show.")}</p>
          </div>
        )}
      </div>
      <div className="graph-legend">
        <span><i style={{ background: "var(--brand2)" }} /> {tr(lang, "已解析链接", "Resolved link")}</span>
        <span><i style={{ background: "var(--muted-foreground)" }} /> {tr(lang, "未解析（点击可创建）", "Unresolved (click to create)")}</span>
        <span><i style={{ background: "var(--brand3)" }} /> {tr(lang, "标签", "Tag")}</span>
        <span className="ml-auto">{tr(lang, "拖拽节点 / 拖拽空白平移 / 滚轮或双指缩放", "Drag nodes · drag canvas to pan · scroll or pinch to zoom")}</span>
      </div>
      <ConfirmModal
        open={!!createTarget}
        title={tr(lang, "创建这篇笔记？", "Create this note?")}
        message={tr(
          lang,
          `「${createTarget?.title ?? ""}」还不存在。创建后，指向它的链接就会连上。`,
          `“${createTarget?.title ?? ""}” does not exist yet. Creating it will connect the links that point to it.`,
        )}
        confirmLabel={creating ? tr(lang, "创建中…", "Creating…") : tr(lang, "创建笔记", "Create note")}
        onClose={() => setCreateTarget(null)}
        onConfirm={() => void createUnresolved()}
      />
    </div>
  );
}

/** Graph node labels are centred on the node; long titles overlap
 * neighbours and clip at the canvas edge, so cap their length. */
function truncateGraphLabel(title: string, max: number): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

/** Global-graph force constants (the local graph uses tighter ones). */
function stepGraphLayout(
  graph: VaultGraph,
  positions: Map<string, ForceNodeState>,
  size: { width: number; height: number },
  alpha: number,
) {
  stepForceLayout(graph, positions, {
    width: size.width,
    height: size.height,
    alpha,
    repulsion: 7200,
    minDist2: 120,
    springLength: 118,
    springStrength: 0.018,
    centerStrength: 0.0045,
    damping: 0.86,
  });
}
