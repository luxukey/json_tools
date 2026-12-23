/**
 * Pure, deterministic, bounded graph layout for StreamingStructureSnapshot.
 * No React / DOM / ReactFlow dependencies.
 */

import type { StreamingStructureSnapshot, StructureNode, StructureNodeKind } from "./streamingStructure";

export type StreamingGraphNodeKind = StructureNodeKind | "more";

export interface StreamingGraphNode {
  id: string;
  label: string;
  subtitle: string;
  kind: StreamingGraphNodeKind;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  count: number;
  hasChildren: boolean;
  isExpanded: boolean;
  byteOffset?: number;
  charOffset?: number;
  /** null for the root. */
  parentId: string | null;
  /** Synthetic summary node (omitted-children gap or global visible-node cap). */
  synthetic?: boolean;
}

export interface StreamingGraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface StreamingGraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface StreamingGraph {
  nodes: StreamingGraphNode[];
  edges: StreamingGraphEdge[];
  bounds: StreamingGraphBounds;
  /** Stored structure nodes hidden by collapsed branches or a previous visible cap. */
  hiddenCount: number;
}

export interface StreamingGraphOptions {
  /**
   * Nodes that are expanded. `undefined` expands the whole stored tree
   * (subject to maxVisibleNodes); a Set expands only the listed node ids.
   */
  expandedIds?: Iterable<string> | null;
  maxVisibleNodes?: number;
  nodeWidth?: number;
  nodeHeight?: number;
  horizontalGap?: number;
  verticalGap?: number;
  padding?: number;
  language?: "en" | "zh";
}

export const DEFAULT_MAX_VISIBLE_NODES = 300;
export const DEFAULT_NODE_WIDTH = 176;
export const DEFAULT_NODE_HEIGHT = 44;
export const OVERFLOW_NODE_ID = "$::truncated";

const MAX_LABEL_CHARS = 30;
const MAX_SUBTITLE_CHARS = 44;
const MAX_VALUE_CHARS = 40;

