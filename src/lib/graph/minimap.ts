import type { NodeWithData } from "./types";

export interface Point {
  x: number;
  y: number;
}

export interface BoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface ViewportTransform {
  x: number;
  y: number;
  zoom: number;
}

export interface MinimapTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface GraphBoundsOptions {
  /** Expand the computed bounds by this amount on every side (default: 0). */
  padding?: number;
  /** Include hidden nodes (default: false). */
  includeHidden?: boolean;
}

export interface FitViewportOptions {
  /** Fraction of the viewport reserved as padding on each side (default: 0.15). */
  padding?: number;
  minZoom?: number;
  maxZoom?: number;
}

export function isMinimapNode(node: NodeWithData): boolean {
  if (node.type === "table" || node.type === "virtualTarget") return false;
  if (node.hidden) return false;
  return true;
}

/** Returns the nodes that should be drawn in a minimap (skips hidden nodes and synthetic nodes). */
export function getMinimapNodes(nodes: NodeWithData[]): NodeWithData[] {
  return nodes.filter(isMinimapNode);
}

export function getNodeBoxSize(node: NodeWithData): Size {
  const width =
    node.data?.width && node.data.width > 0
      ? node.data.width
      : (node.measured?.width ?? node.width ?? 1);
  const height =
    node.data?.height && node.data.height > 0
      ? node.data.height
      : (node.measured?.height ?? node.height ?? 1);
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

/** Computes the bounding box of the given graph nodes in flow coordinates. */
export function computeGraphBounds(nodes: NodeWithData[], options: GraphBoundsOptions = {}): BoundsRect | null {
  const includeHidden = options.includeHidden === true;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const node of nodes) {
    if (!includeHidden && !isMinimapNode(node)) continue;
    if (includeHidden && (node.type === "table" || node.type === "virtualTarget")) continue;
    const pos = node.position;
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
    const { width, height } = getNodeBoxSize(node);
    if (!Number.isFinite(width) || !Number.isFinite(height)) continue;
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + width);
    maxY = Math.max(maxY, pos.y + height);
    count++;
  }

  if (count === 0) return null;
  const padding = options.padding ?? 0;
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2,
  };
}

/** Computes the visible flow-coordinate rectangle for a ReactFlow transform viewport. */
export function computeViewportRect(viewport: ViewportTransform, size: Size): BoundsRect {
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const width = Math.max(0, size.width);
  const height = Math.max(0, size.height);
  return {
    x: -viewport.x / zoom,
    y: -viewport.y / zoom,
    width: width / zoom,
    height: height / zoom,
  };
}

/**
 * Computes the scale/offset that fits flow-coordinate `bounds` into a minimap of `size`.
 * A point maps as: minimap = flow * scale + offset.
 */
export function computeMinimapTransform(bounds: BoundsRect | null, size: Size, padding = 8): MinimapTransform {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0 || size.width <= 0 || size.height <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }
  const usableWidth = Math.max(1, size.width - padding * 2);
  const usableHeight = Math.max(1, size.height - padding * 2);
  let scale = Math.min(usableWidth / bounds.width, usableHeight / bounds.height);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  return {
    scale,
    offsetX: (size.width - bounds.width * scale) / 2 - bounds.x * scale,
    offsetY: (size.height - bounds.height * scale) / 2 - bounds.y * scale,
  };
}

/** Transforms a flow-coordinate rectangle into minimap coordinates. */
export function transformRectToMinimap(rect: BoundsRect, transform: MinimapTransform): BoundsRect {
  return {
    x: rect.x * transform.scale + transform.offsetX,
    y: rect.y * transform.scale + transform.offsetY,
    width: rect.width * transform.scale,
    height: rect.height * transform.scale,
  };
}

/** Converts a minimap-space point back to flow coordinates. */
export function minimapPointToFlow(point: Point, transform: MinimapTransform): Point {
  const scale = transform.scale > 0 ? transform.scale : 1;
  return {
    x: (point.x - transform.offsetX) / scale,
    y: (point.y - transform.offsetY) / scale,
  };
}

/** Computes the ReactFlow viewport that fits `bounds` into a viewport `size`. */
export function computeFitViewport(
  bounds: BoundsRect,
  size: Size,
  options: FitViewportOptions = {},
): ViewportTransform {
  const padding = Math.min(0.45, Math.max(0, options.padding ?? 0.15));
  const minZoom = options.minZoom ?? 0.5;
  const maxZoom = options.maxZoom ?? 2;
  const width = Math.max(1, size.width);
  const height = Math.max(1, size.height);
  const boundsWidth = Math.max(1, bounds.width);
  const boundsHeight = Math.max(1, bounds.height);
  const usableWidth = Math.max(1, width * (1 - padding * 2));
  const usableHeight = Math.max(1, height * (1 - padding * 2));
  const zoom = Math.min(maxZoom, Math.max(minZoom, Math.min(usableWidth / boundsWidth, usableHeight / boundsHeight)));
  const centerX = bounds.x + boundsWidth / 2;
  const centerY = bounds.y + boundsHeight / 2;
  return {
    x: width / 2 - centerX * zoom,
    y: height / 2 - centerY * zoom,
    zoom,
  };
}

/** Clips a minimap-space rectangle to the minimap bounds, preserving at least a 1px indicator. */
export function clipRectToMinimap(rect: BoundsRect, size: Size, minSize = 1): BoundsRect {
  const minW = Math.min(minSize, size.width);
  const minH = Math.min(minSize, size.height);
  const x1 = Math.max(0, Math.min(size.width, rect.x));
  const y1 = Math.max(0, Math.min(size.height, rect.y));
  const x2 = Math.max(0, Math.min(size.width, rect.x + rect.width));
  const y2 = Math.max(0, Math.min(size.height, rect.y + rect.height));
  const width = Math.max(minW, x2 - x1);
  const height = Math.max(minH, y2 - y1);
  return {
    x: Math.min(Math.max(0, size.width - width), x1),
    y: Math.min(Math.max(0, size.height - height), y1),
    width,
    height,
  };
}
