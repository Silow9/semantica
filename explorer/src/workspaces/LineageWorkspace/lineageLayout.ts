import type { MessageKey } from "../../i18n/messages";

export const LINEAGE_NODE_WIDTH = 168;
export const LINEAGE_NODE_HEIGHT = 64;

const PROV_MESSAGE_KEYS: Record<string, MessageKey> = {
  Agent: "lineage.prov.agent",
  Activity: "lineage.prov.activity",
  Entity: "lineage.prov.entity",
};

const SIDES = ["top", "right", "bottom", "left"] as const;
export type LineageSide = (typeof SIDES)[number];

export type LineageApiNode = {
  id: string;
  label: string;
  prov_type: string;
  parent_id: string;
};

export type LineageApiEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
};

export type LineageFlowNode = {
  id: string;
  type: "entity";
  className: string;
  position: { x: number; y: number };
  data: { label: string };
  style: { width: number; height: number };
  draggable: boolean;
};

export type LineageFlowEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  label: string;
  type: "lineage";
  data: { curve: number };
  style: { stroke: string; strokeWidth: number };
};

export function lineageProvLabel(provType: string, t: (key: MessageKey) => string): string {
  const key = PROV_MESSAGE_KEYS[provType];
  return key ? t(key) : provType;
}

export function lineageProvClass(provType: string): "agent" | "activity" | "entity" {
  if (provType === "Agent") return "agent";
  if (provType === "Activity") return "activity";
  return "entity";
}

function pairKey(left: string, right: string): string {
  return left < right ? `${left}\0${right}` : `${right}\0${left}`;
}

function curvesFor(count: number): number[] {
  if (count <= 1) return [0];
  const step = 46;
  const start = -((count - 1) * step) / 2;
  return Array.from({ length: count }, (_, index) => start + index * step);
}

function bezierBow(length: number, curve: number): number {
  if (curve !== 0) {
    const cap = Math.max(36, length * 0.42);
    return Math.max(-cap, Math.min(cap, curve));
  }
  return Math.min(72, Math.max(28, length * 0.22));
}

export function undirectedEdgeGeometry(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  curve: number,
) {
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const length = Math.hypot(dx, dy) || 1;
  const normalX = -dy / length;
  const normalY = dx / length;
  const bow = bezierBow(length, curve);
  const controlX1 = sourceX + dx / 3 + normalX * bow;
  const controlY1 = sourceY + dy / 3 + normalY * bow;
  const controlX2 = sourceX + (dx * 2) / 3 + normalX * bow;
  const controlY2 = sourceY + (dy * 2) / 3 + normalY * bow;
  return {
    path: `M${sourceX},${sourceY} C${controlX1},${controlY1} ${controlX2},${controlY2} ${targetX},${targetY}`,
    labelX: sourceX * 0.125 + controlX1 * 0.375 + controlX2 * 0.375 + targetX * 0.125,
    labelY: sourceY * 0.125 + controlY1 * 0.375 + controlY2 * 0.375 + targetY * 0.125,
  };
}

function facingSide(from: { x: number; y: number }, to: { x: number; y: number }): LineageSide {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx >= 0 ? "right" : "left";
  }
  return dy >= 0 ? "bottom" : "top";
}

export function lineageHandleId(side: LineageSide, role: "out" | "in"): string {
  return `${side}-${role}`;
}

