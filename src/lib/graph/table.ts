import { join, rootMarker } from "@/lib/idgen";
import { getChildrenKeys, isIterable, type Node, type NodeType } from "@/lib/parser/node";
import { formatNodeCompact, type SubtreeTreeLike } from "./subgraph";

export type TableColumnKind = "property" | "index" | "value";
export type TableModelKind = "objects" | "arrays" | "values" | "empty";

export interface TableColumn {
  /** Stable column key (object property key, array index string, or "value"). */
  key: string;
  /** Display label. */
  label: string;
  kind: TableColumnKind;
}

export interface TableCell {
  columnKey: string;
  rowIndex: number;
  /** Tree node id of the value represented by this cell, if any. */
  treeNodeId?: string;
  /** Display text. Strings are shown without quotes; nested containers are compact JSON. */
  text: string;
  type: NodeType | "missing";
  editable: boolean;
  missing?: boolean;
}

export interface TableRow {
  /** Zero-based row index inside the source array. */
  index: number;
  /** Tree node id of the row element (array element). */
  rowTreeNodeId: string;
  cells: Record<string, TableCell>;
}

export interface TableModel {
  nodeId: string;
  kind: TableModelKind;
  columns: TableColumn[];
  rows: TableRow[];
  totalRows: number;
}

export interface TableCellEdit {
  treeNodeId: string;
  target: "value";
  value: string;
  version: number;
}

/** Builds the tree node id of an array row (`<arrayPointer>/<rowIndex>`). */
export function buildTableRowPath(parentNodeId: string, rowIndex: number): string {
  return join(parentNodeId, String(rowIndex));
}

/**
 * Builds the tree node id of a table cell. When `columnKey` is omitted (fallback "value" column),
 * the row node itself is the cell node.
 */
export function buildTableCellPath(parentNodeId: string, rowIndex: number, columnKey?: string): string {
  const rowPath = buildTableRowPath(parentNodeId, rowIndex);
  if (columnKey === undefined) return rowPath;
  return join(rowPath, columnKey);
}

function childNode(tree: SubtreeTreeLike, node: Node, key: string): Node | undefined {
  if (tree.getChild) return tree.getChild(node, key);
  const childId = node.childrenKey2Id?.[key];
  return childId ? tree.node(childId) : undefined;
}

function displayValue(tree: SubtreeTreeLike, node: Node): string {
  if (isIterable(node)) {
    return formatNodeCompact(tree, node);
  }
  if (node.type === "string") {
    if (node.value !== undefined) return String(node.value);
    const raw = node.rawValue ?? tree.getNodeToken?.(node) ?? "";
    return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  }
  if (node.value !== undefined) return String(node.value);
  const raw = node.rawValue ?? tree.getNodeToken?.(node) ?? "";
  return raw || "null";
}

function makeCell(
  tree: SubtreeTreeLike,
  node: Node | undefined,
  columnKey: string,
  rowIndex: number,
  fallbackTreeNodeId: string,
): TableCell {
  if (!node) {
    return {
      columnKey,
      rowIndex,
      treeNodeId: fallbackTreeNodeId,
      text: "",
      type: "missing",
      editable: false,
      missing: true,
    };
  }
  return {
    columnKey,
    rowIndex,
    treeNodeId: node.id,
    text: displayValue(tree, node),
    type: node.type,
    editable: !isIterable(node),
  };
}

/**
 * Converts an array tree node into a tabular model.
 *
 * - arrays of objects: union of keys across all rows (property columns)
 * - arrays of arrays: union of positional indices (index columns)
 * - arrays of primitives / mixed arrays: single "value" column
 * - empty array: `kind: "empty"` with no columns/rows
 *
 * Returns `undefined` when the node does not exist or is not an array.
 */
