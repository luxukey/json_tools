"use client";

import { memo, useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clipRectToMinimap,
  computeGraphBounds,
  computeMinimapTransform,
  computeViewportRect,
  getMinimapNodes,
  getNodeBoxSize,
  minimapPointToFlow,
  transformRectToMinimap,
  type BoundsRect,
  type MinimapTransform,
} from "@/lib/graph/minimap";
import { GRAPH_LABELS } from "./labels";
import { useGraphWorkspace } from "./GraphWorkspace";
import { Panel, useReactFlow, useStore, useViewport } from "@xyflow/react";

export const MINIMAP_WIDTH = 180;
export const MINIMAP_HEIGHT = 120;
export const MINIMAP_PADDING = 8;

interface MinimapNodeShape {
  id: string;
  rect: BoundsRect;
  selected: boolean;
  root: boolean;
}

interface MinimapEdgeShape {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function toMinimapRect(
  position: { x: number; y: number },
  size: { width: number; height: number },
  transform: MinimapTransform,
): BoundsRect {
  return transformRectToMinimap({ x: position.x, y: position.y, width: size.width, height: size.height }, transform);
}

/**
 * Lightweight custom SVG minimap. Throws if used outside GraphWorkspaceProvider (rendered inside
 * LayoutGraph); the provider itself must be inside ReactFlowProvider.
 */
export const GraphMinimap = memo(() => {
  const { nodes, edges, showMinimap } = useGraphWorkspace();
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const viewport = useViewport();
  const { setCenter } = useReactFlow();
  const flowWidth = useStore((s) => s.width);
  const flowHeight = useStore((s) => s.height);

  const bounds = useMemo(() => computeGraphBounds(nodes, { padding: 24 }), [nodes]);
  const transform = useMemo(
    () =>
      computeMinimapTransform(
        bounds,
        { width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT },
        MINIMAP_PADDING,
      ),
    [bounds],
  );

  const minimapNodes = useMemo<MinimapNodeShape[]>(() => {
    return getMinimapNodes(nodes).map((node) => ({
      id: node.id,
      rect: toMinimapRect(node.position, getNodeBoxSize(node), transform),
      selected: !!(node.data?.selected ?? node.selected),
      root: node.type === "root",
    }));
  }, [nodes, transform]);

  const minimapEdges = useMemo<MinimapEdgeShape[]>(() => {
    const nodeIds = new Set(minimapNodes.map((node) => node.id));
    const result: MinimapEdgeShape[] = [];
    for (const edge of edges) {
      if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
      const start = edge.data?.start;
      const end = edge.data?.end;
      if (
        !start ||
        !end ||
        !Number.isFinite(start.x) ||
        !Number.isFinite(start.y) ||
        !Number.isFinite(end.x) ||
        !Number.isFinite(end.y)
      ) {
        continue;
      }
      result.push({
        id: edge.id,
        x1: start.x * transform.scale + transform.offsetX,
        y1: start.y * transform.scale + transform.offsetY,
        x2: end.x * transform.scale + transform.offsetX,
        y2: end.y * transform.scale + transform.offsetY,
      });
    }
    return result;
  }, [edges, minimapNodes, transform]);

  const viewportRect = useMemo(() => {
    const flowRect = computeViewportRect(viewport, { width: flowWidth || 1, height: flowHeight || 1 });
    const rect = transformRectToMinimap(flowRect, transform);
    return clipRectToMinimap(rect, { width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }, 2);
  }, [viewport, flowWidth, flowHeight, transform]);

  const panFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return;
      const box = svg.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      const point = {
        x: ((clientX - box.left) / box.width) * MINIMAP_WIDTH,
        y: ((clientY - box.top) / box.height) * MINIMAP_HEIGHT,
      };
      const flowPoint = minimapPointToFlow(point, transform);
      setCenter(flowPoint.x, flowPoint.y, { zoom: viewport.zoom > 0 ? viewport.zoom : 1, duration: 0 });
    },
    [transform, setCenter, viewport.zoom],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      draggingRef.current = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can fail for synthetic events; dragging still works while the pointer is over the svg.
      }
      panFromClient(event.clientX, event.clientY);
    },
    [panFromClient],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!draggingRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      panFromClient(event.clientX, event.clientY);
    },
    [panFromClient],
  );

  const endDrag = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  }, []);

  if (!showMinimap || !bounds) return null;

  const label = GRAPH_LABELS.minimapHide.title;

  return (
    <Panel
      position="bottom-right"
      className="graph-minimap-panel nodrag nopan nowheel"
      style={{ marginBottom: 32, marginRight: 12 }}
    >
      <div
        className="overflow-hidden rounded-md border border-border bg-background/95 shadow-sm"
        style={{ width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
      >
        <svg
          ref={svgRef}
          width={MINIMAP_WIDTH}
          height={MINIMAP_HEIGHT}
          viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`}
          role="img"
          aria-label={label}
          data-testid="graph-minimap"
          className={`block h-full w-full touch-none select-none ${dragging ? "cursor-grabbing" : "cursor-crosshair"}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <title>{label}</title>
          <rect x={0} y={0} width={MINIMAP_WIDTH} height={MINIMAP_HEIGHT} className="fill-muted/30" />
          {minimapEdges.map((edge) => (
            <line
              key={edge.id}
              x1={edge.x1}
              y1={edge.y1}
              x2={edge.x2}
              y2={edge.y2}
              stroke="currentColor"
              className="text-muted-foreground/40"
              strokeWidth={0.8}
            />
          ))}
          {minimapNodes.map((node) => (
            <rect
              key={node.id}
              x={node.rect.x}
              y={node.rect.y}
              width={Math.max(1.5, node.rect.width)}
              height={Math.max(1, node.rect.height)}
              rx={1.5}
              fill={node.selected ? "#3b82f6" : node.root ? "#64748b" : "#94a3b8"}
              opacity={node.selected ? 1 : 0.85}
            />
          ))}
          <rect
            data-testid="graph-minimap-viewport"
            x={viewportRect.x}
            y={viewportRect.y}
            width={viewportRect.width}
            height={viewportRect.height}
            fill="rgba(59, 130, 246, 0.12)"
            stroke="#3b82f6"
            strokeWidth={1.25}
            rx={2}
            pointerEvents="none"
          />
        </svg>
      </div>
    </Panel>
  );
});
GraphMinimap.displayName = "GraphMinimap";
