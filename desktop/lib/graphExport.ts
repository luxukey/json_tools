import { globalStyle } from "@/lib/graph/style";
import type { EdgeWithData, NodeWithData } from "@/lib/graph/types";
import type { Viewport } from "@xyflow/react";

export interface SnapshotRow {
  key: string;
  value: string;
  kind?: string;
}

export interface GraphSnapshotInput {
  width: number;
  height: number;
  pixelRatio: number;
  viewport: Viewport;
  nodes: NodeWithData[];
  edges: EdgeWithData[];
  rowsFor: (nodeId: string) => SnapshotRow[];
  background?: string;
}

const palette: Record<string, string> = {
  string: "#0f766e",
  number: "#b45309",
  boolean: "#7c3aed",
  null: "#64748b",
  object: "#1d4ed8",
  array: "#1d4ed8",
  empty: "#64748b",
};

/** Draws the currently visible graph viewport into a 2D canvas. */
export function paintGraphSnapshot(canvas: HTMLCanvasElement, input: GraphSnapshotInput) {
  const { width, height, pixelRatio, viewport, nodes, edges, rowsFor } = input;
  const ratio = Math.max(1, Math.min(3, pixelRatio || 1));
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable.");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = input.background ?? "#f8fafc";
  ctx.fillRect(0, 0, width, height);

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const toScreen = (x: number, y: number) => ({
    x: x * viewport.zoom + viewport.x,
    y: y * viewport.zoom + viewport.y,
  });

  ctx.save();
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = Math.max(1, 1.25 * viewport.zoom);
  for (const edge of edges) {
    const source = nodeMap.get(edge.source);
    const target = nodeMap.get(edge.target);
    if (!source || !target || !edge.data) continue;
    const start = edge.data.start ?? {
      x: source.position.x + source.data.width,
      y: source.position.y + globalStyle.borderWidth + (edge.data.sourceHandleIndex + 0.5) * globalStyle.kvHeight,
    };
    const end = edge.data.end ?? {
      x: target.position.x,
      y: target.position.y + (edge.data.targetHandleOffset ?? 0),
    };
    const a = toScreen(start.x, start.y);
    const b = toScreen(end.x, end.y);
    const bend = Math.max(24, Math.abs(b.x - a.x) * 0.45);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.bezierCurveTo(a.x + bend, a.y, b.x - bend, b.y, b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  for (const node of nodes) {
    if (node.type === "virtualTarget") continue;
    const topLeft = toScreen(node.position.x, node.position.y);
    const nodeWidth = Math.max(1, node.data.width * viewport.zoom);
    const nodeHeight = Math.max(1, (node.data.height || globalStyle.kvHeight) * viewport.zoom);
    if (topLeft.x > width + nodeWidth || topLeft.y > height + nodeHeight || topLeft.x + nodeWidth < 0 || topLeft.y + nodeHeight < 0) {
      continue;
    }
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = node.data.selected ? "#a31515" : "#cbd5e1";
    ctx.lineWidth = Math.max(1, globalStyle.borderWidth * viewport.zoom);
    const radius = Math.min(6, nodeWidth / 4, nodeHeight / 4);
    ctx.beginPath();
    ctx.roundRect(topLeft.x, topLeft.y, nodeWidth, nodeHeight, radius);
    ctx.fill();
    ctx.stroke();
    ctx.clip();

    const rows = rowsFor(node.id);
    const { kvStart, kvEnd } = node.data.render ?? { kvStart: 0, kvEnd: rows.length };
    ctx.font = `${Math.max(7, Math.min(16, 12 * viewport.zoom))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textBaseline = "middle";
    const rowHeight = globalStyle.kvHeight * viewport.zoom;
    for (let index = kvStart; index < Math.min(kvEnd, rows.length); index++) {
      const row = rows[index];
      if (!row) continue;
      const y = topLeft.y + globalStyle.borderWidth * viewport.zoom + (index - kvStart + 0.5) * rowHeight;
      const padding = globalStyle.padding * viewport.zoom;
      const keyText = row.key.length > 46 ? `${row.key.slice(0, 43)}…` : row.key;
      ctx.fillStyle = "#7c3aed";
      ctx.fillText(keyText, topLeft.x + padding, y, Math.max(10, nodeWidth * 0.45));
      const keyWidth = Math.min(globalStyle.maxKeyWidth * viewport.zoom, ctx.measureText(keyText).width + globalStyle.kvGap * viewport.zoom);
      ctx.fillStyle = palette[row.kind ?? "string"] ?? "#0f172a";
      const valueText = row.value.length > 80 ? `${row.value.slice(0, 77)}…` : row.value;
      ctx.fillText(valueText, topLeft.x + padding + keyWidth, y, Math.max(10, nodeWidth - keyWidth - padding * 1.5));
    }
    ctx.restore();
  }
  return canvas;
}

export function snapshotDataUrl(canvas: HTMLCanvasElement) {
  return canvas.toDataURL("image/png");
}