export function buildTableModel(tree: SubtreeTreeLike, nodeId: string): TableModel | undefined {
  const arrayNode = tree.node(nodeId);
  if (!arrayNode || arrayNode.type !== "array") return undefined;

  const keys = getChildrenKeys(arrayNode);
  const rowNodes: Node[] = [];
  for (let i = 0; i < keys.length; i++) {
    const rowNode = childNode(tree, arrayNode, keys[i]);
    if (rowNode) rowNodes.push(rowNode);
  }

  if (rowNodes.length === 0) {
    return { nodeId, kind: "empty", columns: [], rows: [], totalRows: 0 };
  }

  const allObjects = rowNodes.every((node) => node.type === "object");
  const allArrays = rowNodes.every((node) => node.type === "array");

  if (allObjects) {
    const columnKeys: string[] = [];
    const seen = new Set<string>();
    for (const rowNode of rowNodes) {
      for (const key of getChildrenKeys(rowNode)) {
        if (!seen.has(key)) {
          seen.add(key);
          columnKeys.push(key);
        }
      }
    }
    const columns: TableColumn[] = columnKeys.map((key) => ({ key, label: key, kind: "property" }));
    const rows: TableRow[] = rowNodes.map((rowNode, rowIndex) => {
      const cells: Record<string, TableCell> = {};
      for (const column of columns) {
        const cellNode = childNode(tree, rowNode, column.key);
        cells[column.key] = makeCell(
          tree,
          cellNode,
          column.key,
          rowIndex,
          buildTableCellPath(nodeId, rowIndex, column.key),
        );
      }
      return { index: rowIndex, rowTreeNodeId: rowNode.id, cells };
    });
    return { nodeId, kind: "objects", columns, rows, totalRows: rows.length };
  }

  if (allArrays) {
    let maxLength = 0;
    for (const rowNode of rowNodes) maxLength = Math.max(maxLength, getChildrenKeys(rowNode).length);
    const columns: TableColumn[] = Array.from({ length: maxLength }, (_, i) => ({
      key: String(i),
      label: String(i),
      kind: "index",
    }));
    const rows: TableRow[] = rowNodes.map((rowNode, rowIndex) => {
      const cells: Record<string, TableCell> = {};
      for (const column of columns) {
        const cellNode = childNode(tree, rowNode, column.key);
        cells[column.key] = makeCell(
          tree,
          cellNode,
          column.key,
          rowIndex,
          buildTableCellPath(nodeId, rowIndex, column.key),
        );
      }
      return { index: rowIndex, rowTreeNodeId: rowNode.id, cells };
    });
    return { nodeId, kind: "arrays", columns, rows, totalRows: rows.length };
  }

  const columns: TableColumn[] = [{ key: "value", label: "value", kind: "value" }];
  const rows: TableRow[] = rowNodes.map((rowNode, rowIndex) => {
    const cell = makeCell(tree, rowNode, "value", rowIndex, buildTableRowPath(nodeId, rowIndex));
    return {
      index: rowIndex,
      rowTreeNodeId: rowNode.id,
      cells: { value: { ...cell, treeNodeId: rowNode.id } },
    };
  });
  return { nodeId, kind: "values", columns, rows, totalRows: rows.length };
}

export interface RowWindowOptions {
  totalRows: number;
  scrollTop: number;
  rowHeight: number;
  viewportHeight: number;
  overscan?: number;
}

export interface RowWindow {
  startIndex: number;
  endIndex: number; // exclusive
  topPadding: number;
  bottomPadding: number;
  visibleCount: number;
}

/**
 * Computes a virtualized row window for large tables. Rows outside the window are represented by
 * top/bottom spacer rows of height `n * rowHeight`.
 */
export function getRowWindow(options: RowWindowOptions): RowWindow {
  const totalRows = Math.max(0, Math.floor(options.totalRows));
  const rowHeight = options.rowHeight > 0 ? options.rowHeight : 28;
  const overscan = Math.max(0, Math.floor(options.overscan ?? 5));
  if (totalRows === 0) {
    return { startIndex: 0, endIndex: 0, topPadding: 0, bottomPadding: 0, visibleCount: 0 };
  }
  const viewportHeight = Math.max(0, options.viewportHeight);
  const scrollTop = Math.max(0, Math.min(options.scrollTop, totalRows * rowHeight));
  const visibleRows = Math.max(1, Math.ceil(viewportHeight / rowHeight));
  const first = Math.floor(scrollTop / rowHeight);
  const startIndex = Math.max(0, Math.min(totalRows - 1, first - overscan));
  const endIndex = Math.max(startIndex, Math.min(totalRows, first + visibleRows + overscan));
  return {
    startIndex,
    endIndex,
    topPadding: startIndex * rowHeight,
    bottomPadding: Math.max(0, (totalRows - endIndex) * rowHeight),
    visibleCount: endIndex - startIndex,
  };
}

/** Whether a cell can be edited inline. */
export function isCellEditable(cell: TableCell | undefined): boolean {
  return !!cell && cell.editable && !!cell.treeNodeId && !cell.missing;
}

/**
 * Builds the edit-queue entry for committing a table cell draft. Returns undefined when the cell is
 * not editable or its value did not change. The draft uses the same raw edit semantics as the
 * graph/table inline editors (valid JSON is used as-is, other text is escaped as a JSON string).
 */
export function createTableCellEdit(
  cell: TableCell | undefined,
  draft: string,
  version: number | undefined,
): TableCellEdit | undefined {
  if (!isCellEditable(cell) || !cell) return undefined;
  if (version === undefined) return undefined;
  if (draft === cell.text) return undefined;
  return { treeNodeId: cell.treeNodeId!, target: "value", value: draft, version };
}

/** Returns a stable React key for a cell. */
export function getTableCellKey(rowIndex: number, columnKey: string): string {
  return `${rowIndex}:${columnKey}`;
}

/** Returns the pointer of a row for display / debugging (root marker for the array itself). */
export function getTableNodePath(nodeId: string): string {
  return nodeId === rootMarker ? rootMarker : nodeId;
}
