import type { EdgeWithData, NodeWithData } from "./types";

export interface ReconcileOptions {
  /**
   * Keep the previous node position when a node's content is updated (default: true).
   * Callers that render a freshly laid-out graph can set this to false to accept new positions.
   */
  preservePosition?: boolean;
  /** Keep the previous node `measured` dimensions when a node is updated (default: true). */
  preserveMeasured?: boolean;
}

export interface ReconcileEdgeOptions {
  /**
   * Keep the previous edge geometry (`data.start` / `data.end`) when an edge's content is updated
   * (default: true).
   */
  preserveGeometry?: boolean;
}

export interface ReconcileResult<T> {
  items: T[];
  added: number;
  removed: number;
  updated: number;
  unchanged: number;
  total: number;
  addedIds: string[];
  removedIds: string[];
  updatedIds: string[];
  /** True when at least one item was added, removed or updated. */
  changed: boolean;
}

function positionEqual(a: { x: number; y: number }, b: { x: number; y: number } | undefined) {
  return !!b && a.x === b.x && a.y === b.y;
}

function nodeContentSignature(node: NodeWithData): string {
  const d = node.data;
  return JSON.stringify([
    node.type ?? "",
    !!node.hidden,
    !!node.selected,
    node.style ?? null,
    node.className ?? null,
    node.zIndex ?? null,
    node.width ?? null,
    node.height ?? null,
    node.draggable ?? null,
    node.deletable ?? null,
    d?.parentId ?? "",
    d?.targetIds ?? [],
    d?.level ?? 0,
    d?.depth ?? 0,
    d?.width ?? 0,
    d?.height ?? 0,
    d?.kvWidthMap ?? null,
    d?.render ?? null,
    !!d?.toolbarVisible,
    d?.style ?? null,
    !!d?.selected,
    d?.selectedKvId ?? null,
  ]);
}

/**
 * Reconciles a newly generated list of graph nodes against the previous list.
 *
 * - Unchanged nodes keep the exact previous object reference (preserving position, selection and
 *   ReactFlow's internal `measured` dimensions), so ReactFlow can skip re-rendering them.
 * - Updated nodes get the new content while preserving the previous position by default.
 * - Added nodes are included as-is; removed nodes are dropped and reported in the metrics.
 */
export function reconcileGraphNodes(
  prev: NodeWithData[],
  next: NodeWithData[],
  options: ReconcileOptions = {},
): ReconcileResult<NodeWithData> {
  const preservePosition = options.preservePosition !== false;
  const preserveMeasured = options.preserveMeasured !== false;

  const prevMap = new Map<string, NodeWithData>();
  for (const node of prev) prevMap.set(node.id, node);

  const nextIds = new Set<string>();
  const items: NodeWithData[] = [];
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  let unchanged = 0;

  for (const nextNode of next) {
    nextIds.add(nextNode.id);
    const prevNode = prevMap.get(nextNode.id);
    if (!prevNode) {
      addedIds.push(nextNode.id);
      items.push(nextNode);
      continue;
    }

    const contentSame = nodeContentSignature(prevNode) === nodeContentSignature(nextNode);
    if (contentSame) {
      if (preservePosition || positionEqual(prevNode.position, nextNode.position)) {
        unchanged++;
        items.push(prevNode);
      } else {
        // Same content but a new layout position: keep identity only when possible; a new
        // position requires a new object reference.
        updatedIds.push(nextNode.id);
        const node: NodeWithData = { ...prevNode, position: { ...nextNode.position } };
        if (preserveMeasured && prevNode.measured && !node.measured) node.measured = prevNode.measured;
        items.push(node);
      }
      continue;
    }

    updatedIds.push(nextNode.id);
    const node: NodeWithData = {
      ...nextNode,
      position: preservePosition ? { ...prevNode.position } : { ...nextNode.position },
    };
    if (preserveMeasured && prevNode.measured && !node.measured) {
      node.measured = prevNode.measured;
    }
    items.push(node);
  }

  const removedIds: string[] = [];
  for (const node of prev) {
    if (!nextIds.has(node.id)) removedIds.push(node.id);
  }

  const added = addedIds.length;
  const removed = removedIds.length;
  const updated = updatedIds.length;
  return {
    items,
    added,
    removed,
    updated,
    unchanged,
    total: items.length,
    addedIds,
    removedIds,
    updatedIds,
    changed: added + removed + updated > 0,
  };
}

