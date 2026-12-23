import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Maximize2,
  Play,
  RotateCcw,
  Square,
  Workflow,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PreviewDocument, PreviewPage } from "./LargeFilePreview";
import {
  createStreamingStructureParser,
  type StreamingStructureParser,
  type StreamingStructureSnapshot,
  type StructureNode,
} from "./lib/streamingStructure";
import {
  buildStreamingGraph,
  reconcileStreamingNodes,
  type StreamingGraph,
  type StreamingGraphNode,
  type StreamingGraphOptions,
} from "./lib/streamingGraph";

export interface StreamingStructureViewProps {
  document: PreviewDocument;
  isChinese: boolean;
  /** Jumps the host preview to a byte offset (called with approximate UTF-8 byte offset). */
  onJumpToOffset?: (offset: number) => void;
  /** Optional auto-start when the component mounts / document changes. Default false. */
  autoStart?: boolean;
  /** Maximum visible graph nodes (stored tree nodes remain bounded by the parser). */
  maxVisibleNodes?: number;
}

type ReadStatus = "idle" | "running" | "cancelled" | "done" | "error";

const COMMIT_INTERVAL_MS = 120;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;

function yieldToPaint(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    signal?.addEventListener("abort", finish, { once: true });
    if (typeof requestAnimationFrame === "function") {
      const timer = setTimeout(finish, 16);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    } else {
      setTimeout(finish, 0);
    }
  });
}

function collectExpandableIds(root: StructureNode | null): Set<string> {
  const ids = new Set<string>();
  if (!root) return ids;
  const stack: StructureNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as StructureNode;
    if (
      (node.kind === "object" || node.kind === "array") &&
      (node.childCount > 0 || node.children.length > 0)
    ) {
      ids.add(node.id);
    }
    for (const child of node.children) stack.push(child);
  }
  return ids;
}

function kindGlyph(kind: StreamingGraphNode["kind"]): string {
  switch (kind) {
    case "object":
      return "{}";
    case "array":
      return "[]";
    case "string":
      return '"';
    case "number":
      return "#";
    case "boolean":
      return "TF";
    case "null":
      return "∅";
    default:
      return "…";
  }
}

function kindColorClass(kind: StreamingGraphNode["kind"]): string {
  switch (kind) {
    case "object":
      return "bg-hl-key/10 text-hl-key";
    case "array":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";
    case "string":
      return "bg-hl-string/10 text-hl-string";
    case "number":
      return "bg-hl-number/10 text-hl-number";
    case "boolean":
      return "bg-hl-boolean/10 text-hl-boolean";
    case "null":
      return "bg-hl-null/10 text-hl-null";
    default:
      return "bg-muted text-muted-foreground";
  }
}

interface GraphNodeCardProps {
  node: StreamingGraphNode;
  selected: boolean;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  onJump: (node: StreamingGraphNode) => void;
}

