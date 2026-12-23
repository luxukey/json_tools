import {
  clearNodeSelected,
  computeRevealPosition,
  toggleNodeHidden,
  toggleNodeSelected,
  triggerFoldSiblings,
} from "@/lib/graph/actions";
import { computeSourceHandleOffset, genFlowNodes, Layouter } from "@/lib/graph/layout";
import { globalStyle, initialViewport } from "@/lib/graph/style";
import type { EdgeWithData, Graph, NodeWithData, RevealPosition, SubGraph } from "@/lib/graph/types";
import { getGraphNodeId, newGraph, newSubGraph } from "@/lib/graph/utils";
import computeVirtualGraph from "@/lib/graph/virtual";
import { type GraphNodeId, isDescendant, lastKey, toJsonPointer } from "@/lib/idgen";
import { getRawValue, hasChildren, isIterable, isRoot, type Node, Tree } from "@/lib/parser";
import { buildTableGrid } from "@/lib/table/builder";
import type { TableGrid } from "@/lib/table/types";
import { newTableGrid } from "@/lib/table/utils";
import type { FunctionKeys } from "@/lib/utils";
import type { Viewport } from "@xyflow/react";
import fuzzysort from "fuzzysort";
import { keyBy } from "lodash-es";
import { createStore } from "zustand/vanilla";
import type { SearchResult } from "./types";

// NOTICE: Only exists and is used in web workers
export interface ViewState {
  tree: Tree;
  table: TableGrid;
  graph: Graph;
  graphWidth: number;
  graphHeight: number;
  graphViewport: Viewport;

  setTree: (tree: Tree) => void;
  createTable: () => TableGrid;
  createGraph: (needResetViewport: boolean) => { graph: Graph; renderable: SubGraph; viewport: Viewport };
  setGraphSize: (width?: number, height?: number) => { renderable: SubGraph; changed: boolean };
  setGraphViewport: (viewport: Viewport) => { renderable: SubGraph; changed: boolean };
  setGraphRevealPosition: (
    pos: RevealPosition,
    zoom: number,
  ) => { renderable: SubGraph; selected?: NodeWithData; center: Viewport; changed: boolean } | undefined;
  setTableRevealPosition: (pos: RevealPosition) => { row: number; col: number } | undefined;
  search: (input: string, desktop?: boolean) => SearchResult[];
}

const initialStates: Omit<ViewState, FunctionKeys<ViewState>> = {
  tree: new Tree(),
  table: newTableGrid(),
  graph: newGraph(),
  graphWidth: 0,
  graphHeight: 0,
  graphViewport: { x: globalStyle.nodeGap, y: globalStyle.nodeGap, zoom: 1 },
};

