"use client";

import { Button } from "@/components/ui/button";
import { rootMarker } from "@/lib/idgen";
import { cn } from "@/lib/utils";
import { getStatusState, useStatusStore } from "@/stores/statusStore";
import { useTree } from "@/stores/treeStore";
import {
  DEFAULT_COLUMN_WINDOW_SIZE,
  columnBreadcrumb,
  columnItemValueText,
  columnStatePath,
  createColumnState,
  loadColumnWindow,
  restoreColumnState,
  selectColumnItem,
  type ColumnItem,
  type ColumnState,
  type ColumnViewSnapshot,
} from "../../../../desktop/lib/columns";
import ValuePreviews from "@/components/ValuePreviews";
import { ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const valueTone: Record<string, string> = {
  string: "text-emerald-700 dark:text-emerald-300",
  number: "text-blue-700 dark:text-blue-300",
  boolean: "text-purple-700 dark:text-purple-300",
  null: "text-zinc-500",
  object: "text-amber-700 dark:text-amber-300",
  array: "text-amber-700 dark:text-amber-300",
};

function revealPathFor(tree: ReturnType<typeof useTree>, id: string): string[] {
  const path: string[] = [];
  let current = tree.node(id);
  if (!current) return [];
  path.unshift(current.id);
  if (current.id === rootMarker) return path;
  while (current && current.id !== rootMarker) {
    const parent = tree.getParent(current.id);
    if (!parent) break;
    path.unshift(parent.id);
    current = parent;
  }
  return path;
}

function stateFromSnapshot(tree: ReturnType<typeof useTree>, snapshot: ColumnViewSnapshot): ColumnState {
  const path = Array.isArray(snapshot.path) ? snapshot.path : [];
  const offsets = Array.isArray(snapshot.offsets) ? snapshot.offsets : [];
  let next =
    path.length > 0
      ? restoreColumnState(tree, path, undefined, offsets)
      : createColumnState(tree);
  if (snapshot.selectedId && tree.node(snapshot.selectedId)) {
    next = selectColumnItem(tree, next, snapshot.selectedId);
  }
  return next;
}

function stateKey(state: ColumnState): string {
  return JSON.stringify({
    path: state.path,
    selectedId: state.selectedId,
    offsets: state.entries.map((entry) => entry.offset),
  });
}

function snapshotFromState(
  state: ColumnState,
  scroll: number[],
  scrollLeft: number,
): ColumnViewSnapshot {
  const snapshot: ColumnViewSnapshot = {
    path: [...state.path],
    offsets: state.entries.map((entry) => entry.offset),
    scroll: state.entries.map((_, index) => scroll[index] ?? 0),
    scrollLeft: Math.max(0, scrollLeft),
  };
  if (state.selectedId !== undefined) snapshot.selectedId = state.selectedId;
  return snapshot;
}

interface HistoryEntry {
  state: ColumnState;
  scroll: number[];
  scrollLeft: number;
}

interface HistoryStack {
  entries: HistoryEntry[];
  index: number;
}

/** Column-based drill-down navigator, including windowed rendering for huge collections. */
export default function Columns() {
  const tree = useTree();
  const reveal = useStatusStore((state) => state.revealPosition);
  const initialRef = useRef<{ state: ColumnState; snapshot: ColumnViewSnapshot } | null>(null);
  if (!initialRef.current) {
    const snapshot = getStatusState().columnView;
    initialRef.current = { state: stateFromSnapshot(tree, snapshot), snapshot };
  }
  const [state, setState] = useState<ColumnState>(initialRef.current.state);
  const stateRef = useRef(state);
  stateRef.current = state;
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const lastTree = useRef(tree);
  const lastRevealVersion = useRef(reveal.version);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollTops = useRef<number[]>([...(initialRef.current.snapshot.scroll ?? [])]);
  const pendingRestore = useRef<{ scroll: number[]; scrollLeft: number } | null>({
    scroll: [...(initialRef.current.snapshot.scroll ?? [])],
    scrollLeft: initialRef.current.snapshot.scrollLeft ?? 0,
  });
  const autoScrollRef = useRef(false);
  const lastEmitted = useRef("");
  const historyRef = useRef<HistoryStack | null>(null);
  if (!historyRef.current) {
    const initialSnapshot = initialRef.current.snapshot;
    historyRef.current = {
      entries: [
        {
          state: initialRef.current.state,
          scroll: [...(initialSnapshot.scroll ?? [])],
          scrollLeft: initialSnapshot.scrollLeft ?? 0,
        },
      ],
      index: 0,
    };
  }
  const [historyInfo, setHistoryInfo] = useState({ index: 0, length: 1 });

  const syncHistoryInfo = () => {
    const history = historyRef.current!;
    setHistoryInfo({ index: history.index, length: history.entries.length });
  };

  const setColumnState = (next: ColumnState) => {
    stateRef.current = next;
    setState(next);
  };

  const persist = (nextState = stateRef.current, scrollLeft?: number) => {
    const left = scrollLeft ?? scrollRef.current?.scrollLeft ?? 0;
    const snapshot = snapshotFromState(nextState, scrollTops.current, left);
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastEmitted.current) return;
    lastEmitted.current = serialized;
    getStatusState().setColumnView(snapshot);
  };

  const rememberCurrentHistoryEntry = () => {
    const history = historyRef.current!;
    history.entries[history.index] = {
      state: stateRef.current,
      scroll: [...scrollTops.current],
      scrollLeft: scrollRef.current?.scrollLeft ?? 0,
    };
  };

  const navigate = (
    nextState: ColumnState,
    options?: { preserveScroll?: boolean; resetScroll?: boolean },
  ) => {
    const current = stateRef.current;
    if (stateKey(nextState) === stateKey(current)) return;
    const history = historyRef.current!;
    rememberCurrentHistoryEntry();
    const reset = options?.resetScroll === true;
    const preserve = !reset && options?.preserveScroll !== false;
    const nextScroll = nextState.entries.map((_, index) =>
      preserve ? (scrollTops.current[index] ?? 0) : 0,
    );
    scrollTops.current = nextScroll;
    pendingRestore.current = { scroll: [...nextScroll], scrollLeft: 0 };
    autoScrollRef.current = true;
    const entries = history.entries.slice(0, history.index + 1);
    entries.push({ state: nextState, scroll: [...nextScroll], scrollLeft: 0 });
    history.entries = entries;
    history.index = entries.length - 1;
    syncHistoryInfo();
    setColumnState(nextState);
  };

  const goBack = () => {
    const history = historyRef.current!;
    if (history.index <= 0) return;
    rememberCurrentHistoryEntry();
    history.index -= 1;
    const target = history.entries[history.index];
    scrollTops.current = [...target.scroll];
    pendingRestore.current = { scroll: [...target.scroll], scrollLeft: target.scrollLeft };
    autoScrollRef.current = false;
    syncHistoryInfo();
    setColumnState(target.state);
  };

  const goForward = () => {
    const history = historyRef.current!;
    if (history.index >= history.entries.length - 1) return;
    rememberCurrentHistoryEntry();
    history.index += 1;
    const target = history.entries[history.index];
    scrollTops.current = [...target.scroll];
    pendingRestore.current = { scroll: [...target.scroll], scrollLeft: target.scrollLeft };
    autoScrollRef.current = false;
    syncHistoryInfo();
    setColumnState(target.state);
  };

  const resetHistory = (nextState: ColumnState, scroll: number[], scrollLeft: number) => {
    historyRef.current = {
      entries: [{ state: nextState, scroll: [...scroll], scrollLeft }],
      index: 0,
    };
    syncHistoryInfo();
  };

  // Rebuild state when the document tree changes; best-effort restore by path and offsets.
  useEffect(() => {
    if (lastTree.current === tree) return;
    lastTree.current = tree;
    treeRef.current = tree;
    const previous = stateRef.current;
    const restored = restoreColumnState(
      tree,
      columnStatePath(previous),
      undefined,
      previous.entries.map((entry) => entry.offset),
    );
    const scroll = restored.entries.map((_, index) => scrollTops.current[index] ?? 0);
    scrollTops.current = scroll;
    const left = scrollRef.current?.scrollLeft ?? 0;
    pendingRestore.current = { scroll: [...scroll], scrollLeft: left };
    autoScrollRef.current = false;
    lastEmitted.current = "";
    resetHistory(restored, scroll, left);
    setColumnState(restored);
  }, [tree]);

  // Follow external tab/draft restores pushed into the status store.
  useEffect(() => {
    return useStatusStore.subscribe((next, previous) => {
      if (next.columnView === previous.columnView) return;
      const incoming = next.columnView;
      const serialized = JSON.stringify(incoming);
      if (serialized === lastEmitted.current) return;
      const currentTree = treeRef.current;
      const restored = stateFromSnapshot(currentTree, incoming);
      const scroll = restored.entries.map((_, index) => incoming.scroll?.[index] ?? 0);
      scrollTops.current = scroll;
      const left = incoming.scrollLeft ?? 0;
      pendingRestore.current = { scroll: [...scroll], scrollLeft: left };
      autoScrollRef.current = false;
      lastEmitted.current = serialized;
      resetHistory(restored, scroll, left);
      stateRef.current = restored;
      setState(restored);
    });
  }, []);

  // Follow search / editor / status-bar selections.
  useEffect(() => {
    if (reveal.version === lastRevealVersion.current) return;
    lastRevealVersion.current = reveal.version;
    if (!tree.node(reveal.treeNodeId)) return;
    const path = revealPathFor(tree, reveal.treeNodeId);
    if (path.length === 0) return;
    let next = restoreColumnState(tree, path);
    next = selectColumnItem(tree, next, reveal.treeNodeId);
    navigate(next, { resetScroll: true });
  }, [reveal.version, reveal.treeNodeId, tree]);

  // Apply pending scroll positions after the columns for the new state are rendered.
  useEffect(() => {
    const pending = pendingRestore.current;
    const pendingLeft = pending?.scrollLeft;
    if (pending) {
      for (let index = 0; index < state.entries.length; index++) {
        const element = columnRefs.current[index];
        if (element) element.scrollTop = pending.scroll[index] ?? 0;
      }
    }
    const scrollElement = scrollRef.current;
    if (scrollElement) {
      if (autoScrollRef.current) {
        scrollElement.scrollLeft = scrollElement.scrollWidth;
      } else if (pending) {
        scrollElement.scrollLeft = pendingLeft ?? 0;
      }
    }
    pendingRestore.current = null;
    autoScrollRef.current = false;
    rememberCurrentHistoryEntry();
    persist(stateRef.current, scrollElement?.scrollLeft ?? 0);
  }, [state]);

  const breadcrumb = useMemo(() => columnBreadcrumb(tree, state), [tree, state]);
  const selectedId = state.selectedId;
  const selectedNode = selectedId ? tree.node(selectedId) : undefined;

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch (error) {
      toast.error(String(error));
    }
  };

  if (!tree.root() || tree.hasError()) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
        Column navigation is available for valid JSON only.
      </div>
    );
  }

  const rootScalar = tree.isRoot(tree.root());
  const canBack = historyInfo.index > 0;
  const canForward = historyInfo.index < historyInfo.length - 1;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="xs"
            variant="ghost"
            className="h-6 w-6 px-0"
            disabled={!canBack}
            onClick={goBack}
            title="Back"
            aria-label="Back"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="h-6 w-6 px-0"
            disabled={!canForward}
            onClick={goForward}
            title="Forward"
            aria-label="Forward"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {breadcrumb.slice(-8).map((crumb, index, list) => {
            const targetPath = revealPathFor(tree, crumb.id);
            return (
              <span key={crumb.id} className="flex min-w-0 items-center gap-1">
                {index > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
                <button
                  type="button"
                  className="truncate rounded px-1.5 py-0.5 font-mono hover:bg-muted"
                  title={crumb.label}
                  onClick={() => {
                    let next = restoreColumnState(tree, targetPath);
                    next = selectColumnItem(tree, next, crumb.id);
                    navigate(next);
                  }}
                >
                  {crumb.label}
                </button>
                {index === list.length - 1 && list.length > 0 ? null : null}
              </span>
            );
          })}
        </div>
        {selectedNode && (
          <Button size="xs" variant="outline" onClick={() => void copy(columnItemValueText(tree, selectedNode.id), "Value")}>
            <Copy className="mr-1 h-3 w-3" />
            Value
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="flex min-w-0 flex-1 overflow-auto"
          onScroll={(event) => persist(stateRef.current, event.currentTarget.scrollLeft)}
        >
          {rootScalar && (
            <div className="p-4 text-sm">
              <div className="mb-2 text-xs text-muted-foreground">Root value</div>
              <pre className="whitespace-pre-wrap break-all rounded bg-muted/50 p-2 font-mono text-xs">
                {columnItemValueText(tree, rootMarker)}
              </pre>
            </div>
          )}
          {state.entries.map((entry, columnIndex) => {
            const node = tree.node(entry.nodeId);
            const hasPrev = entry.offset > 0;
            const hasNext = entry.offset + entry.items.length < entry.total;
            return (
              <div key={entry.nodeId} className="flex h-full w-64 shrink-0 flex-col border-r">
                <div className="flex h-8 shrink-0 items-center justify-between border-b bg-muted/60 px-3 text-xs text-muted-foreground">
                  <span className="truncate font-mono" title={entry.label}>{entry.label}</span>
                  <span>{entry.total}</span>
                </div>
                <div
                  ref={(element) => {
                    columnRefs.current[columnIndex] = element;
                  }}
                  className="min-h-0 flex-1 overflow-y-auto py-1"
                  onScroll={(event) => {
                    scrollTops.current[columnIndex] = event.currentTarget.scrollTop;
                    persist();
                  }}
                >
                  {entry.total === 0 && (
                    <div className="px-3 py-2 text-xs text-muted-foreground">
                      {node?.type === "array" ? "[]" : "{}"} empty
                    </div>
                  )}
                  {entry.items.map((item: ColumnItem) => {
                    const active = item.id === selectedId;
                    const iterable = item.kind === "object" || item.kind === "array";
                    return (
                      <button
                        key={item.id}
                        type="button"
                        title={item.path}
                        onClick={() => navigate(selectColumnItem(tree, stateRef.current, item.id))}
                        className={cn(
                          "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted",
                          active && "bg-primary/10",
                        )}
                      >
                        <span className="w-24 shrink-0 truncate font-mono text-hl-key">{item.key}</span>
                        <span className={cn("min-w-0 flex-1 truncate font-mono", valueTone[item.kind])}>
                          {item.summary}
                        </span>
                        {iterable && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                      </button>
                    );
                  })}
                </div>
                {(hasPrev || hasNext) && (
                  <div className="flex shrink-0 items-center justify-between border-t px-2 py-1 text-xs">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!hasPrev}
                      onClick={() =>
                        navigate(
                          loadColumnWindow(
                            tree,
                            stateRef.current,
                            columnIndex,
                            stateRef.current.entries[columnIndex].offset - DEFAULT_COLUMN_WINDOW_SIZE,
                          ),
                        )
                      }
                    >
                      <ChevronLeft className="h-3 w-3" />
                      Prev
                    </Button>
                    <span className="text-muted-foreground">
                      {entry.offset + 1}–{entry.offset + entry.items.length} / {entry.total}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!hasNext}
                      onClick={() =>
                        navigate(
                          loadColumnWindow(
                            tree,
                            stateRef.current,
                            columnIndex,
                            stateRef.current.entries[columnIndex].offset + DEFAULT_COLUMN_WINDOW_SIZE,
                          ),
                        )
                      }
                    >
                      Next
                      <ChevronRight className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <aside className="hidden w-72 shrink-0 flex-col border-l p-3 xl:flex">
          <div className="mb-2 text-xs font-medium text-muted-foreground">Selected value</div>
          {selectedNode ? (
            <ValueDetails nodeId={selectedNode.id} />
          ) : (
            <div className="text-xs text-muted-foreground">Select a value to preview it.</div>
          )}
        </aside>
      </div>
    </div>
  );
}

function ValueDetails({ nodeId }: { nodeId: string }) {
  const tree = useTree();
  const text = columnItemValueText(tree, nodeId);
  const node = tree.node(nodeId);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
      <div>
        <div className="font-mono text-xs break-all">{nodeId === rootMarker ? "/" : nodeId.slice(1)}</div>
        <div className="mt-1 text-xs text-muted-foreground">{node?.type}</div>
      </div>
      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/50 p-2 font-mono text-xs">
        {text}
      </pre>
      {node?.type === "string" && <ValuePreviews value={text} />}
    </div>
  );
}
