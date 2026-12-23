"use client";

import { Fragment, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { genKeyText, genValueAttrs, config } from "@/lib/graph/layout";
import { useStatusStore } from "@/stores/statusStore";
import { useTree } from "@/stores/treeStore";
import { Background, Controls, ReactFlow, ReactFlowProvider, useViewport } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { debounce } from "lodash-es";
import { ChevronRight, Crosshair, Download, Map as MapIcon, Table2, X } from "lucide-react";
import { toast } from "sonner";
import { paintGraphSnapshot, snapshotDataUrl } from "../../../../desktop/lib/graphExport";
import { saveExportImage } from "../../../../desktop/lib/nativeWorkspace";
import { GraphWorkspaceProvider, useGraphWorkspace } from "./GraphWorkspace";
import { GRAPH_LABELS, bilingualLabel, graphLabel, isZhLocale } from "./labels";
import { GraphMinimap } from "./Minimap";
import MouseButton from "./MouseButton";
import { ObjectNode, RootNode, VirtualTargetNode } from "./Node";
import NodeContextMenu from "./NodeContextMenu";
import TableNode from "./TableNode";
import { useRevealNode, useViewportChange } from "./useViewportChange";

const GRAPH_NODE_TYPES = {
  object: ObjectNode,
  root: RootNode,
  virtualTarget: VirtualTargetNode,
  table: TableNode,
};

export default function Graph() {
  return (
    <div className="relative w-full h-full">
      <ReactFlowProvider>
        <GraphWorkspaceProvider>
          <LayoutGraph />
        </GraphWorkspaceProvider>
      </ReactFlowProvider>
    </div>
  );
}

function LayoutGraph() {
  const ref = useRef<HTMLDivElement>(null);
  const isTouchpad = useStatusStore((state) => state.isTouchpad);

  const workspace = useGraphWorkspace();
  const {
    nodes,
    edges,
    flowNodes,
    applyGraph,
    rawNodes,
    rawEdges,
    focusNodeId,
    focusStats,
    focusBreadcrumb,
    focusSubgraph,
    exitFocus,
    selectedNodeId,
    selectedNodeLabel,
    canFocusSelected,
    canOpenTable,
    tableNodeId,
    tableOpen,
    toggleTableForSelected,
    showMinimap,
    toggleMinimap,
    onNodesChange,
    onEdgesChange,
    translateExtent,
  } = workspace;

  // The graph will render three times because:
  // 1. Modify text in the editor will cause `treeVersion` to change.
  // 2. A change in `treeVersion` will trigger the creation of a new graph, which will cause `nodes` to change.
  // 3. xyflow will measure the new `nodes`, which will trigger a render.
  useViewportChange(ref, applyGraph);
  useRevealNode(applyGraph);
  const viewport = useViewport();
  const tree = useTree();
  const [exporting, setExporting] = useState(false);

  const exportImage = async () => {
    const container = ref.current;
    if (!container || exporting) return;
    setExporting(true);
    try {
      const rowsFor = (nodeId: string) => {
        const treeNode = tree.node(nodeId);
        if (!treeNode) return [];
        return tree
          .mapChildren(treeNode, (child, key, index) => {
            const property = treeNode.type === "array" ? index : key;
            const attrs = genValueAttrs(child);
            return { key: genKeyText(property), value: attrs.text, kind: attrs.className.replace("text-hl-", "") };
          })
          .filter((row): row is { key: string; value: string; kind: string } => row !== null);
      };
      const canvas = document.createElement("canvas");
      paintGraphSnapshot(canvas, {
        width: container.clientWidth,
        height: container.clientHeight,
        pixelRatio: window.devicePixelRatio || 1,
        viewport,
        nodes,
        edges,
        rowsFor,
      });
      const name = `json4u-graph-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      const outcome = await saveExportImage(name, snapshotDataUrl(canvas), "png");
      if (outcome.saved) toast.success(isZhLocale() ? "图像已导出" : "Image exported");
    } catch (error) {
      toast.error(String(error));
    } finally {
      setExporting(false);
    }
  };

  const minimapTitle = showMinimap
    ? bilingualLabel(GRAPH_LABELS.minimapHide.zh, GRAPH_LABELS.minimapHide.en)
    : bilingualLabel(GRAPH_LABELS.minimapShow.zh, GRAPH_LABELS.minimapShow.en);
  const focusTitle = GRAPH_LABELS.focusSubgraph.title;
  const exitFocusTitle = GRAPH_LABELS.exitFocus.title;
  const tableTitle = canOpenTable
    ? GRAPH_LABELS.tableNode.title
    : bilingualLabel(GRAPH_LABELS.tableNodeDisabled.zh, GRAPH_LABELS.tableNodeDisabled.en);
  const statsText = focusStats
    ? isZhLocale()
      ? `${focusStats.nodeCount} 节点 · ${focusStats.edgeCount} 边${focusStats.truncated ? "（已截断）" : ""}`
      : `${focusStats.nodeCount} nodes · ${focusStats.edgeCount} edges${focusStats.truncated ? " (truncated)" : ""}`
    : "";

  return (
    <>
      <div className="absolute right-2 top-2 z-10 flex max-w-[55%] flex-wrap items-center justify-end gap-1">
        <Button
          size="xs"
          variant={showMinimap ? "default" : "outline"}
          onClick={toggleMinimap}
          title={minimapTitle}
          aria-label={minimapTitle}
          aria-pressed={showMinimap}
          data-testid="graph-minimap-toggle"
        >
          <MapIcon className="mr-1 h-3.5 w-3.5" />
          {graphLabel(GRAPH_LABELS.minimapShow.zh, "Minimap")}
        </Button>
        <Button
          size="xs"
          variant={focusNodeId !== null && focusNodeId === selectedNodeId ? "default" : "outline"}
          disabled={!canFocusSelected}
          onClick={() => selectedNodeId && focusSubgraph(selectedNodeId)}
          title={canFocusSelected ? focusTitle : `${bilingualLabel(GRAPH_LABELS.focusSubgraph.zh, GRAPH_LABELS.focusSubgraph.en)} — ${graphLabel("先选中节点", "select a node first")}`}
          aria-label={focusTitle}
          aria-pressed={focusNodeId !== null && focusNodeId === selectedNodeId}
          data-testid="graph-focus-button"
        >
          <Crosshair className="mr-1 h-3.5 w-3.5" />
          {graphLabel(GRAPH_LABELS.focusSubgraph.zh, "Focus")}
        </Button>
        {focusNodeId && (
          <Button
            size="xs"
            variant="secondary"
            onClick={exitFocus}
            title={exitFocusTitle}
            aria-label={exitFocusTitle}
            data-testid="graph-exit-focus-button"
          >
            <X className="mr-1 h-3.5 w-3.5" />
            {graphLabel(GRAPH_LABELS.exitFocus.zh, "Exit focus")}
          </Button>
        )}
        <Button
          size="xs"
          variant={tableOpen && tableNodeId === selectedNodeId ? "default" : "outline"}
          disabled={!canOpenTable}
          onClick={toggleTableForSelected}
          title={tableTitle}
          aria-label={tableTitle}
          aria-pressed={tableOpen && tableNodeId === selectedNodeId}
          data-testid="graph-table-button"
        >
          <Table2 className="mr-1 h-3.5 w-3.5" />
          {graphLabel(GRAPH_LABELS.tableNode.zh, "Table")}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={exporting}
          onClick={() => void exportImage()}
          title="Export PNG"
        >
          <Download className="mr-1 h-3.5 w-3.5" />
          PNG
        </Button>
      </div>

      {focusNodeId && (
        <div
          className="absolute left-2 top-2 z-10 flex max-w-[42%] flex-wrap items-center gap-1 rounded-md border border-border bg-background/95 px-2 py-1 text-xs shadow-sm"
          role="navigation"
          aria-label={bilingualLabel("聚焦路径", "Focus breadcrumb")}
          data-testid="graph-focus-breadcrumb"
        >
          {focusBreadcrumb.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
              {item.isCurrent ? (
                <span
                  className="max-w-[140px] truncate px-1 py-0.5 font-medium"
                  aria-current="page"
                  title={item.label}
                  data-testid="graph-breadcrumb-current"
                >
                  {item.label}
                </span>
              ) : (
                <button
                  type="button"
                  className="max-w-[120px] truncate rounded px-1 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  title={`${item.label} — ${bilingualLabel("聚焦到此节点", "Focus this node")}`}
                  onClick={() => focusSubgraph(item.id)}
                >
                  {item.label}
                </button>
              )}
            </Fragment>
          ))}
          {statsText && (
            <span
              className={
                focusBreadcrumb.length > 0
                  ? "ml-1 border-l border-border pl-2 text-[11px] text-muted-foreground"
                  : "text-[11px] text-muted-foreground"
              }
              data-testid="graph-focus-stats"
            >
              {statsText}
            </span>
          )}
        </div>
      )}

      <ReactFlow
        ref={ref}
        panOnScroll={isTouchpad}
        panOnScrollSpeed={config.panOnScrollSpeed}
        minZoom={config.minZoom}
        maxZoom={config.maxZoom}
        reconnectRadius={config.reconnectRadius}
        colorMode={config.colorMode}
        attributionPosition={config.attributionPosition}
        nodeTypes={GRAPH_NODE_TYPES}
        defaultEdgeOptions={{
          selectable: false,
          focusable: false,
          deletable: false,
        }}
        translateExtent={translateExtent}
        // clear all animated for edges
        onPaneClick={async (_: React.MouseEvent) => {
          const result = await window.worker.clearGraphNodeSelected();
          if (result) {
            applyGraph(result.nodes, result.edges);
          }
        }}
        onError={onError}
        nodes={flowNodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodesDraggable={false}
        nodesConnectable={false}
        connectOnClick={false}
        zoomOnDoubleClick={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
      >
        <Controls showInteractive={false}>
          <MouseButton />
        </Controls>
        <Background />
        <GraphMinimap />
      </ReactFlow>
      <NodeContextMenu />
    </>
  );
}

const print008Error = debounce((code: string, message: string) => console.error(message), 100, { leading: true });

const onError = (code: string, message: string) => {
  if (code === "008") {
    print008Error(code, message);
  } else {
    console.error(message);
  }
};
