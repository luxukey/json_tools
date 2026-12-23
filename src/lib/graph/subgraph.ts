import { getParentId, join, lastKey, rootMarker } from "@/lib/idgen";
import { getChildrenKeys, getRawValue, isIterable, type Node } from "@/lib/parser/node";
import type { EdgeWithData, NodeWithData } from "./types";

export const OPEN_SUBGRAPH_EVENT = "json4u:open-subgraph";

export interface OpenSubgraphEventDetail {
  nodeId: string;
  label: string;
  text: string;
}

export interface SubgraphStats {
  nodeCount: number;
  edgeCount: number;
  truncated: boolean;
}

export interface BreadcrumbItem {
  id: string;
  label: string;
  isCurrent: boolean;
}

export interface FocusSubgraphOptions {
  /** Maximum number of nodes to include (the focus node itself is always included when it exists). */
  maxNodes?: number;
  /** Include ancestor path nodes/edges in the rendered result (default: false). */
  includeAncestors?: boolean;
}

export interface FocusSubgraphResult {
  focusNodeId: string;
  found: boolean;
  nodes: NodeWithData[];
  edges: EdgeWithData[];
  /** Ancestor node ids from root to the direct parent of the focus node (metadata only unless includeAncestors). */
  ancestorIds: string[];
  stats: SubgraphStats;
}

function buildNodeMap(nodes: NodeWithData[]) {
  const map = new Map<string, NodeWithData>();
  for (const node of nodes) map.set(node.id, node);
  return map;
}

/** Label for a graph node derived from its JSON pointer id. */
export function getGraphNodeLabel(nodeId: string): string {
  if (nodeId === rootMarker) return rootMarker;
  return lastKey(nodeId) || nodeId;
}

function buildAdjacency(nodes: NodeWithData[], edges: EdgeWithData[]) {
  const nodeMap = buildNodeMap(nodes);
  const outgoing = new Map<string, string[]>();
  const incomingSources = new Map<string, string[]>();
  const childrenByParent = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string) => {
    const list = map.get(key);
    if (list) {
      if (!list.includes(value)) list.push(value);
    } else {
      map.set(key, [value]);
    }
  };

  for (const node of nodes) {
    const parentId = node.data?.parentId;
    if (parentId && parentId !== node.id && nodeMap.has(parentId)) {
      add(childrenByParent, parentId, node.id);
    }
    for (const targetId of node.data?.targetIds ?? []) {
      if (targetId !== node.id && nodeMap.has(targetId)) add(outgoing, node.id, targetId);
    }
  }

  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;
    if (edge.source !== edge.target) add(outgoing, edge.source, edge.target);
    add(incomingSources, edge.target, edge.source);
  }

  return { nodeMap, outgoing, incomingSources, childrenByParent };
}

/** Walks ancestors of `nodeId` using parentId, then incoming edges as a fallback. Returns root→parent order. */
function collectAncestorIds(nodeMap: Map<string, NodeWithData>, incomingSources: Map<string, string[]>, nodeId: string) {
  const chain: string[] = [];
  const visited = new Set<string>([nodeId]);
  let current = nodeId;
  while (true) {
    const node = nodeMap.get(current);
    const parentId = node?.data?.parentId;
    let nextId: string | undefined;
    if (parentId && parentId !== current && nodeMap.has(parentId)) {
      nextId = parentId;
    } else {
      nextId = incomingSources.get(current)?.find((id) => nodeMap.has(id) && !visited.has(id));
      // Prefer parentId even if it points to a cycle guard visited node; handled below.
      if (!nextId) {
        const fallback = incomingSources.get(current)?.find((id) => nodeMap.has(id));
        if (fallback && !visited.has(fallback)) nextId = fallback;
      }
    }
    if (!nextId || visited.has(nextId)) break;
    visited.add(nextId);
    chain.push(nextId);
    current = nextId;
  }
  return chain.reverse();
}

export function getSubgraphStats(
  nodes: Pick<NodeWithData, "id">[] | number,
  edges: Pick<EdgeWithData, "id">[] | number = [],
  options: { maxNodes?: number; truncated?: boolean } = {},
): SubgraphStats {
  const nodeCount = typeof nodes === "number" ? nodes : nodes.length;
  const edgeCount = typeof edges === "number" ? edges : edges.length;
  const truncated = options.truncated === true || (options.maxNodes !== undefined && nodeCount > options.maxNodes);
  return { nodeCount, edgeCount, truncated };
}

