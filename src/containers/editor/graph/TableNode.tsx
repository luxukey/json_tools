"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { getGraphNodeLabel } from "@/lib/graph/subgraph";
import {
  buildTableModel,
  createTableCellEdit,
  getRowWindow,
  isCellEditable,
  type TableCell,
  type TableModel,
} from "@/lib/graph/table";
import { cn } from "@/lib/utils";
import { useStatusStore } from "@/stores/statusStore";
import type { NodeWithData } from "@/lib/graph/types";
import { useTree, useTreeMeta } from "@/stores/treeStore";
import { useReactFlow, type NodeProps } from "@xyflow/react";
import { Table2, X } from "lucide-react";
import { useResizeObserver } from "usehooks-ts";
import { useGraphWorkspace } from "./GraphWorkspace";
import { GRAPH_LABELS, bilingualLabel, graphLabel } from "./labels";

const ROW_HEIGHT = 28;
const MIN_COLUMN_WIDTH = 120;
const INDEX_COLUMN_WIDTH = 48;
const OVERSCAN_ROWS = 6;

interface EditingCell {
  rowIndex: number;
  columnKey: string;
  draft: string;
}

interface SelectedCell {
  rowIndex: number;
  columnKey: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  zoom: number;
}

function cellColor(type: TableCell["type"] | undefined): string | undefined {
  switch (type) {
    case "string":
      return "var(--hl-string)";
    case "number":
    case "boolean":
      return "var(--hl-number)";
    case "null":
      return "var(--hl-null)";
    case "missing":
      return "var(--hl-empty)";
    default:
      return undefined;
  }
}

function columnTitle(column: TableModel["columns"][number]): string {
  if (column.kind === "property" && column.label === "") return '""';
  return column.label;
}

/**
 * In-canvas table node. Mounted inside ReactFlow via the synthetic `table` node type; edits are
 * committed through the same edit queue used by graph/table inline editors (undo/dirty preserved).
 */