const useViewStore = createStore<ViewState>((set, get) => ({
  ...initialStates,

  setTree(tree: Tree) {
    const version = get().tree.version ?? 0;
    tree.version = version + 1;
    set({ tree });
  },

  // 5MB costs 410ms
  createTable() {
    const { tree } = get();
    const table = buildTableGrid(tree);
    set({ table });
    return table;
  },

  // 5MB costs 260ms
  createGraph(needResetViewport: boolean) {
    const { tree, graphWidth, graphHeight, graphViewport: oldViewport } = get();
    const newViewport = { ...initialViewport, zoom: oldViewport.zoom };

    if (!tree.valid()) {
      set({ graph: newGraph(), graphViewport: newViewport });
      return { graph: newGraph(), renderable: newSubGraph(), viewport: newViewport };
    }

    const built = genFlowNodes(tree);
    const previous = get().graph;
    const reuseLayout =
      !!built.layoutSignature &&
      previous.layoutSignature === built.layoutSignature &&
      previous.nodes.length === built.nodes.length &&
      previous.nodeMap &&
      previous.edgeMap &&
      !!previous.levelMeta;

    let ordered: NodeWithData[];
    let levelMeta;
    let nodeMap: Record<string, NodeWithData>;
    const edges = built.edges;
    let edgeMap: Record<string, EdgeWithData> = {};

    if (reuseLayout && previous.nodeMap && previous.edgeMap && previous.levelMeta) {
      // Layout fingerprint is unchanged: reuse positions/endpoints and skip the global layouter.
      const freshById = keyBy(built.nodes, "id");
      ordered = previous.nodes.map((oldNode) => freshById[oldNode.id]).filter(Boolean);
      for (const node of built.nodes) {
        const oldNode = previous.nodeMap[node.id];
        if (oldNode) node.position = { ...oldNode.position };
      }
      nodeMap = keyBy(ordered, "id");
      edgeMap = {};
      for (const ed of edges) {
        const oldEdge = previous.edgeMap[ed.id];
        if (oldEdge?.data) {
          ed.data!.start = { ...oldEdge.data.start };
          ed.data!.end = { ...oldEdge.data.end };
        }
        edgeMap[ed.id] = ed;
      }
      levelMeta = previous.levelMeta.map((meta) => ({ ...meta }));
    } else {
      const layout = new Layouter(tree, built.nodes, built.edges).layout();
      ordered = layout.ordered;
      levelMeta = layout.levelMeta;
      nodeMap = keyBy(ordered, "id");
      edges.forEach((ed) => {
        const source = nodeMap[ed.source];
        const target = nodeMap[ed.target];
        ed.data!.start = {
          x: source.position.x + source.data.width,
          y: source.position.y + computeSourceHandleOffset(ed.data!.sourceHandleIndex),
        };
        ed.data!.end = {
          x: target.position.x,
          y: target.position.y + ed.data!.targetHandleOffset,
        };
        edgeMap[ed.id] = ed;
      });
    }

    const graphViewport = needResetViewport ? newViewport : oldViewport;
    const graph = newGraph({
      nodes: ordered,
      edges,
      levelMeta,
      nodeMap,
      edgeMap,
      layoutSignature: built.layoutSignature,
    });
    const { renderable } = computeVirtualGraph(graph, graphWidth, graphHeight, graphViewport);
    set({ graph, graphViewport });
    return { graph, renderable, viewport: graphViewport };
  },

  setGraphSize(width?: number, height?: number) {
    const { graph, graphWidth, graphHeight, graphViewport } = get();
    const { renderable, changed } = computeVirtualGraph(
      graph,
      width ?? graphWidth,
      height ?? graphHeight,
      graphViewport,
    );
    set({ graph, graphWidth: width, graphHeight: height });
    return { renderable, changed };
  },

  setGraphViewport(viewport: Viewport) {
    const { graph, graphWidth, graphHeight } = get();
    const { renderable, changed } = computeVirtualGraph(graph, graphWidth, graphHeight, viewport);
    set({ graph, graphViewport: viewport });
    return { renderable, changed };
  },

  setGraphRevealPosition(pos: RevealPosition, zoom: number) {
    const { tree, graph, graphWidth, graphHeight } = getViewState();
    const { treeNodeId, target } = pos;
    const graphNodeId = getGraphNodeId(treeNodeId, target);

    const r = computeRevealPosition(graphWidth, graphHeight, graph, tree, pos);
    if (!r) {
      return;
    }

    const { selected } = toggleNodeSelected(graph, graphNodeId, treeNodeId);

    const viewport = { ...r.viewport, zoom };
    const { renderable, changed } = computeVirtualGraph(graph, graphWidth, graphHeight, viewport);

    set({ graph, graphViewport: viewport });
    return { renderable, selected, center: { ...r.center, zoom }, changed };
  },

  setTableRevealPosition(pos: RevealPosition) {
    const { table } = get();
    const { treeNodeId, target } = pos;
    const match = table.posMap!.get(treeNodeId);

    if (match) {
      let p = match.find((p) => p.type === target);
      if (!p) {
        p = match[match.length - 1];
      }
      return { row: p.row, col: p.col };
    }

    for (const [id, pp] of table.posMap!) {
      if (isDescendant(treeNodeId, id)) {
        const p = pp[pp.length - 1];
        return { row: p.row, col: p.col };
      }
    }

    return;
  },

  search(input: string, desktop = false) {
    const { tree } = get();
    const nodes = Object.values(tree.nodeMap);
    const keys = [(node: Node) => lastKey(node.id), (node: Node) => (!isIterable(node) && getRawValue(node)) || ""];
    if (desktop && input.startsWith("/")) keys.push((node) => toJsonPointer(node.id));

    const keysResults = fuzzysort.go(input, nodes, {
      keys,
      limit: desktop ? 200 : undefined,
    });

    const results: SearchResult[] = keysResults.map((r) => {
      const node = r.obj;
      const isMatchValue = r[0].score <= r[1].score && (!r[2] || r[2].score <= r[1].score);
      const revealTarget =
        (isRoot(node) && "graphNode") || (isMatchValue && "value") || (hasChildren(node) ? "graphNode" : "key");

      return {
        revealTarget,
        id: node.id,
        label: isMatchValue ? (getRawValue(node) ?? "") : lastKey(node.id),
      };
    });

    return results;
  },
}));

export const getViewState = useViewStore.getState;

export function clearDocumentViews(minimumVersion = 0) {
  const tree = new Tree();
  tree.version = Math.max(getViewState().tree.version ?? 0, minimumVersion) + 1;
  useViewStore.setState({ tree, graph: newGraph(), table: newTableGrid(), graphViewport: initialViewport });
}

export function createTable(version: number) {
  const state = getViewState();
  if (version !== (state.tree.version ?? 0)) return;
  const table = state.createTable();
  return { ...table, posMap: undefined };
}

export function createGraph(needResetViewport: boolean, version: number) {
  const state = getViewState();
  if (version !== (state.tree.version ?? 0)) return;
  const { graph, renderable, viewport } = state.createGraph(needResetViewport);
  return { levelMeta: graph.levelMeta, renderable, viewport };
}

export function setGraphSize(width?: number, height?: number) {
  const { renderable, changed } = getViewState().setGraphSize(width, height);
  return changed ? renderable : undefined;
}

export function setGraphViewport(viewport: Viewport) {
  const { renderable, changed } = getViewState().setGraphViewport(viewport);
  return changed ? renderable : undefined;
}

export function setGraphRevealPosition(pos: RevealPosition, zoom: number) {
  return getViewState().setGraphRevealPosition(pos, zoom);
}

export function setTableRevealPosition(pos: RevealPosition) {
  return getViewState().setTableRevealPosition(pos);
}

export function toggleGraphNodeHidden(nodeId: GraphNodeId, handleId?: string, hide?: boolean) {
  return toggleNodeHidden(getViewState().graph, nodeId, handleId, hide);
}

export function toggleGraphNodeSelected(nodeId?: GraphNodeId, selectedKvId?: string) {
  return toggleNodeSelected(getViewState().graph, nodeId, selectedKvId);
}

export function clearGraphNodeSelected() {
  return clearNodeSelected(getViewState().graph);
}

export function triggerGraphFoldSiblings(nodeId: GraphNodeId, fold: boolean) {
  return triggerFoldSiblings(getViewState().graph, nodeId, fold);
}

export function searchInView(input: string, desktop = false) {
  const { search } = getViewState();
  return search(input, desktop);
}