/**
 * Builds the focused subgraph for `focusNodeId`: the focus node plus all reachable descendant
 * nodes and edges between them. Ancestors and siblings are excluded (ancestor ids are returned as
 * breadcrumb metadata). Cycles are handled with a visited set.
 */
export function buildFocusSubgraph(
  nodes: NodeWithData[],
  edges: EdgeWithData[],
  focusNodeId: string,
  options: FocusSubgraphOptions = {},
): FocusSubgraphResult {
  const { nodeMap, outgoing, incomingSources, childrenByParent } = buildAdjacency(nodes, edges);
  if (!nodeMap.has(focusNodeId)) {
    return {
      focusNodeId,
      found: false,
      nodes: [],
      edges: [],
      ancestorIds: [],
      stats: { nodeCount: 0, edgeCount: 0, truncated: false },
    };
  }

  const ancestorIds = collectAncestorIds(nodeMap, incomingSources, focusNodeId);

  const visited = new Set<string>([focusNodeId]);
  const order: string[] = [focusNodeId];
  for (let i = 0; i < order.length; i++) {
    const current = order[i];
    const neighbors: string[] = [
      ...(outgoing.get(current) ?? []),
      ...(childrenByParent.get(current) ?? []),
      ...(nodeMap.get(current)?.data?.targetIds ?? []),
    ];
    for (const neighborId of neighbors) {
      if (!nodeMap.has(neighborId) || visited.has(neighborId)) continue;
      visited.add(neighborId);
      order.push(neighborId);
    }
  }

  let truncated = false;
  let selectedOrder = order;
  if (options.maxNodes !== undefined) {
    const limit = Math.max(1, Math.floor(options.maxNodes));
    if (order.length > limit) {
      selectedOrder = order.slice(0, limit);
      truncated = true;
    }
  }

  const included = new Set(selectedOrder);
  if (options.includeAncestors) {
    for (const id of ancestorIds) included.add(id);
  }

  const focusedNodes = nodes.filter((node) => included.has(node.id));
  const focusedEdges = edges.filter(
    (edge) =>
      included.has(edge.source) &&
      included.has(edge.target) &&
      // Keep edges that touch the focus subtree; ancestor-to-ancestor edges are only included when
      // ancestors are explicitly requested.
      (options.includeAncestors || selectedOrder.includes(edge.source) || selectedOrder.includes(edge.target)),
  );

  return {
    focusNodeId,
    found: true,
    nodes: focusedNodes,
    edges: focusedEdges,
    ancestorIds,
    stats: getSubgraphStats(focusedNodes, focusedEdges, { truncated }),
  };
}

/**
 * Builds the breadcrumb from root to the focus node. Every entry except the last can be used to
 * navigate upward in focus mode.
 */
export function buildFocusBreadcrumb(
  nodes: NodeWithData[],
  edges: EdgeWithData[],
  focusNodeId: string,
  options: { labelOf?: (node: NodeWithData) => string } = {},
): BreadcrumbItem[] {
  const { nodeMap, incomingSources } = buildAdjacency(nodes, edges);
  if (!nodeMap.has(focusNodeId)) return [];

  const ancestorIds = collectAncestorIds(nodeMap, incomingSources, focusNodeId);
  const ids = [...ancestorIds, focusNodeId];
  return ids.map((id, index) => {
    const node = nodeMap.get(id)!;
    return {
      id,
      label: options.labelOf?.(node) ?? getGraphNodeLabel(id),
      isCurrent: index === ids.length - 1,
    };
  });
}

/** Minimal tree surface needed to format a subtree. Compatible with parser `Tree` and `TreeObject`. */
export interface SubtreeTreeLike {
  node(id: string): Node | undefined;
  text?: string;
  getNodeToken?(node: Node): string;
  getChild?(node: Node, key: string): Node | undefined;
}

function treeChild(tree: SubtreeTreeLike, node: Node, key: string): Node | undefined {
  if (tree.getChild) return tree.getChild(node, key);
  const childId = node.childrenKey2Id?.[key];
  return childId ? tree.node(childId) : undefined;
}