const GraphNodeCard = memo(function GraphNodeCard({
  node,
  selected,
  onToggle,
  onSelect,
  onJump,
}: GraphNodeCardProps) {
  const isSynthetic = node.synthetic === true || node.kind === "more";
  const style: CSSProperties = {
    left: node.x,
    top: node.y,
    width: node.width,
    height: node.height,
  };
  const className = `absolute flex items-center gap-1.5 overflow-hidden rounded-md border px-2 py-1 text-left shadow-sm transition-colors ${
    selected
      ? "border-primary bg-background ring-1 ring-primary"
      : isSynthetic
        ? "border-dashed border-border bg-muted/50 text-muted-foreground"
        : "border-border bg-background hover:bg-muted/50"
  }`;
  const title = `${node.label} · ${node.subtitle}${
    node.byteOffset !== undefined ? ` · ${node.byteOffset.toLocaleString("en-US")} B` : ""
  }`;
  const content = (
    <>
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded font-mono text-[9px] font-semibold ${kindColorClass(node.kind)}`}
        aria-hidden="true"
      >
        {kindGlyph(node.kind)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-0.5">
          {node.hasChildren &&
            (node.isExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
            ))}
          <span className="truncate font-mono text-[11px] font-medium leading-4 text-foreground">
            {node.label}
          </span>
        </span>
        <span className="truncate text-[10px] leading-3 text-muted-foreground">{node.subtitle}</span>
      </span>
    </>
  );

  if (isSynthetic) {
    return (
      <div data-graph-node={node.id} data-node-id={node.id} className={className} style={style} title={title}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-graph-node={node.id}
      data-node-id={node.id}
      className={className}
      style={style}
      title={title}
      aria-expanded={node.hasChildren ? node.isExpanded : undefined}
      aria-pressed={selected}
      aria-label={`${node.label} ${node.subtitle}`}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(node.id);
        if (node.hasChildren) onToggle(node.id);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onJump(node);
      }}
    >
      {content}
    </button>
  );
});

export default function StreamingStructureView({
  document,
  isChinese,
  onJumpToOffset,
  autoStart = false,
  maxVisibleNodes,
}: StreamingStructureViewProps) {
  const { preview } = document;

  const [status, setStatus] = useState<ReadStatus>("idle");
  const [snapshot, setSnapshot] = useState<StreamingStructureSnapshot | null>(null);
  const [readError, setReadError] = useState<string>();
  const [progressBytes, setProgressBytes] = useState(0);
  const [expandedIds, setExpandedIds] = useState<Set<string> | null>(() => new Set(["$"]));
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [pan, setPan] = useState({ x: 16, y: 16 });
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);

  const mountedRef = useRef(true);
  const runTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const parserRef = useRef<StreamingStructureParser | null>(null);
  const readBytesRef = useRef(0);
  const snapshotRef = useRef<StreamingStructureSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;
  const previewBytesRef = useRef(preview.bytes);
  previewBytesRef.current = preview.bytes;
  const onJumpRef = useRef(onJumpToOffset);
  onJumpRef.current = onJumpToOffset;

  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; panX: number; panY: number } | null>(
    null,
  );
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const autoFittedRef = useRef(false);
  const prevGraphRef = useRef<StreamingGraph | null>(null);

  const startRun = useCallback(async () => {
    if (!mountedRef.current) return;
    abortRef.current?.abort();
    runTokenRef.current += 1;
    const token = runTokenRef.current;
    const controller = new AbortController();
    abortRef.current = controller;

    parserRef.current?.dispose();
    const parser = createStreamingStructureParser({
      mode: "auto",
      expectedBytes: preview.bytes,
    });
    parserRef.current = parser;

    prevGraphRef.current = null;
    autoFittedRef.current = false;
    readBytesRef.current = 0;
    setSnapshot(parser.snapshot());
    setStatus("running");
    setReadError(undefined);
    setProgressBytes(0);
    setExpandedIds(new Set(["$"]));
    setSelectedNodeId(undefined);
    setPan({ x: 16, y: 16 });
    setZoom(1);
    zoomRef.current = 1;
    panRef.current = { x: 16, y: 16 };

    let offset = 0;
    let pages = 0;
    let lastCommit = 0;
    let lastYield = performance.now();
    const cancelled = () =>
      controller.signal.aborted || token !== runTokenRef.current || !mountedRef.current;

    try {
      while (true) {
        if (cancelled()) return;
        const page = await invoke<PreviewPage>("read_preview", {
          id: preview.id,
          offset,
          before: false,
        });
        if (cancelled()) return;
        const startOffset = offset;
        if (page.text.length > 0) parser.push(page.text);
        if (page.end <= startOffset) {
          // Guard against a stalled backend: never loop forever on the same range.
          break;
        }
        offset = page.end;
        readBytesRef.current = offset;
        pages += 1;
        const now = performance.now();
        if (now - lastCommit >= COMMIT_INTERVAL_MS) {
          lastCommit = now;
          setSnapshot(parser.snapshot());
          setProgressBytes(Math.min(offset, preview.bytes));
        }
        if (now - lastYield >= 12 || pages % 8 === 0) {
          await yieldToPaint(controller.signal);
          lastYield = performance.now();
          if (cancelled()) return;
        }
        if (page.end >= preview.bytes) break;
        if (page.text.length === 0) break;
      }
      if (cancelled()) return;
      const finalSnapshot = parser.finish();
      setSnapshot(finalSnapshot);
      setProgressBytes(preview.bytes > 0 ? Math.min(offset, preview.bytes) : offset);
      setStatus("done");
    } catch (err) {
      if (cancelled()) return;
      const message = err instanceof Error ? err.message : String(err);
      setReadError(message || (isChinese ? "读取文件失败。" : "Failed to read the file."));
      setSnapshot(parser.snapshot());
      setProgressBytes(Math.min(readBytesRef.current, preview.bytes));
      setStatus("error");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [preview.id, preview.bytes, isChinese]);

  const cancelRun = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    const parser = parserRef.current;
    if (parser) setSnapshot(parser.snapshot());
    setProgressBytes(Math.min(readBytesRef.current, previewBytesRef.current));
    setStatus("cancelled");
  }, []);

  // Track mount state; abort & dispose on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runTokenRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      parserRef.current?.dispose();
      parserRef.current = null;
    };
  }, []);

  // Reset everything when the document changes.
  useEffect(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    parserRef.current?.dispose();
    parserRef.current = null;
    prevGraphRef.current = null;
    autoFittedRef.current = false;
    readBytesRef.current = 0;
    setSnapshot(null);
    setStatus("idle");
    setReadError(undefined);
    setProgressBytes(0);
    setExpandedIds(new Set(["$"]));
    setSelectedNodeId(undefined);
    setPan({ x: 16, y: 16 });
    setZoom(1);
    zoomRef.current = 1;
    panRef.current = { x: 16, y: 16 };
    if (autoStart) void startRun();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview.id]);

  const language = isChinese ? "zh" : "en";

  const layoutGraph = useMemo(() => {
    const options: StreamingGraphOptions = {
      expandedIds: expandedIds ?? undefined,
      maxVisibleNodes,
      language,
    };
    // `expandedIds === null` means "expand all"; buildStreamingGraph treats
    // undefined as expand all, whereas a Set expands only its ids.
    return buildStreamingGraph(snapshot, expandedIds === null ? { ...options, expandedIds: undefined } : options);
  }, [snapshot, expandedIds, maxVisibleNodes, language]);

  const graph = useMemo(() => {
    const reconciled = reconcileStreamingNodes(prevGraphRef.current, layoutGraph);
    prevGraphRef.current = reconciled;
    return reconciled;
  }, [layoutGraph]);

  const nodeMap = useMemo(() => {
    const map = new Map<string, StreamingGraphNode>();
    for (const node of graph.nodes) map.set(node.id, node);
    return map;
  }, [graph.nodes]);

  const selectedNode = selectedNodeId
    ? graph.nodes.find((node) => node.id === selectedNodeId)
    : undefined;

  const isJsonlView = snapshot?.mode === "jsonl" && snapshot.jsonl !== null;
  const jsonl = snapshot?.jsonl ?? null;

  const zoomAt = useCallback((factor: number, anchor?: { x: number; y: number }) => {
    const currentZoom = zoomRef.current;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, currentZoom * factor));
    if (nextZoom === currentZoom) return;
    const nextPan = { ...panRef.current };
    const element = viewportRef.current;
    if (anchor) {
      const worldX = (anchor.x - panRef.current.x) / currentZoom;
      const worldY = (anchor.y - panRef.current.y) / currentZoom;
      nextPan.x = anchor.x - worldX * nextZoom;
      nextPan.y = anchor.y - worldY * nextZoom;
    } else if (element) {
      const cx = element.clientWidth / 2;
      const cy = element.clientHeight / 2;
      const worldX = (cx - panRef.current.x) / currentZoom;
      const worldY = (cy - panRef.current.y) / currentZoom;
      nextPan.x = cx - worldX * nextZoom;
      nextPan.y = cy - worldY * nextZoom;
    }
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  const fitView = useCallback(() => {
    const element = viewportRef.current;
    if (!element || graph.nodes.length === 0) return;
    const vw = element.clientWidth || 640;
    const vh = element.clientHeight || 420;
    const pad = 24;
    const width = Math.max(1, graph.bounds.width);
    const height = Math.max(1, graph.bounds.height);
    const scale = Math.max(
      MIN_ZOOM,
      Math.min(1.25, Math.min((vw - pad * 2) / width, (vh - pad * 2) / height)),
    );
    const nextPan = {
      x: Math.max(pad, (vw - width * scale) / 2),
      y: Math.max(pad, (vh - height * scale) / 2),
    };
    zoomRef.current = scale;
    panRef.current = nextPan;
    setZoom(scale);
    setPan(nextPan);
  }, [graph]);

  const resetView = useCallback(() => {
    const nextPan = { x: 16, y: 16 };
    zoomRef.current = 1;
    panRef.current = nextPan;
    setZoom(1);
    setPan(nextPan);
  }, []);

  // Auto-fit once per run when the first root node appears.
  useEffect(() => {
    if (graph.nodes.length === 0 || autoFittedRef.current) return;
    autoFittedRef.current = true;
    fitView();
  }, [graph, fitView]);

  // Wheel zoom with a non-passive native listener so preventDefault works.
  useEffect(() => {
    const element = viewportRef.current;
    if (!element || isJsonlView) return;
    const onWheel = (event: WheelEvent) => {
      if (!snapshotRef.current?.root) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAt(factor, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [isJsonlView, zoomAt]);

  const toggleNode = useCallback((id: string) => {
    setExpandedIds((previous) => {
      if (previous === null) {
        const all = collectExpandableIds(snapshotRef.current?.root ?? null);
        if (all.has(id)) all.delete(id);
        else all.add(id);
        return all;
      }
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectNode = useCallback((id: string) => {
    setSelectedNodeId(id);
  }, []);

  const jumpToNode = useCallback((node: StreamingGraphNode) => {
    const target = node.byteOffset ?? node.charOffset;
    if (target !== undefined) onJumpRef.current?.(target);
  }, []);

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("[data-graph-node]")) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort (unsupported in some test environments).
    }
    setDragging(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const nextPan = {
      x: drag.panX + (event.clientX - drag.startX),
      y: drag.panY + (event.clientY - drag.startY),
    };
    panRef.current = nextPan;
    setPan(nextPan);
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  }

  const number = (value: number) => value.toLocaleString(isChinese ? "zh-CN" : "en-US");
  const stats = snapshot?.stats;
  const totalBytes = preview.bytes;
  const clampedRead = totalBytes > 0 ? Math.min(progressBytes, totalBytes) : 0;
  const percent =
    status === "done" || snapshot?.done
      ? 100
      : totalBytes > 0
        ? Math.max(0, Math.min(100, Math.floor((clampedRead / totalBytes) * 100)))
        : 0;
  const running = status === "running";
  const hasGraph = graph.nodes.length > 0;

  const statusLabel = (() => {
    switch (status) {
      case "idle":
        return isChinese ? "就绪" : "Ready";
      case "running":
        return isChinese ? "正在流式解析…" : "Streaming…";
      case "cancelled":
        return isChinese ? "已取消" : "Cancelled";
      case "error":
        return isChinese ? "读取失败" : "Failed";
      case "done":
        if (snapshot?.error?.fatal) return isChinese ? "完成（存在错误）" : "Done with errors";
        return isChinese ? "已完成" : "Done";
      default:
        return "";
    }
  })();

  const startLabel = isChinese
    ? status === "idle"
      ? "构建结构图"
      : "重新构建"
    : status === "idle"
      ? "Build structure graph"
      : "Rebuild";

  const sampledWarning = snapshot?.truncated
    ? isChinese
      ? "结构已抽样：仅保留深度/节点/键数量上限内的部分结构，完整统计仍然精确。"
      : "Structure is sampled: only part of the tree within the depth/node/key limits is kept; totals remain exact."
    : null;

  const parserError = snapshot?.error;
  const idleHint = isChinese
    ? "点击“构建结构图”开始顺序读取并按块流式解析此文件。"
    : "Click “Build structure graph” to read this file sequentially and parse it incrementally in chunks.";
  const waitingHint =
    snapshot && snapshot.mode === "json" && !snapshot.root && running
      ? isChinese
        ? "正在等待结构数据…"
        : "Waiting for structure data…"
      : null;

  return (
    <section
      data-testid="streaming-structure-view"
      className="flex min-h-0 flex-1 flex-col bg-background"
      aria-label={isChinese ? "流式结构图" : "Streaming structure graph"}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-xs">
        <Button
          size="xs"
          variant="outline"
          className="h-7 gap-1 px-2 text-xs"
          disabled={running}
          onClick={() => void startRun()}
        >
          <Play className="h-3.5 w-3.5" />
          {startLabel}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs"
          disabled={!running}
          onClick={cancelRun}
        >
          <Square className="h-3 w-3" />
          {isChinese ? "取消" : "Cancel"}
        </Button>
        <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
        <Button
          size="xs"
          variant="ghost"
          className="h-7 px-2 text-xs"
          disabled={!hasGraph}
          onClick={() => setExpandedIds(null)}
        >
          {isChinese ? "全部展开" : "Expand all"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="h-7 px-2 text-xs"
          disabled={!hasGraph}
          onClick={() => setExpandedIds(new Set())}
        >
          {isChinese ? "全部折叠" : "Collapse all"}
        </Button>
        <span className="ml-auto flex items-center gap-0.5">
          <Button
            size="xs"
            variant="ghost"
            className="h-7 w-7 p-0"
            aria-label={isChinese ? "缩小" : "Zoom out"}
            title={isChinese ? "缩小" : "Zoom out"}
            disabled={!hasGraph}
            onClick={() => zoomAt(1 / 1.2)}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <span className="w-10 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            size="xs"
            variant="ghost"
            className="h-7 w-7 p-0"
            aria-label={isChinese ? "放大" : "Zoom in"}
            title={isChinese ? "放大" : "Zoom in"}
            disabled={!hasGraph}
            onClick={() => zoomAt(1.2)}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="h-7 w-7 p-0"
            aria-label={isChinese ? "适应视图" : "Fit view"}
            title={isChinese ? "适应视图" : "Fit view"}
            disabled={!hasGraph}
            onClick={fitView}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="h-7 w-7 p-0"
            aria-label={isChinese ? "重置视图" : "Reset view"}
            title={isChinese ? "重置视图" : "Reset view"}
            disabled={!hasGraph}
            onClick={resetView}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </span>
      </div>

      <div className="border-b px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <div
            className="h-1.5 min-w-16 flex-1 overflow-hidden rounded bg-muted"
            role="progressbar"
            aria-label={isChinese ? "解析进度" : "Parsing progress"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div
              className="h-full rounded bg-primary transition-[width] duration-150"
              style={{ width: `${percent}%` }}
            />
          </div>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{percent}%</span>
        </div>
        <div
          data-testid="streaming-structure-status"
          role="status"
          className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground"
        >
          <span className="font-medium text-foreground">{statusLabel}</span>
          <span className="font-mono tabular-nums">
            {number(snapshot?.bytesConsumed ?? 0)} / {number(totalBytes)} B
          </span>
          <span>
            {isChinese ? `行 ${number(snapshot?.lines ?? 0)}` : `lines ${number(snapshot?.lines ?? 0)}`}
          </span>
          <span>
            {isChinese ? `节点 ${number(stats?.nodes ?? 0)}` : `nodes ${number(stats?.nodes ?? 0)}`}
          </span>
          <span>
            {isChinese ? `深度 ${stats?.maxDepth ?? 0}` : `depth ${stats?.maxDepth ?? 0}`}
          </span>
          <span>
            {isChinese
              ? `对象 ${number(stats?.objects ?? 0)} · 数组 ${number(stats?.arrays ?? 0)}`
              : `objects ${number(stats?.objects ?? 0)} · arrays ${number(stats?.arrays ?? 0)}`}
          </span>
          <span>
            {isChinese ? `键 ${number(stats?.keys ?? 0)}` : `keys ${number(stats?.keys ?? 0)}`}
          </span>
          {isJsonlView && jsonl && (
            <span>
              {isChinese
                ? `记录 ${number(jsonl.totalRecords)}（无效行 ${number(jsonl.invalidLines)}）`
                : `records ${number(jsonl.totalRecords)} (invalid lines ${number(jsonl.invalidLines)})`}
            </span>
          )}
          {snapshot && snapshot.mode === "json" && (
            <span>
              {isChinese ? `已存节点 ${number(stats?.storedNodes ?? 0)}` : `stored ${number(stats?.storedNodes ?? 0)}`}
            </span>
          )}
        </div>
        {sampledWarning && (
          <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">{sampledWarning}</p>
        )}
        {parserError && (
          <p
            role="alert"
            className={`mt-1 text-[11px] ${
              parserError.fatal ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400"
            }`}
          >
            {parserError.fatal
              ? isChinese
                ? `第 ${parserError.line} 行，第 ${parserError.column} 列：${parserError.message}`
                : `Line ${parserError.line}, column ${parserError.column}: ${parserError.message}`
              : isChinese
                ? `第 ${parserError.line} 行无法解析（第 ${parserError.column} 列）：${parserError.message}`
                : `Line ${parserError.line} failed to parse (column ${parserError.column}): ${parserError.message}`}
          </p>
        )}
        {readError && (
          <p role="alert" className="mt-1 text-[11px] text-red-700 dark:text-red-400">
            {isChinese ? `读取失败：${readError}` : `Read failed: ${readError}`}
          </p>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {isJsonlView && jsonl ? (
          <div
            data-testid="streaming-jsonl-records"
            className="min-h-0 flex-1 overflow-auto"
            aria-label={isChinese ? "逐行记录" : "Line records"}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-background/95 px-3 py-1.5 text-[11px] text-muted-foreground backdrop-blur">
              <span>
                {isChinese ? "逐行解析记录（JSONL）" : "Line-by-line records (JSONL)"}
              </span>
              <span>
                {isChinese
                  ? `显示 ${number(jsonl.records.length)} / ${number(jsonl.totalRecords)} 条`
                  : `showing ${number(jsonl.records.length)} of ${number(jsonl.totalRecords)}`}
              </span>
            </div>
            {jsonl.records.length === 0 ? (
              <p className="px-3 py-3 text-xs text-muted-foreground">
                {running
                  ? isChinese
                    ? "正在等待有效记录…"
                    : "Waiting for valid records…"
                  : isChinese
                    ? "没有有效记录。"
                    : "No valid records."}
              </p>
            ) : (
              <div className="py-1">
                {jsonl.records.map((record) => {
                  const canJump = Boolean(onJumpToOffset) && record.byteOffset !== undefined;
                  return (
                    <button
                      key={`${record.line}-${record.charOffset}`}
                      type="button"
                      disabled={!canJump}
                      onClick={() => {
                        if (canJump) onJumpRef.current?.(record.byteOffset);
                      }}
                      className="flex w-full items-start gap-2 px-3 py-1 text-left text-xs hover:bg-muted/50 disabled:cursor-default disabled:opacity-100"
                      title={
                        canJump
                          ? isChinese
                            ? `跳转到字节 ${number(record.byteOffset)}`
                            : `Jump to byte ${number(record.byteOffset)}`
                          : undefined
                      }
                    >
                      <span className="w-12 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
                        {number(record.line)}
                      </span>
                      <span
                        className={`w-12 shrink-0 rounded px-1 text-center font-mono text-[10px] ${kindColorClass(record.kind)}`}
                      >
                        {record.kind}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={record.preview}>
                        {record.preview}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {isChinese
                          ? `${record.nodeCount} 节点 · ${record.keys} 键`
                          : `${record.nodeCount} nodes · ${record.keys} keys`}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {jsonl.truncated && (
              <p className="px-3 py-2 text-[11px] text-muted-foreground">
                {isChinese
                  ? `仅保留前 ${number(jsonl.records.length)} 条记录摘要。`
                  : `Only the first ${number(jsonl.records.length)} record summaries are kept.`}
              </p>
            )}
          </div>
        ) : (
          <>
            <div
              ref={viewportRef}
              data-testid="streaming-structure-graph"
              className={`relative min-h-0 flex-1 touch-none overflow-hidden bg-muted/20 ${
                dragging ? "cursor-grabbing" : "cursor-grab"
              }`}
              style={{
                backgroundImage:
                  "radial-gradient(hsl(var(--muted-foreground) / 0.22) 1px, transparent 0)",
                backgroundSize: "20px 20px",
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              onPointerLeave={handlePointerEnd}
            >
              {hasGraph ? (
                <div
                  className="absolute left-0 top-0 origin-top-left"
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    width: graph.bounds.width,
                    height: graph.bounds.height,
                  }}
                >
                  <svg
                    className="pointer-events-none absolute left-0 top-0 overflow-visible text-muted-foreground/45"
                    width={graph.bounds.width}
                    height={graph.bounds.height}
                    aria-hidden="true"
                  >
                    <g fill="none" stroke="currentColor" strokeWidth={1.25}>
                      {graph.edges.map((edge) => {
                        const source = nodeMap.get(edge.source);
                        const target = nodeMap.get(edge.target);
                        if (!source || !target) return null;
                        const sx = source.x + source.width;
                        const sy = source.y + source.height / 2;
                        const tx = target.x;
                        const ty = target.y + target.height / 2;
                        const bend = Math.max(24, (tx - sx) / 2);
                        return (
                          <path
                            key={edge.id}
                            data-edge-id={edge.id}
                            d={`M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`}
                            vectorEffect="non-scaling-stroke"
                          />
                        );
                      })}
                    </g>
                  </svg>
                  {graph.nodes.map((node) => (
                    <GraphNodeCard
                      key={node.id}
                      node={node}
                      selected={node.id === selectedNodeId}
                      onToggle={toggleNode}
                      onSelect={selectNode}
                      onJump={jumpToNode}
                    />
                  ))}
                </div>
              ) : (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center">
                  <div className="max-w-sm text-xs text-muted-foreground">
                    <Workflow className="mx-auto mb-2 h-6 w-6 opacity-50" />
                    <p>{waitingHint ?? idleHint}</p>
                  </div>
                </div>
              )}
              {hasGraph && (graph.hiddenCount > 0 || graph.nodes.some((node) => node.synthetic)) && (
                <div className="pointer-events-none absolute right-2 top-2 rounded border border-border bg-background/90 px-2 py-1 text-[11px] text-muted-foreground shadow-sm">
                  {isChinese
                    ? `隐藏 ${number(graph.hiddenCount)} 个节点（折叠或超出显示上限）`
                    : `${number(graph.hiddenCount)} nodes hidden (collapsed or over display limit)`}
                </div>
              )}
            </div>
            {selectedNode && (
              <div
                data-testid="streaming-structure-selection"
                className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t bg-background px-3 py-1.5 text-xs"
              >
                <span className="font-mono font-medium">{selectedNode.label}</span>
                <span className="text-muted-foreground">{selectedNode.subtitle}</span>
                <span className="text-muted-foreground">
                  {isChinese ? `深度 ${selectedNode.depth}` : `depth ${selectedNode.depth}`}
                </span>
                {selectedNode.byteOffset !== undefined && (
                  <span className="font-mono text-muted-foreground">
                    byte {number(selectedNode.byteOffset)}
                  </span>
                )}
                {selectedNode.charOffset !== undefined && (
                  <span className="font-mono text-muted-foreground">
                    char {number(selectedNode.charOffset)}
                  </span>
                )}
                {onJumpToOffset && selectedNode.byteOffset !== undefined && (
                  <Button
                    size="xs"
                    variant="outline"
                    className="ml-auto h-6 gap-1 px-2 text-xs"
                    onClick={() => onJumpRef.current?.(selectedNode.byteOffset as number)}
                  >
                    <Crosshair className="h-3 w-3" />
                    {isChinese ? "跳转到源码" : "Jump to source"}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
