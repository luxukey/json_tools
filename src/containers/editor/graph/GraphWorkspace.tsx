"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { computeFitViewport, computeGraphBounds, type Point } from "@/lib/graph/minimap";
import {
  OPEN_SUBGRAPH_EVENT,
  buildFocusBreadcrumb,
  buildFocusSubgraph,
  createOpenSubgraphDetail,
  getGraphNodeLabel,
  type BreadcrumbItem,
  type OpenSubgraphEventDetail,
  type SubgraphStats,
} from "@/lib/graph/subgraph";
import type { EdgeWithData, NodeWithData } from "@/lib/graph/types";
import { useTree, useTreeMeta } from "@/stores/treeStore";
import { useReactFlow, useStore, type Viewport } from "@xyflow/react";
import useVirtualGraph, { type GraphFilterFn, type UseVirtualGraphResult } from "./useVirtualGraph";

export const TABLE_NODE_PREFIX = "json4u-table:";
export const GRAPH_TABLE_NODE_WIDTH = 560;
export const GRAPH_TABLE_NODE_HEIGHT = 360;

export function isTableFlowNodeId(id: string): boolean {
  return id.startsWith(TABLE_NODE_PREFIX);
}

export function getTableFlowNodeTargetId(id: string): string {
  return id.startsWith(TABLE_NODE_PREFIX) ? id.slice(TABLE_NODE_PREFIX.length) : id;
}

export interface NodeContextMenuState {
  nodeId: string;
  label: string;
  x: number;
  y: number;
}

export interface GraphWorkspaceContextValue {
  /** Worker graph nodes after workspace filtering (excludes the synthetic table node). */
  nodes: NodeWithData[];
  edges: EdgeWithData[];
  /** Nodes actually passed to ReactFlow (includes the synthetic table node when open). */
  flowNodes: NodeWithData[];
  applyGraph: (nodes: NodeWithData[], edges: EdgeWithData[]) => void;
  onNodesChange: UseVirtualGraphResult["onNodesChange"];
  onEdgesChange: UseVirtualGraphResult["onEdgesChange"];
  translateExtent: UseVirtualGraphResult["translateExtent"];

  rawNodes: NodeWithData[];
  rawEdges: EdgeWithData[];

  focusNodeId: string | null;
  focusStats: SubgraphStats | null;
  focusBreadcrumb: BreadcrumbItem[];
  focusSubgraph: (nodeId: string) => void;
  exitFocus: () => void;

  selectedNodeId: string | null;
  selectedNodeLabel: string;
  selectedNodeIsArray: boolean;
  canFocusSelected: boolean;

  tableNodeId: string | null;
  tableNodePosition: Point | null;
  tableOpen: boolean;
  canOpenTable: boolean;
  toggleTableForSelected: () => void;
  closeTable: () => void;
  moveTable: (position: Point) => void;

  showMinimap: boolean;
  toggleMinimap: () => void;

  openSubgraph: (nodeId: string) => void;

  contextMenu: NodeContextMenuState | null;
  openContextMenu: (nodeId: string, x: number, y: number) => void;
  closeContextMenu: () => void;
}

const GraphWorkspaceContext = createContext<GraphWorkspaceContextValue | null>(null);

export function useGraphWorkspace(): GraphWorkspaceContextValue {
  const context = useContext(GraphWorkspaceContext);
  if (!context) {
    throw new Error("useGraphWorkspace must be used inside GraphWorkspaceProvider");
  }
  return context;
}

/** Optional variant for node renderers that may be reused outside the workspace provider in tests. */
export function useOptionalGraphWorkspace(): GraphWorkspaceContextValue | null {
  return useContext(GraphWorkspaceContext);
}

function findSelectedGraphNode(nodes: NodeWithData[]): NodeWithData | null {
  for (const node of nodes) {
    if (node.data?.selected) return node;
  }
  for (const node of nodes) {
    if (node.selected) return node;
  }
  return null;
}

function createFocusFilter(nodeId: string): GraphFilterFn {
  let last: { nodes: NodeWithData[]; edges: EdgeWithData[] } | null = null;
  return (nodes, edges) => {
    const result = buildFocusSubgraph(nodes, edges, nodeId);
    if (!result.found) {
      return last ?? { nodes: [], edges: [] };
    }
    last = { nodes: result.nodes, edges: result.edges };
    return last;
  };
}