function leafToken(tree: SubtreeTreeLike, node: Node): string {
  if (tree.getNodeToken) {
    const token = tree.getNodeToken(node);
    if (token !== undefined && token !== "") return token.trim();
  }
  if (tree.text && typeof node.offset === "number" && typeof node.length === "number") {
    const token = tree.text.slice(node.offset, node.offset + node.length).trim();
    if (token) return token;
  }
  const raw = getRawValue(node);
  if (raw !== undefined) return String(raw);
  return "null";
}

function formatNode(tree: SubtreeTreeLike, node: Node, depth: number, indentUnit: string, compact: boolean): string {
  if (!isIterable(node)) {
    const token = leafToken(tree, node);
    return compact ? token.replace(/\s+/g, " ") : token;
  }
  const keys = getChildrenKeys(node);
  if (keys.length === 0) return node.type === "array" ? "[]" : "{}";
  const isObject = node.type === "object";
  if (compact) {
    const parts = keys.map((key) => {
      const child = treeChild(tree, node, key);
      const value = child ? formatNode(tree, child, 0, "", true) : "null";
      return isObject ? `${JSON.stringify(key)}:${value}` : value;
    });
    return isObject ? `{${parts.join(",")}}` : `[${parts.join(",")}]`;
  }
  const pad = indentUnit.repeat(depth + 1);
  const closePad = indentUnit.repeat(depth);
  const lines = keys.map((key, index) => {
    const child = treeChild(tree, node, key);
    const value = child ? formatNode(tree, child, depth + 1, indentUnit, false) : "null";
    const prefix = isObject ? `${JSON.stringify(key)}: ` : "";
    const comma = index < keys.length - 1 ? "," : "";
    return `${pad}${prefix}${value}${comma}`;
  });
  return `${isObject ? "{" : "["}\n${lines.join("\n")}\n${closePad}${isObject ? "}" : "]"}`;
}

/**
 * Pretty-prints a subtree using the raw leaf tokens from the tree, preserving number precision and
 * original string escaping.
 */
export function formatSubtreeJson(
  tree: SubtreeTreeLike,
  nodeId: string,
  space: number | string = 2,
): string | undefined {
  const node = tree.node(nodeId);
  if (!node) return undefined;
  const indentUnit = typeof space === "number" ? " ".repeat(Math.max(0, space)) : space;
  if (indentUnit === "") return formatNode(tree, node, 0, "", true);
  return formatNode(tree, node, 0, indentUnit, false);
}

/** Formats a subtree as compact JSON (no extra whitespace), using raw leaf tokens. */
export function formatSubtreeCompact(tree: SubtreeTreeLike, nodeId: string): string | undefined {
  const node = tree.node(nodeId);
  if (!node) return undefined;
  return formatNode(tree, node, 0, "", true);
}

/** Formats a specific parsed node (useful inside table row builders). */
export function formatNodeCompact(tree: SubtreeTreeLike, node: Node): string {
  return formatNode(tree, node, 0, "", true);
}

/** Builds the pretty-printed text payload for the `json4u:open-subgraph` event. */
export function serializeSubgraphText(tree: SubtreeTreeLike, nodeId: string): string | undefined {
  return formatSubtreeJson(tree, nodeId, 2);
}

/** Builds the `json4u:open-subgraph` event detail for a node. */
export function createOpenSubgraphDetail(
  tree: SubtreeTreeLike,
  nodeId: string,
  options: { label?: string; fallbackText?: string } = {},
): OpenSubgraphEventDetail {
  let label = options.label;
  if (!label) {
    const node = tree.node(nodeId);
    if (node && getParentId(nodeId) === undefined) {
      label = rootMarker;
    } else {
      label = getGraphNodeLabel(nodeId);
    }
  }
  const text = serializeSubgraphText(tree, nodeId) ?? options.fallbackText ?? "";
  return { nodeId, label, text };
}

/** Utility for tests / callers that need the escaped JSON pointer of a child cell. */
export function buildGraphChildPointer(parentId: string, ...keys: (string | number)[]): string {
  return join(parentId, ...keys.map((key) => String(key)));
}