interface InternalGraphNode extends StreamingGraphNode {
  children: InternalGraphNode[];
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function truncate(text: string, limit: number): string {
  if (limit <= 0) return "";
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function safeInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function countStoredNodes(root: StructureNode | null): number {
  if (!root) return 0;
  let count = 0;
  const stack: StructureNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as StructureNode;
    count += 1;
    for (const child of node.children) stack.push(child);
  }
  return count;
}

function containerSubtitle(kind: StreamingGraphNodeKind, childCount: number, language: "en" | "zh"): string {
  if (language === "zh") {
    if (kind === "object") return `${formatCount(childCount)} 个键`;
    if (kind === "array") return `${formatCount(childCount)} 项`;
    return "";
  }
  if (kind === "object") return `${formatCount(childCount)} keys`;
  if (kind === "array") return `${formatCount(childCount)} items`;
  return "";
}

function scalarSubtitle(node: StructureNode, language: "en" | "zh"): string {
  if (node.kind === "object" || node.kind === "array") {
    return containerSubtitle(node.kind, node.childCount, language);
  }
  const preview = node.valuePreview;
  if (node.kind === "string") {
    if (!preview) return '""';
    return `"${truncate(preview, MAX_VALUE_CHARS)}"`;
  }
  if (preview) return truncate(preview, MAX_VALUE_CHARS);
  return language === "zh" ? "空" : "empty";
}

function nodeLabel(node: StructureNode): string {
  if (node.key !== null) return truncate(node.key, MAX_LABEL_CHARS);
  if (node.index !== null) return `[${node.index}]`;
  return "$";
}

interface PlanNode {
  id: string;
  label: string;
  subtitle: string;
  kind: StreamingGraphNodeKind;
  depth: number;
  count: number;
  hasChildren: boolean;
  isExpanded: boolean;
  byteOffset?: number;
  charOffset?: number;
  parentId: string | null;
  synthetic: boolean;
  structure: StructureNode | null;
}

function sameGraphNode(a: StreamingGraphNode, b: StreamingGraphNode): boolean {
  return (
    a.id === b.id &&
    a.label === b.label &&
    a.subtitle === b.subtitle &&
    a.kind === b.kind &&
    a.depth === b.depth &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.count === b.count &&
    a.hasChildren === b.hasChildren &&
    a.isExpanded === b.isExpanded &&
    a.byteOffset === b.byteOffset &&
    a.charOffset === b.charOffset &&
    a.parentId === b.parentId &&
    Boolean(a.synthetic) === Boolean(b.synthetic)
  );
}

function sameGraphEdge(a: StreamingGraphEdge, b: StreamingGraphEdge): boolean {
  return a.id === b.id && a.source === b.source && a.target === b.target && a.label === b.label;
}

function sameBounds(a: StreamingGraphBounds, b: StreamingGraphBounds): boolean {
  return (
    a.minX === b.minX &&
    a.minY === b.minY &&
    a.maxX === b.maxX &&
    a.maxY === b.maxY &&
    a.width === b.width &&
    a.height === b.height
  );
}

/**
 * Builds a deterministic, layered, collapsible graph from a parser snapshot.
 * Positions are assigned from the left using leaf slots so topology-stable
 * updates keep existing node positions unchanged while counts grow.
 */
export function buildStreamingGraph(
  snapshot: StreamingStructureSnapshot | null | undefined,
  options: StreamingGraphOptions = {},
): StreamingGraph {
  const language = options.language === "zh" ? "zh" : "en";
  const maxVisibleNodes = safeInt(options.maxVisibleNodes, DEFAULT_MAX_VISIBLE_NODES, 1, 100_000);
  const nodeWidth = safeInt(options.nodeWidth, DEFAULT_NODE_WIDTH, 40, 2000);
  const nodeHeight = safeInt(options.nodeHeight, DEFAULT_NODE_HEIGHT, 20, 1000);
  const horizontalGap = safeInt(options.horizontalGap, 20, 0, 1000);
  const verticalGap = safeInt(options.verticalGap, 56, 0, 2000);
  const padding = safeInt(options.padding, 28, 0, 1000);

  const root = snapshot?.root ?? null;
  if (!root) {
    return {
      nodes: [],
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      hiddenCount: 0,
    };
  }

  const expandedSet: Set<string> | null =
    options.expandedIds === undefined || options.expandedIds === null
      ? null
      : options.expandedIds instanceof Set
        ? (options.expandedIds as Set<string>)
        : new Set(options.expandedIds);
  const isExpandedId = (id: string): boolean => (expandedSet ? expandedSet.has(id) : true);

  const planned: PlanNode[] = [];

  const makeMoreNode = (parentId: string, depth: number, count: number): PlanNode => ({
    id: `${parentId}::more`,
    label: language === "zh" ? `还有 ${formatCount(count)} 项` : `+${formatCount(count)} more`,
    subtitle: language === "zh" ? "已省略" : "omitted",
    kind: "more",
    depth,
    count,
    hasChildren: false,
    isExpanded: false,
    parentId,
    synthetic: true,
    structure: null,
  });

  const planNode = (structure: StructureNode, parentId: string | null): PlanNode => {
    const kind = structure.kind;
    const count = kind === "object" || kind === "array" ? structure.childCount : 0;
    const hasChildren = (kind === "object" || kind === "array") && (structure.childCount > 0 || structure.children.length > 0);
    const isExpanded = hasChildren && isExpandedId(structure.id);
    return {
      id: structure.id,
      label: nodeLabel(structure),
      subtitle: scalarSubtitle(structure, language),
      kind,
      depth: structure.depth,
      count,
      hasChildren,
      isExpanded,
      byteOffset: structure.byteOffset,
      charOffset: structure.charOffset,
      parentId,
      synthetic: false,
      structure,
    };
  };

  const visit = (structure: StructureNode, parentId: string | null): void => {
    const plan = planNode(structure, parentId);
    planned.push(plan);
    if (!plan.isExpanded) return;
    const children = structure.children;
    let insertedMore = false;
    for (let i = 0; i <= children.length; i += 1) {
      if (!insertedMore && structure.omittedChildren > 0 && i === structure.omittedAfter) {
        insertedMore = true;
        const more = makeMoreNode(structure.id, structure.depth + 1, structure.omittedChildren);
        planned.push(more);
      }
      if (i < children.length) visit(children[i], structure.id);
    }
  };

  visit(root, null);

  const totalStored = countStoredNodes(root);
  const rootId = root.id;
  let kept: PlanNode[];
  let overflowCount = 0;

  if (planned.length > maxVisibleNodes) {
    if (maxVisibleNodes === 1) {
      kept = [planned[0]];
      overflowCount = planned.length - 1;
    } else {
      const keepRealCount = maxVisibleNodes - 1;
      kept = planned.slice(0, keepRealCount);
      overflowCount = planned.length - keepRealCount;
      kept.push({
        id: OVERFLOW_NODE_ID,
        label: language === "zh" ? `还有 ${formatCount(overflowCount)} 项` : `+${formatCount(overflowCount)} more`,
        subtitle: language === "zh" ? "超出视图上限" : "over view limit",
        kind: "more",
        depth: 1,
        count: overflowCount,
        hasChildren: false,
        isExpanded: false,
        parentId: rootId,
        synthetic: true,
        structure: null,
      });
    }
  } else {
    kept = planned;
  }

  const byId = new Map<string, InternalGraphNode>();
  const ordered: InternalGraphNode[] = [];
  for (const plan of kept) {
    const graphNode: InternalGraphNode = {
      id: plan.id,
      label: plan.label,
      subtitle: plan.subtitle,
      kind: plan.kind,
      depth: plan.depth,
      x: 0,
      y: 0,
      width: nodeWidth,
      height: nodeHeight,
      count: plan.count,
      hasChildren: plan.hasChildren,
      isExpanded: plan.isExpanded,
      parentId: plan.parentId,
      children: [],
    };
    if (plan.byteOffset !== undefined) graphNode.byteOffset = plan.byteOffset;
    if (plan.charOffset !== undefined) graphNode.charOffset = plan.charOffset;
    if (plan.synthetic) graphNode.synthetic = true;
    byId.set(plan.id, graphNode);
    ordered.push(graphNode);
  }

  const rootNode = ordered[0];
  for (let i = 1; i < ordered.length; i += 1) {
    const node = ordered[i];
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else if (rootNode && node.id !== rootNode.id) {
      // Defensive fallback: attach orphaned nodes to the root.
      node.parentId = rootNode.id;
      rootNode.children.push(node);
    }
  }

  let nextLeafX = padding;
  const place = (node: InternalGraphNode): number => {
    node.y = padding + node.depth * (nodeHeight + verticalGap);
    if (node.children.length === 0) {
      node.x = nextLeafX;
      nextLeafX += nodeWidth + horizontalGap;
      return node.x;
    }
    let firstX = 0;
    for (let i = 0; i < node.children.length; i += 1) {
      const childX = place(node.children[i]);
      if (i === 0) firstX = childX;
    }
    node.x = firstX;
    return node.x;
  };
  place(rootNode);

  let maxRight = 0;
  let maxBottom = 0;
  const nodes: StreamingGraphNode[] = [];
  for (const internal of ordered) {
    const { children: _children, ...publicNode } = internal;
    void _children;
    nodes.push(publicNode);
    if (internal.x + nodeWidth > maxRight) maxRight = internal.x + nodeWidth;
    if (internal.y + nodeHeight > maxBottom) maxBottom = internal.y + nodeHeight;
  }

  const edges: StreamingGraphEdge[] = [];
  for (let i = 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node.parentId) continue;
    edges.push({ id: `${node.parentId}->${node.id}`, source: node.parentId, target: node.id });
  }