export const TableNode = memo((_props: NodeProps<NodeWithData>) => {
  const { tableNodeId, tableNodePosition, moveTable, closeTable } = useGraphWorkspace();
  const tree = useTree();
  const { version: treeVersion } = useTreeMeta();
  const addToEditQueue = useStatusStore((state) => state.addToEditQueue);
  const { getZoom } = useReactFlow();

  const model = useMemo(() => {
    if (!tableNodeId) return undefined;
    return buildTableModel(tree, tableNodeId);
  }, [tree, tableNodeId, treeVersion]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(240);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [selectedCell, setSelectedCell] = useState<SelectedCell | null>(null);
  const cancelBlurRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);

  useResizeObserver({
    ref: scrollRef,
    onResize: ({ height }) => {
      if (height) setViewportHeight(height);
    },
  });

  // Reset transient UI state when the table target or the underlying tree changes.
  useEffect(() => {
    setEditing(null);
    setSelectedCell(null);
    cancelBlurRef.current = false;
  }, [tableNodeId, treeVersion]);

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tableNodeId]);

  const totalRows = model?.totalRows ?? 0;
  const rowWindow = useMemo(
    () =>
      getRowWindow({
        totalRows,
        scrollTop,
        rowHeight: ROW_HEIGHT,
        viewportHeight,
        overscan: OVERSCAN_ROWS,
      }),
    [totalRows, scrollTop, viewportHeight],
  );

  const commitEdit = useCallback(() => {
    if (!editing) return;
    const cell = model?.rows[editing.rowIndex]?.cells[editing.columnKey];
    const edit = createTableCellEdit(cell, editing.draft, treeVersion);
    if (edit) {
      addToEditQueue({
        treeNodeId: edit.treeNodeId,
        target: edit.target,
        value: edit.value,
        version: edit.version,
      });
    }
    setEditing(null);
  }, [editing, model, treeVersion, addToEditQueue]);

  const startEdit = useCallback(
    (rowIndex: number, columnKey: string) => {
      const cell = model?.rows[rowIndex]?.cells[columnKey];
      if (!isCellEditable(cell) || !cell) return;
      cancelBlurRef.current = false;
      setSelectedCell({ rowIndex, columnKey });
      setEditing({ rowIndex, columnKey, draft: cell.text });
    },
    [model],
  );

  const onHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("button,input")) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = tableNodePosition ?? { x: 0, y: 0 };
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: origin.x,
        originY: origin.y,
        zoom: getZoom() || 1,
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can fail in synthetic environments; ignore.
      }
    },
    [tableNodePosition, getZoom],
  );

  const onHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const zoom = drag.zoom > 0 ? drag.zoom : 1;
      moveTable({
        x: drag.originX + (event.clientX - drag.startX) / zoom,
        y: drag.originY + (event.clientY - drag.startY) / zoom,
      });
    },
    [moveTable],
  );

  const endHeaderDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  }, []);

  if (!tableNodeId) return null;

  const label = getGraphNodeLabel(tableNodeId);
  const readOnlyLabel = bilingualLabel(GRAPH_LABELS.tableReadOnly.zh, GRAPH_LABELS.tableReadOnly.en);
  const closeLabel = bilingualLabel(GRAPH_LABELS.tableClose.zh, GRAPH_LABELS.tableClose.en);
  const tableTypeLabel = graphLabel(GRAPH_LABELS.tableNode.zh, GRAPH_LABELS.tableNode.en);
  const rowsLabel = graphLabel(GRAPH_LABELS.tableRows.zh, GRAPH_LABELS.tableRows.en);
  const emptyLabel = graphLabel(GRAPH_LABELS.tableEmpty.zh, GRAPH_LABELS.tableEmpty.en);
  const columns = model?.columns ?? [];
  const tableMinWidth = INDEX_COLUMN_WIDTH + Math.max(1, columns.length) * MIN_COLUMN_WIDTH;
  const visibleRows = model ? model.rows.slice(rowWindow.startIndex, rowWindow.endIndex) : [];
  const columnCount = columns.length + 1;

  return (
    <div
      className="graph-table-node nodrag nopan flex h-full w-full flex-col overflow-hidden rounded-md border border-border bg-background text-xs text-foreground shadow-lg"
      role="region"
      aria-label={bilingualLabel(GRAPH_LABELS.tableNode.zh, GRAPH_LABELS.tableNode.en)}
      data-testid="graph-table-node"
      data-table-node-id={tableNodeId}
    >
      <div
        className="graph-table-header flex cursor-grab select-none items-center justify-between gap-2 border-b border-border bg-muted/70 px-2 py-1.5 active:cursor-grabbing"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={endHeaderDrag}
        onPointerCancel={endHeaderDrag}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Table2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-medium" title={label}>
            {label}
          </span>
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
            {tableTypeLabel}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {totalRows} {rowsLabel}
          </span>
        </div>
        <button
          type="button"
          className="nodrag nopan flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          title={closeLabel}
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation();
            closeTable();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {!model ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-xs text-muted-foreground">
          <span>{readOnlyLabel}</span>
        </div>
      ) : model.totalRows === 0 || columns.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
          {emptyLabel}
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="graph-table-scroll nowheel relative min-h-0 flex-1 overflow-auto"
          data-testid="graph-table-scroll"
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        >
          <table
            className="w-full border-separate border-spacing-0 text-xs"
            style={{ minWidth: tableMinWidth, tableLayout: "fixed" }}
          >
            <colgroup>
              <col style={{ width: INDEX_COLUMN_WIDTH }} />
              {columns.map((column) => (
                <col key={column.key} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr style={{ height: ROW_HEIGHT }}>
                <th className="sticky left-0 z-20 border-b border-r border-border bg-muted px-2 text-right text-[10px] font-medium">
                  #
                </th>
                {columns.map((column) => (
                  <th
                    key={column.key}
                    className="border-b border-r border-border bg-muted px-2 text-left font-medium last:border-r-0"
                    title={columnTitle(column)}
                  >
                    <div className="truncate">{columnTitle(column)}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowWindow.topPadding > 0 && (
                <tr aria-hidden="true" style={{ height: rowWindow.topPadding }}>
                  <td colSpan={columnCount} className="p-0" />
                </tr>
              )}
              {visibleRows.map((row) => (
                <tr key={row.index} style={{ height: ROW_HEIGHT }} className="hover:bg-muted/40">
                  <td
                    className="sticky left-0 z-[1] border-b border-r border-border bg-background px-2 text-right text-[10px] text-muted-foreground"
                    style={{ height: ROW_HEIGHT }}
                  >
                    {row.index}
                  </td>
                  {columns.map((column) => {
                    const cell = row.cells[column.key];
                    const editable = isCellEditable(cell);
                    const isEditing =
                      editing?.rowIndex === row.index && editing.columnKey === column.key;
                    const isSelected =
                      selectedCell?.rowIndex === row.index && selectedCell.columnKey === column.key;
                    const cellText = cell?.text ?? "";
                    return (
                      <td
                        key={column.key}
                        tabIndex={editable && !isEditing ? 0 : undefined}
                        data-row={row.index}
                        data-column={column.key}
                        style={{ height: ROW_HEIGHT, padding: 0 }}
                        className={cn(
                          "relative border-b border-r border-border align-middle last:border-r-0 focus:outline-none",
                          editable && "cursor-text hover:bg-primary/5 focus:bg-primary/10",
                          isSelected && "ring-1 ring-inset ring-primary/60",
                          isEditing && "bg-background",
                        )}
                        title={editable ? cellText : undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedCell({ rowIndex: row.index, columnKey: column.key });
                        }}
                        onDoubleClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          startEdit(row.index, column.key);
                        }}
                        onKeyDown={(event: ReactKeyboardEvent<HTMLTableCellElement>) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === "Enter" || event.key === "F2") {
                            if (!editable) return;
                            event.preventDefault();
                            event.stopPropagation();
                            startEdit(row.index, column.key);
                          }
                        }}
                      >
                        {isEditing && editing ? (
                          <input
                            className="nodrag nopan h-full w-full min-w-0 border-0 bg-background px-2 text-xs text-foreground outline-none ring-1 ring-inset ring-primary"
                            style={{ height: ROW_HEIGHT }}
                            value={editing.draft}
                            autoFocus
                            aria-label={columnTitle(column)}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => {
                              const value = event.target.value;
                              setEditing((current) =>
                                current && current.rowIndex === row.index && current.columnKey === column.key
                                  ? { ...current, draft: value }
                                  : current,
                              );
                            }}
                            onClick={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => event.stopPropagation()}
                            onBlur={() => {
                              if (cancelBlurRef.current) {
                                cancelBlurRef.current = false;
                                setEditing(null);
                                return;
                              }
                              commitEdit();
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                event.stopPropagation();
                                event.currentTarget.blur();
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                cancelBlurRef.current = true;
                                event.currentTarget.blur();
                              }
                            }}
                          />
                        ) : (
                          <div
                            className="truncate px-2"
                            style={{
                              height: ROW_HEIGHT,
                              lineHeight: `${ROW_HEIGHT}px`,
                              color: cellColor(cell?.type),
                              opacity: cell?.missing ? 0.6 : undefined,
                            }}
                          >
                            {cellText}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {rowWindow.bottomPadding > 0 && (
                <tr aria-hidden="true" style={{ height: rowWindow.bottomPadding }}>
                  <td colSpan={columnCount} className="p-0" />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});
TableNode.displayName = "TableNode";

export default TableNode;