function edgeContentSignature(edge: EdgeWithData): string {
  const d = edge.data;
  return JSON.stringify([
    edge.source,
    edge.target,
    edge.sourceHandle ?? null,
    edge.targetHandle ?? null,
    edge.type ?? null,
    !!edge.animated,
    !!edge.hidden,
    !!edge.selected,
    edge.style ?? null,
    edge.className ?? null,
    edge.markerStart ?? null,
    edge.markerEnd ?? null,
    edge.zIndex ?? null,
    edge.selectable ?? null,
    edge.focusable ?? null,
    edge.deletable ?? null,
    d?.sourceHandleIndex ?? null,
    d?.targetHandleOffset ?? null,
    d?.style ?? null,
  ]);
}

function edgeGeometryEqual(prev: EdgeWithData, next: EdgeWithData): boolean {
  const a = prev.data;
  const b = next.data;
  if (!a || !b) return !a && !b;
  return (
    a.start?.x === b.start?.x &&
    a.start?.y === b.start?.y &&
    a.end?.x === b.end?.x &&
    a.end?.y === b.end?.y
  );
}

function cloneEdgeGeometry(edge: EdgeWithData, geometrySource: EdgeWithData): EdgeWithData {
  const source = geometrySource.data;
  if (!source || !edge.data) return edge;
  return {
    ...edge,
    data: {
      ...edge.data,
      start: { ...source.start },
      end: { ...source.end },
    },
  };
}

/**
 * Reconciles graph edges. Unchanged edges keep the previous object reference and selection state.
 * Updated edges keep the previous geometry by default (`preserveGeometry`).
 */
export function reconcileGraphEdges(
  prev: EdgeWithData[],
  next: EdgeWithData[],
  options: ReconcileEdgeOptions = {},
): ReconcileResult<EdgeWithData> {
  const preserveGeometry = options.preserveGeometry !== false;
  const prevMap = new Map<string, EdgeWithData>();
  for (const edge of prev) prevMap.set(edge.id, edge);

  const nextIds = new Set<string>();
  const items: EdgeWithData[] = [];
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  let unchanged = 0;

  for (const nextEdge of next) {
    nextIds.add(nextEdge.id);
    const prevEdge = prevMap.get(nextEdge.id);
    if (!prevEdge) {
      addedIds.push(nextEdge.id);
      items.push(nextEdge);
      continue;
    }

    const contentSame = edgeContentSignature(prevEdge) === edgeContentSignature(nextEdge);
    if (contentSame) {
      if (preserveGeometry || edgeGeometryEqual(prevEdge, nextEdge)) {
        unchanged++;
        items.push(prevEdge);
      } else {
        updatedIds.push(nextEdge.id);
        const edge: EdgeWithData = {
          ...nextEdge,
          data: prevEdge.data
            ? { ...prevEdge.data, start: { ...nextEdge.data!.start }, end: { ...nextEdge.data!.end } }
            : nextEdge.data,
        };
        items.push(edge);
      }
      continue;
    }

    updatedIds.push(nextEdge.id);
    const edge = preserveGeometry ? cloneEdgeGeometry(nextEdge, prevEdge) : nextEdge;
    items.push(edge);
  }

  const removedIds: string[] = [];
  for (const edge of prev) {
    if (!nextIds.has(edge.id)) removedIds.push(edge.id);
  }

  const added = addedIds.length;
  const removed = removedIds.length;
  const updated = updatedIds.length;
  return {
    items,
    added,
    removed,
    updated,
    unchanged,
    total: items.length,
    addedIds,
    removedIds,
    updatedIds,
    changed: added + removed + updated > 0,
  };
}

/** Returns true when two node arrays have identical positions for every shared node id. */
export function hasNodePositionChanges(prev: NodeWithData[], next: NodeWithData[]): boolean {
  if (prev.length === 0) return false;
  const prevMap = new Map<string, NodeWithData>();
  for (const node of prev) prevMap.set(node.id, node);
  for (const node of next) {
    const old = prevMap.get(node.id);
    if (old && !positionEqual(old.position, node.position)) return true;
  }
  return false;
}

/** Returns true when two edge arrays have identical geometry for every shared edge id. */
export function hasEdgeGeometryChanges(prev: EdgeWithData[], next: EdgeWithData[]): boolean {
  if (prev.length === 0) return false;
  const prevMap = new Map<string, EdgeWithData>();
  for (const edge of prev) prevMap.set(edge.id, edge);
  for (const edge of next) {
    const old = prevMap.get(edge.id);
    if (old && !edgeGeometryEqual(old, edge)) return true;
  }
  return false;
}
