import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { ViewMode } from "@/lib/db/config";
import { config } from "@/lib/graph/layout";
import {
  hasEdgeGeometryChanges,
  hasNodePositionChanges,
  reconcileGraphEdges,
  reconcileGraphNodes,
} from "@/lib/graph/incremental";
import type { EdgeWithData, NodeWithData } from "@/lib/graph/types";
import { useStatusStore } from "@/stores/statusStore";
import { useTreeMeta } from "@/stores/treeStore";
import { useEdgesState, useNodesState, useReactFlow } from "@xyflow/react";
import { XYPosition } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { maxBy } from "lodash-es";
import { useShallow } from "zustand/shallow";

const viewportSize: [number, number] = [0, 0];

export interface GraphRenderable {
  nodes: NodeWithData[];
  edges: EdgeWithData[];
}

/** Optional workspace filter (e.g. focused subgraph) applied to every graph update. */
export type GraphFilterFn = (nodes: NodeWithData[], edges: EdgeWithData[]) => GraphRenderable;

export interface UseVirtualGraphOptions {
  /** Ref holding the active display filter. Keeping it in a ref avoids re-running worker effects. */
  filterRef?: MutableRefObject<GraphFilterFn | null>;
  /** Called before a fresh graph is applied after the document/tree layout was reset. */
  onReset?: () => void;
}

export interface UseVirtualGraphResult {
  nodes: NodeWithData[];
  edges: EdgeWithData[];
  /** Raw (unfiltered) renderable nodes from the latest worker result (after the workspace filter source). */
  rawNodes: NodeWithData[];
  rawEdges: EdgeWithData[];
  /** Increments whenever a new raw worker graph is stored, even if the display arrays are unchanged. */
  rawVersion: number;
  /** Apply a worker graph result through reconciliation and the active workspace filter. */
  applyGraph: (nodes: NodeWithData[], edges: EdgeWithData[]) => void;
  /** Re-run the workspace filter against the last raw graph (e.g. after entering/leaving focus). */
  refilter: () => void;
  onNodesChange: ReturnType<typeof useNodesState<NodeWithData>>[2];
  onEdgesChange: ReturnType<typeof useEdgesState<EdgeWithData>>[2];
  translateExtent: [[number, number], [number, number]];
}

export default function useVirtualGraph(options: UseVirtualGraphOptions = {}): UseVirtualGraphResult {
  const { version: treeVersion, needReset } = useTreeMeta();
  // Prevent the graph from being re-rendered when switching to other tabs
  const [renderedVersion, setRenderedVersion] = useState(-1);
  // nodes and edges are not all that are in the graph, but rather the ones that will be rendered.
  const [nodes, setNodes, onNodesChange] = useNodesState<NodeWithData>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<EdgeWithData>([]);
  const rawRef = useRef<GraphRenderable>({ nodes: [], edges: [] });
  const [rawVersion, setRawVersion] = useState(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const translateExtentRef = useRef<[[number, number], [number, number]]>([
    [-config.translateMargin, -config.translateMargin],
    [config.translateMargin, config.translateMargin],
  ]);

  const { setViewport } = useReactFlow();
  const { isGraphView, resetFoldStatus } = useStatusStore(
    useShallow((state) => ({
      isGraphView: state.viewMode === ViewMode.Graph,
      resetFoldStatus: state.resetFoldStatus,
    })),
  );

  const applyGraph = useCallback(
    (nextNodes: NodeWithData[], nextEdges: EdgeWithData[]) => {
      rawRef.current = { nodes: nextNodes, edges: nextEdges };
      const filter = optionsRef.current.filterRef?.current;
      const display = filter ? filter(nextNodes, nextEdges) : { nodes: nextNodes, edges: nextEdges };

      setNodes((prev) => {
        const layoutChanged = hasNodePositionChanges(prev, display.nodes);
        const result = reconcileGraphNodes(prev, display.nodes, { preservePosition: !layoutChanged });
        return result.changed ? result.items : prev;
      });
      setEdges((prev) => {
        const geometryChanged = hasEdgeGeometryChanges(prev, display.edges);
        const result = reconcileGraphEdges(prev, display.edges, { preserveGeometry: !geometryChanged });
        return result.changed ? result.items : prev;
      });
      setRawVersion((v) => v + 1);
    },
    [setNodes, setEdges],
  );

  const refilter = useCallback(() => {
    applyGraph(rawRef.current.nodes, rawRef.current.edges);
  }, [applyGraph]);

  useEffect(() => {
    if (!(window.worker && isGraphView) || renderedVersion === treeVersion) {
      console.l("skip graph render:", isGraphView, treeVersion);
      return;
    }
    let current = true;
    (async () => {
      const result = await window.worker.createGraph(needReset, treeVersion);
      if (!current || !result) return;
      const {
        levelMeta,
        renderable: { nodes, edges },
        viewport,
      } = result;

      if (needReset) {
        optionsRef.current.onReset?.();
      }
      applyGraph(nodes, edges);
      setRenderedVersion(treeVersion);

      if (needReset) {
        setViewport(viewport);
        resetFoldStatus();
      }

      const [w, h] = viewportSize;
      const px = Math.max(config.translateMargin, w / 2);
      const py = Math.max(config.translateMargin, h / 2);
      const maxX = maxBy<XYPosition>(levelMeta, "x")?.x ?? 0;
      const maxY = maxBy<XYPosition>(levelMeta, "y")?.y ?? 0;

      // fix https://github.com/xyflow/xyflow/issues/3633
      translateExtentRef.current = [
        [-px, -py],
        [maxX + px, maxY + py],
      ];

      console.l("create a new graph:", treeVersion, translateExtentRef.current, nodes.length, edges.length);
    })();
    return () => {
      current = false;
    };
  }, [isGraphView, treeVersion, needReset, renderedVersion, applyGraph]);

  return {
    nodes,
    edges,
    rawNodes: rawRef.current.nodes,
    rawEdges: rawRef.current.edges,
    rawVersion,
    applyGraph,
    refilter,
    onNodesChange,
    onEdgesChange,
    translateExtent: translateExtentRef.current,
  };
}

export function setViewportSize(width: number, height: number) {
  if (width) {
    viewportSize[0] = width;
  }
  if (height) {
    viewportSize[1] = height;
  }
}