function layoutLineageNetwork(
  ids: string[],
  links: Array<{ source: string; target: string }>,
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (ids.length === 0) return positions;
  if (ids.length === 1) {
    positions.set(ids[0], { x: 40, y: 40 });
    return positions;
  }

  const radius = 220 + ids.length * 12;
  ids.forEach((id, index) => {
    const angle = (2 * Math.PI * index) / ids.length - Math.PI / 2;
    positions.set(id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
  });

  const present = new Set(ids);
  const pairs = links.filter((link) => link.source !== link.target && present.has(link.source) && present.has(link.target));
  const ideal = 300;
  const iterations = 90;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const displacement = new Map(ids.map((id) => [id, { x: 0, y: 0 }]));
    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const a = positions.get(ids[left])!;
        const b = positions.get(ids[right])!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const force = (ideal * ideal) / distance;
        dx = (dx / distance) * force;
        dy = (dy / distance) * force;
        const leftDisp = displacement.get(ids[left])!;
        const rightDisp = displacement.get(ids[right])!;
        leftDisp.x += dx;
        leftDisp.y += dy;
        rightDisp.x -= dx;
        rightDisp.y -= dy;
      }
    }
    for (const link of pairs) {
      const a = positions.get(link.source)!;
      const b = positions.get(link.target)!;
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      const distance = Math.hypot(dx, dy) || 0.01;
      const force = (distance * distance) / ideal;
      dx = (dx / distance) * force;
      dy = (dy / distance) * force;
      const sourceDisp = displacement.get(link.source)!;
      const targetDisp = displacement.get(link.target)!;
      sourceDisp.x -= dx;
      sourceDisp.y -= dy;
      targetDisp.x += dx;
      targetDisp.y += dy;
    }
    const temperature = 90 * (1 - iteration / iterations);
    for (const id of ids) {
      const point = positions.get(id)!;
      const delta = displacement.get(id)!;
      const distance = Math.hypot(delta.x, delta.y) || 0.01;
      const step = Math.min(distance, temperature);
      point.x += (delta.x / distance) * step;
      point.y += (delta.y / distance) * step;
    }
  }

  const minCenter = LINEAGE_NODE_WIDTH + 96;
  for (let pass = 0; pass < 40; pass += 1) {
    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const a = positions.get(ids[left])!;
        const b = positions.get(ids[right])!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        if (distance >= minCenter) continue;
        const push = (minCenter - distance) / 2;
        dx = (dx / distance) * push;
        dy = (dy / distance) * push;
        a.x += dx;
        a.y += dy;
        b.x -= dx;
        b.y -= dy;
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  for (const point of positions.values()) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
  }
  for (const point of positions.values()) {
    point.x = Math.round(point.x - minX + 48);
    point.y = Math.round(point.y - minY + 48);
  }
  return positions;
}

export function buildLineageElements(
  apiNodes: LineageApiNode[],
  apiEdges: LineageApiEdge[],
  t: (key: MessageKey) => string,
  translateEdge: (label: string) => string,
): { nodes: LineageFlowNode[]; edges: LineageFlowEdge[] } {
  const seenNodes = new Set<string>();
  const nodes: LineageApiNode[] = [];
  for (const node of apiNodes) {
    if (!node.id || seenNodes.has(node.id)) continue;
    seenNodes.add(node.id);
    nodes.push(node);
  }

  const positions = layoutLineageNetwork(
    nodes.map((node) => node.id),
    apiEdges.map((edge) => ({ source: edge.source, target: edge.target })),
  );

  const flowNodes: LineageFlowNode[] = nodes.map((node) => ({
    id: node.id,
    type: "entity",
    className: `lineage-prov-${lineageProvClass(node.prov_type)}`,
    data: { label: `${node.label}\n(${lineageProvLabel(node.prov_type, t)})` },
    position: positions.get(node.id) ?? { x: 48, y: 48 },
    style: { width: LINEAGE_NODE_WIDTH, height: LINEAGE_NODE_HEIGHT },
    draggable: true,
  }));

  const uniqueEdges: LineageApiEdge[] = [];
  const seenEdges = new Set<string>();
  for (const edge of apiEdges) {
    if (!edge.source || !edge.target || edge.source === edge.target) continue;
    if (!seenNodes.has(edge.source) || !seenNodes.has(edge.target)) continue;
    const key = `${pairKey(edge.source, edge.target)}\0${edge.label}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    uniqueEdges.push(edge);
  }

  const groups = new Map<string, LineageApiEdge[]>();
  for (const edge of uniqueEdges) {
    const key = pairKey(edge.source, edge.target);
    const group = groups.get(key);
    if (group) group.push(edge);
    else groups.set(key, [edge]);
  }

  const flowEdges: LineageFlowEdge[] = [];
  for (const group of groups.values()) {
    const curves = curvesFor(group.length);
    group.forEach((edge, index) => {
      const source = positions.get(edge.source)!;
      const target = positions.get(edge.target)!;
      const sourceCenter = {
        x: source.x + LINEAGE_NODE_WIDTH / 2,
        y: source.y + LINEAGE_NODE_HEIGHT / 2,
      };
      const targetCenter = {
        x: target.x + LINEAGE_NODE_WIDTH / 2,
        y: target.y + LINEAGE_NODE_HEIGHT / 2,
      };
      flowEdges.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: lineageHandleId(facingSide(sourceCenter, targetCenter), "out"),
        targetHandle: lineageHandleId(facingSide(targetCenter, sourceCenter), "in"),
        label: translateEdge(edge.label),
        type: "lineage",
        data: { curve: curves[index] ?? 0 },
        style: { stroke: "rgba(127, 208, 255, 0.85)", strokeWidth: 1.5 },
      });
    });
  }

  return { nodes: flowNodes, edges: flowEdges };
}