  const width = nodes.length ? maxRight + padding : 0;
  const height = nodes.length ? maxBottom + padding : 0;
  const bounds: StreamingGraphBounds = {
    minX: 0,
    minY: 0,
    maxX: width,
    maxY: height,
    width,
    height,
  };

  let keptReal = 0;
  for (const node of nodes) if (!node.synthetic) keptReal += 1;
  const hiddenCount = Math.max(0, totalStored - keptReal);

  return { nodes, edges, bounds, hiddenCount };
}

export interface StreamingGraphReconcileResult extends StreamingGraph {
  added: string[];
  removed: string[];
  updated: string[];
  unchanged: string[];
  changed: boolean;
}

/**
 * Reconciles two graph layouts. Unchanged nodes/edges reuse the previous object
 * references (and positions), so React can skip re-rendering stable subtrees.
 */
export function reconcileStreamingNodes(
  prev: StreamingGraph | null | undefined,
  next: StreamingGraph,
): StreamingGraphReconcileResult {
  const prevGraph = prev ?? null;
  const prevNodes = new Map<string, StreamingGraphNode>();
  const prevEdges = new Map<string, StreamingGraphEdge>();
  if (prevGraph) {
    for (const node of prevGraph.nodes) prevNodes.set(node.id, node);
    for (const edge of prevGraph.edges) prevEdges.set(edge.id, edge);
  }

  const added: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  const seen = new Set<string>();
  let allNodesReused = true;

  const mergedNodes: StreamingGraphNode[] = next.nodes.map((node) => {
    seen.add(node.id);
    const previous = prevNodes.get(node.id);
    if (!previous) {
      added.push(node.id);
      allNodesReused = false;
      return node;
    }
    if (sameGraphNode(previous, node)) {
      unchanged.push(node.id);
      return previous;
    }
    updated.push(node.id);
    allNodesReused = false;
    return node;
  });

  const removed: string[] = [];
  for (const id of prevNodes.keys()) if (!seen.has(id)) removed.push(id);

  const nodesOrderSame =
    prevGraph !== null &&
    prevGraph.nodes.length === mergedNodes.length &&
    mergedNodes.every((node, index) => prevGraph.nodes[index] === node);

  const finalNodes = nodesOrderSame && prevGraph ? prevGraph.nodes : mergedNodes;

  let allEdgesReused = true;
  const mergedEdges: StreamingGraphEdge[] = next.edges.map((edge) => {
    const previous = prevEdges.get(edge.id);
    if (previous && sameGraphEdge(previous, edge)) return previous;
    allEdgesReused = false;
    return edge;
  });

  const edgesOrderSame =
    prevGraph !== null &&
    prevGraph.edges.length === mergedEdges.length &&
    mergedEdges.every((edge, index) => prevGraph.edges[index] === edge);

  const finalEdges = edgesOrderSame && prevGraph ? prevGraph.edges : mergedEdges;

  let edgesChanged = !allEdgesReused || !edgesOrderSame;
  if (prevGraph) {
    const prevEdgeIds = new Set(prevGraph.edges.map((edge) => edge.id));
    const nextEdgeIds = new Set(next.edges.map((edge) => edge.id));
    if (prevEdgeIds.size !== nextEdgeIds.size) edgesChanged = true;
    else {
      for (const id of nextEdgeIds) {
        if (!prevEdgeIds.has(id)) {
          edgesChanged = true;
          break;
        }
      }
    }
  }

  const boundsSame = prevGraph !== null && sameBounds(prevGraph.bounds, next.bounds);
  const hiddenSame = prevGraph !== null && prevGraph.hiddenCount === next.hiddenCount;
  const changed =
    prevGraph === null ||
    added.length > 0 ||
    removed.length > 0 ||
    updated.length > 0 ||
    !nodesOrderSame ||
    edgesChanged ||
    !boundsSame ||
    !hiddenSame;

  return {
    nodes: finalNodes,
    edges: finalEdges,
    bounds: next.bounds,
    hiddenCount: next.hiddenCount,
    added,
    removed,
    updated,
    unchanged,
    changed,
  };
}