export function GraphWorkspaceProvider({ children }: { children: ReactNode }) {
  const filterRef = useRef<GraphFilterFn | null>(null);
  const savedViewportRef = useRef<Viewport | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [tableNodeId, setTableNodeId] = useState<string | null>(null);
  const [tablePosition, setTablePosition] = useState<Point>({ x: 0, y: 0 });
  const [showMinimap, setShowMinimap] = useState(true);
  const [contextMenu, setContextMenu] = useState<NodeContextMenuState | null>(null);

  const resetWorkspace = useCallback(() => {
    filterRef.current = null;
    savedViewportRef.current = null;
    setFocusNodeId(null);
    setTableNodeId(null);
    setContextMenu(null);
  }, []);

  const {
    nodes,
    edges,
    rawNodes,
    rawEdges,
    rawVersion,
    applyGraph,
    refilter,
    onNodesChange,
    onEdgesChange,
    translateExtent,
  } = useVirtualGraph({
    filterRef,
    onReset: resetWorkspace,
  });
  const tree = useTree();
  const { version: treeVersion } = useTreeMeta();
  const { getViewport, setViewport } = useReactFlow();
  const flowWidth = useStore((s) => s.width);
  const flowHeight = useStore((s) => s.height);

  // Keep the latest tree/selection readable from stable callbacks.
  const treeRef = useRef(tree);
  treeRef.current = tree;

  const focusResult = useMemo(() => {
    if (!focusNodeId) return null;
    return buildFocusSubgraph(rawNodes, rawEdges, focusNodeId);
    // rawVersion is included so a new raw renderable (even with stale node refs) refreshes stats.
  }, [focusNodeId, rawNodes, rawEdges, rawVersion]);

  const focusBreadcrumb = useMemo(() => {
    if (!focusNodeId) return [];
    return buildFocusBreadcrumb(rawNodes, rawEdges, focusNodeId);
  }, [focusNodeId, rawNodes, rawEdges, rawVersion]);

  const restoreSavedViewport = useCallback(
    (animate: boolean) => {
      const saved = savedViewportRef.current;
      savedViewportRef.current = null;
      if (saved && flowWidth > 0 && flowHeight > 0) {
        setViewport(saved, { duration: animate ? 200 : 0 });
      }
    },
    [flowWidth, flowHeight, setViewport],
  );

  const focusSubgraph = useCallback(
    (nodeId: string) => {
      const result = buildFocusSubgraph(rawNodes, rawEdges, nodeId);
      if (!result.found) return;
      if (!focusNodeId) {
        savedViewportRef.current = getViewport();
      }
      filterRef.current = createFocusFilter(nodeId);
      setFocusNodeId(nodeId);
      setTableNodeId((current) => (current && result.nodes.some((node) => node.id === current) ? current : null));
      setContextMenu(null);
      refilter();

      const bounds = computeGraphBounds(result.nodes, { padding: 12 });
      if (bounds && flowWidth > 0 && flowHeight > 0) {
        const viewport = computeFitViewport(
          bounds,
          { width: flowWidth, height: flowHeight },
          { padding: 0.18, minZoom: 0.5, maxZoom: 1.4 },
        );
        setViewport(viewport, { duration: 250 });
      }
    },
    [rawNodes, rawEdges, rawVersion, focusNodeId, getViewport, setViewport, flowWidth, flowHeight, refilter],
  );

  const exitFocus = useCallback(() => {
    if (!focusNodeId && !filterRef.current) return;
    filterRef.current = null;
    setFocusNodeId(null);
    setContextMenu(null);
    refilter();
    restoreSavedViewport(true);
  }, [focusNodeId, refilter, restoreSavedViewport]);

  // Leaving focus when the focused node is deleted from the tree (or the document is replaced).
  useEffect(() => {
    if (!focusNodeId) return;
    if (!tree.root()) return;
    if (!tree.node(focusNodeId)) {
      filterRef.current = null;
      setFocusNodeId(null);
      setContextMenu(null);
      refilter();
      restoreSavedViewport(false);
    }
  }, [tree, treeVersion, focusNodeId, refilter, restoreSavedViewport]);

  // Close the table overlay when its target node no longer exists.
  useEffect(() => {
    if (!tableNodeId) return;
    if (!tree.root()) return;
    if (!tree.node(tableNodeId)) {
      setTableNodeId(null);
    }
  }, [tree, treeVersion, tableNodeId]);

  const selectedNode = findSelectedGraphNode(nodes);
  const selectedNodeId = selectedNode?.id ?? null;
  const selectedTreeNode = selectedNodeId ? tree.node(selectedNodeId) : undefined;
  const selectedNodeIsArray = selectedTreeNode?.type === "array";
  const selectedNodeLabel = selectedNodeId ? getGraphNodeLabel(selectedNodeId) : "";
  const canFocusSelected = !!selectedNodeId;
  const tableOpen = tableNodeId !== null;
  const canOpenTable = !!selectedNodeId && selectedNodeIsArray;

  const toggleTableForSelected = useCallback(() => {
    if (tableNodeId && tableNodeId === selectedNodeId) {
      setTableNodeId(null);
      return;
    }
    if (!selectedNodeId || !selectedNodeIsArray) return;
    const node = nodes.find((n) => n.id === selectedNodeId);
    const width = node?.data?.width ?? node?.measured?.width ?? 400;
    setTablePosition({
      x: node ? node.position.x + width + 32 : 0,
      y: node ? node.position.y : 0,
    });
    setTableNodeId(selectedNodeId);
    setContextMenu(null);
  }, [tableNodeId, selectedNodeId, selectedNodeIsArray, nodes]);

  const closeTable = useCallback(() => {
    setTableNodeId(null);
  }, []);

  const moveTable = useCallback((position: Point) => {
    setTablePosition(position);
  }, []);

  const toggleMinimap = useCallback(() => {
    setShowMinimap((v) => !v);
  }, []);

  const openSubgraph = useCallback((nodeId: string) => {
    const detail: OpenSubgraphEventDetail = createOpenSubgraphDetail(treeRef.current, nodeId, {
      label: getGraphNodeLabel(nodeId),
      fallbackText: "",
    });
    window.dispatchEvent(new CustomEvent<OpenSubgraphEventDetail>(OPEN_SUBGRAPH_EVENT, { detail }));
    setContextMenu(null);
  }, []);

  const openContextMenu = useCallback((nodeId: string, x: number, y: number) => {
    setContextMenu({ nodeId, label: getGraphNodeLabel(nodeId), x, y });
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const tableFlowNode = useMemo<NodeWithData | null>(() => {
    if (!tableNodeId) return null;
    return {
      id: `${TABLE_NODE_PREFIX}${tableNodeId}`,
      type: "table",
      position: { ...tablePosition },
      data: { tableNodeId },
      style: { width: GRAPH_TABLE_NODE_WIDTH, height: GRAPH_TABLE_NODE_HEIGHT },
      draggable: false,
      selectable: false,
      connectable: false,
      deletable: false,
      focusable: false,
      zIndex: 2000,
    } as unknown as NodeWithData;
  }, [tableNodeId, tablePosition]);

  const flowNodes = useMemo(() => (tableFlowNode ? [...nodes, tableFlowNode] : nodes), [nodes, tableFlowNode]);

  const value = useMemo<GraphWorkspaceContextValue>(
    () => ({
      nodes,
      edges,
      flowNodes,
      applyGraph,
      rawNodes,
      rawEdges,
      focusNodeId,
      focusStats: focusResult?.found ? focusResult.stats : null,
      focusBreadcrumb,
      focusSubgraph,
      exitFocus,
      selectedNodeId,
      selectedNodeLabel,
      selectedNodeIsArray,
      canFocusSelected,
      tableNodeId,
      tableNodePosition: tableNodeId ? tablePosition : null,
      tableOpen,
      canOpenTable,
      toggleTableForSelected,
      closeTable,
      moveTable,
      showMinimap,
      toggleMinimap,
      openSubgraph,
      contextMenu,
      openContextMenu,
      closeContextMenu,
      onNodesChange,
      onEdgesChange,
      translateExtent,
    }),
    [
      nodes,
      edges,
      flowNodes,
      applyGraph,
      rawNodes,
      rawEdges,
      focusNodeId,
      focusResult,
      focusBreadcrumb,
      focusSubgraph,
      exitFocus,
      selectedNodeId,
      selectedNodeLabel,
      selectedNodeIsArray,
      canFocusSelected,
      tableNodeId,
      tablePosition,
      tableOpen,
      canOpenTable,
      toggleTableForSelected,
      closeTable,
      moveTable,
      showMinimap,
      toggleMinimap,
      openSubgraph,
      contextMenu,
      openContextMenu,
      closeContextMenu,
      onNodesChange,
      onEdgesChange,
      translateExtent,
    ],
  );

  return <GraphWorkspaceContext.Provider value={value}>{children}</GraphWorkspaceContext.Provider>;
}
