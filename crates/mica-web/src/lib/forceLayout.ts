/** Mutable per-node state of a force-directed graph layout. */
export type ForceNodeState = { x: number; y: number; vx: number; vy: number };

export type ForceLayoutOptions = {
  /** Canvas size; the centering force pulls toward its middle. */
  width: number;
  height: number;
  /** Simulation heat for this tick (1 = full force, decays to 0). */
  alpha: number;
  /** Repulsion strength between every pair of nodes. */
  repulsion: number;
  /** Floor for squared distance in the repulsion term. */
  minDist2: number;
  /** Resting length of an edge spring. */
  springLength: number;
  springStrength: number;
  /** Pull toward the canvas centre, per pixel of offset. */
  centerStrength: number;
  /** Velocity kept after each tick. */
  damping: number;
  /** Nodes held in place (centre node, node being dragged). */
  pinned?: (id: string) => boolean;
  /** Optional clamp keeping nodes inside the canvas. */
  bounds?: { minX: number; maxX: number; minY: number; maxY: number };
};

/**
 * One force-simulation tick (pairwise repulsion + edge springs +
 * centering), mutating `positions` in place. Shared by the global
 * graph page and the right panel's local graph; each surface passes
 * its own constants, so their layouts are unchanged.
 */
export function stepForceLayout(
  graph: {
    nodes: readonly { id: string }[];
    edges: readonly { source: string; target: string }[];
  },
  positions: Map<string, ForceNodeState>,
  options: ForceLayoutOptions,
): void {
  const { nodes, edges } = graph;
  const force = new Map(nodes.map((node) => [node.id, { x: 0, y: 0 }]));
  const centerX = options.width / 2;
  const centerY = options.height / 2;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = positions.get(nodes[i].id);
      const b = positions.get(nodes[j].id);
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
      const rep = options.repulsion / Math.max(options.minDist2, dist2);
      const fa = force.get(nodes[i].id)!;
      const fb = force.get(nodes[j].id)!;
      fa.x += (dx / dist) * rep;
      fa.y += (dy / dist) * rep;
      fb.x -= (dx / dist) * rep;
      fb.y -= (dy / dist) * rep;
    }
  }
  for (const edge of edges) {
    const a = positions.get(edge.source);
    const b = positions.get(edge.target);
    const fa = force.get(edge.source);
    const fb = force.get(edge.target);
    if (!a || !b || !fa || !fb) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const pull = (dist - options.springLength) * options.springStrength;
    fa.x += (dx / dist) * pull;
    fa.y += (dy / dist) * pull;
    fb.x -= (dx / dist) * pull;
    fb.y -= (dy / dist) * pull;
  }
  for (const node of nodes) {
    const pos = positions.get(node.id);
    const f = force.get(node.id);
    if (!pos || !f) continue;
    if (options.pinned?.(node.id)) {
      pos.vx = 0;
      pos.vy = 0;
      continue;
    }
    f.x += (centerX - pos.x) * options.centerStrength;
    f.y += (centerY - pos.y) * options.centerStrength;
    pos.vx = (pos.vx + f.x * options.alpha) * options.damping;
    pos.vy = (pos.vy + f.y * options.alpha) * options.damping;
    pos.x += pos.vx;
    pos.y += pos.vy;
    if (options.bounds) {
      pos.x = Math.max(options.bounds.minX, Math.min(options.bounds.maxX, pos.x));
      pos.y = Math.max(options.bounds.minY, Math.min(options.bounds.maxY, pos.y));
    }
  }
}
