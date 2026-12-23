import { lastKey, toJsonPointer } from "@/lib/idgen";
import type { Node, Tree } from "@/lib/parser";
import { getChildrenKeys, getRawValue } from "@/lib/parser";

export interface ColumnItem {
  id: string;
  key: string;
  path: string;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  valueText: string;
  rawValue?: string;
  summary: string;
  childCount: number;
  searchText: string;
}

/**
 * A column shows the accessible children of one container node.
 * `items` is a window starting at `offset`; `total` is always the full child count.
 */
export interface ColumnEntry {
  nodeId: string;
  label: string;
  items: ColumnItem[];
  total: number;
  offset: number;
}

export interface ColumnState {
  /** Container node ids from the root down to the deepest open column. */
  path: string[];
  entries: ColumnEntry[];
  /** Id of the currently selected node (container or leaf). */
  selectedId?: string;
}

/** Serializable column navigation state used for history, drafts and tab switching. */
export interface ColumnViewSnapshot {
  path: string[];
  selectedId?: string;
  offsets: number[];
  scroll: number[];
  scrollLeft: number;
}

export function emptyColumnView(): ColumnViewSnapshot {
  return { path: [], offsets: [], scroll: [], scrollLeft: 0 };
}

/** Path including the selected leaf so `restoreColumnState` can rebuild the selection. */
export function columnStatePath(state: ColumnState): string[] {
  const path = [...state.path];
  if (
    state.selectedId !== undefined &&
    state.selectedId !== path[path.length - 1] &&
    !path.includes(state.selectedId)
  ) {
    path.push(state.selectedId);
  }
  return path;
}

export const DEFAULT_COLUMN_WINDOW_SIZE = 100;
export const LARGE_COLLECTION_THRESHOLD = 500;

/**
 * Window size is kept out of the serializable state shape so states stay plain data.
 * It is remembered per state object and propagated to states derived from it.
 */
const windowSizeByState = new WeakMap<ColumnState, number>();

function tagWindowSize(state: ColumnState, windowSize: number | undefined): ColumnState {
  if (windowSize !== undefined) {
    windowSizeByState.set(state, windowSize);
  }
  return state;
}

function normalizeWindowSize(windowSize: number | undefined): number | undefined {
  if (windowSize === undefined) return undefined;
  if (!Number.isFinite(windowSize)) return undefined;
  const size = Math.floor(windowSize);
  return size > 0 ? size : undefined;
}

export function columnItemPath(id: string): string {
  const pointer = toJsonPointer(id);
  return pointer === "" ? "/" : pointer;
}

function isContainerNode(node: Node | undefined): boolean {
  return !!node && (node.type === "object" || node.type === "array");
}

function leafValueText(node: Node): string {
  if (node.type === "string") {
    if (typeof node.value === "string") return node.value;
    const raw = node.rawValue ?? getRawValue(node);
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "string") return parsed;
      } catch {
        // Fall through to the stripped token below.
      }
      return raw.replace(/^"|"$/g, "");
    }
    return "";
  }
  const raw = node.rawValue ?? getRawValue(node);
  if (raw !== undefined) return String(raw);
  if (node.type === "null") return "null";
  return node.value !== undefined ? String(node.value) : "";
}

function containerSummary(node: Node, childCount: number): string {
  return node.type === "object" ? `{${childCount} keys}` : `[${childCount} items]`;
}

function makeItem(tree: Tree, parent: Node, key: string): ColumnItem | undefined {
  const node = tree.getChild(parent, key);
  if (!node) return undefined;

  const container = isContainerNode(node);
  const childCount = container ? getChildrenKeys(node).length : 0;
  const valueText = container ? containerSummary(node, childCount) : leafValueText(node);
  const summary = container ? valueText : node.type;
  const pointer = columnItemPath(node.id);
  const rawValue = container ? undefined : (node.rawValue ?? getRawValue(node));

  const item: ColumnItem = {
    id: node.id,
    key,
    path: pointer,
    kind: node.type,
    valueText,
    summary,
    childCount,
    searchText: `${key} ${valueText} ${pointer}`.toLowerCase(),
  };
  if (rawValue !== undefined) {
    item.rawValue = String(rawValue);
  }
  return item;
}

function sliceItems(tree: Tree, parent: Node, keys: string[], start: number, end: number): ColumnItem[] {
  const items: ColumnItem[] = [];
  for (let i = start; i < end; i++) {
    const item = makeItem(tree, parent, keys[i]);
    if (item) items.push(item);
  }
  return items;
}

function clampOffset(offset: number, total: number, windowSize: number): number {
  const maxOffset = Math.max(0, total - windowSize);
  const safeOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  return Math.max(0, Math.min(safeOffset, maxOffset));
}

function labelForChild(parent: Node, childId: string): string {
  const key = lastKey(childId);
  return parent.type === "array" ? `[${key}]` : key;
}

function buildEntry(tree: Tree, node: Node, label: string, offset = 0, windowSize?: number): ColumnEntry {
  const keys = getChildrenKeys(node);
  const total = keys.length;
  const explicit = normalizeWindowSize(windowSize);

  if (explicit === undefined && total <= LARGE_COLLECTION_THRESHOLD) {
    return {
      nodeId: node.id,
      label,
      items: sliceItems(tree, node, keys, 0, total),
      total,
      offset: 0,
    };
  }

  const size = explicit ?? DEFAULT_COLUMN_WINDOW_SIZE;
  const clamped = clampOffset(offset, total, size);
  const end = Math.min(total, clamped + size);
  return {
    nodeId: node.id,
    label,
    items: sliceItems(tree, node, keys, clamped, end),
    total,
    offset: clamped,
  };
}

/**
 * Build the initial column state for a tree.
 * - Root object/array: one column for the root (`path: [rootId]`, `selectedId: undefined`).
 * - Root scalar: no columns (`path: []`, `entries: []`, `selectedId: rootId`).
 */
export function createColumnState(tree: Tree, options?: { windowSize?: number }): ColumnState {
  const windowSize = normalizeWindowSize(options?.windowSize);
  const root = tree?.root();
  if (!root) {
    return tagWindowSize({ path: [], entries: [] }, windowSize);
  }
  if (!isContainerNode(root)) {
    return tagWindowSize({ path: [], entries: [], selectedId: root.id }, windowSize);
  }
  const entry = buildEntry(tree, root, "$", 0, windowSize);
  return tagWindowSize({ path: [root.id], entries: [entry] }, windowSize);
}

/**
 * Build column items for a node's children. `range` is `[start, end)` over the
 * full ordered child list and is clamped; only the requested slice is built.
 */
export function itemsForNode(
  tree: Tree,
  nodeId: string,
  range?: { start: number; end: number },
): ColumnItem[] {
  const node = tree.node(nodeId);
  if (!node) return [];
  const keys = getChildrenKeys(node);
  if (keys.length === 0) return [];

  let start = 0;
  let end = keys.length;
  if (range) {
    const rawStart = Number.isFinite(range.start) ? Math.trunc(range.start) : 0;
    const rawEnd = Number.isFinite(range.end) ? Math.trunc(range.end) : keys.length;
    start = Math.max(0, Math.min(keys.length, rawStart));
    end = Math.max(start, Math.min(keys.length, rawEnd));
  }
  return sliceItems(tree, node, keys, start, end);
}

/**
 * Select an item in a column.
 * - Container: opens/reuses its column, truncating any deeper columns.
 * - Leaf: marks it selected and keeps columns up to its parent column.
 */
export function selectColumnItem(tree: Tree, state: ColumnState, itemId: string): ColumnState {
  const node = tree.node(itemId);
  if (!node) return state;

  const windowSize = windowSizeByState.get(state);
  const container = isContainerNode(node);
  const parent = tree.getParent(itemId);
  const parentIndex = parent ? state.path.indexOf(parent.id) : -1;

  if (container) {
    const existingIndex = state.path.indexOf(itemId);
    if (existingIndex >= 0) {
      const path = state.path.slice(0, existingIndex + 1);
      const entries = state.entries.slice(0, existingIndex + 1);
      if (entries.length === path.length) {
        return tagWindowSize({ path, entries, selectedId: itemId }, windowSize);
      }
    }

    if (parentIndex >= 0 && parent) {
      const path = [...state.path.slice(0, parentIndex + 1), itemId];
      const entries = [
        ...state.entries.slice(0, parentIndex + 1),
        buildEntry(tree, node, labelForChild(parent, itemId), 0, windowSize),
      ];
      return tagWindowSize({ path, entries, selectedId: itemId }, windowSize);
    }

    if (tree.isRoot(node)) {
      return tagWindowSize(
        {
          path: [node.id],
          entries: [buildEntry(tree, node, "$", 0, windowSize)],
          selectedId: itemId,
        },
        windowSize,
      );
    }

    // Fallback for an inconsistent state: reconstruct the ancestor chain from the node.
    const chain: Node[] = [];
    let current: Node | undefined = node;
    while (current) {
      chain.unshift(current);
      const parentId = tree.getParent(current.id);
      current = parentId;
    }
    if (chain.length > 0 && tree.isRoot(chain[0]) && chain.every(isContainerNode)) {
      const path = chain.map((entry) => entry.id);
      const entries = chain.map((entry, index) =>
        buildEntry(
          tree,
          entry,
          index === 0 ? "$" : labelForChild(chain[index - 1], entry.id),
          0,
          windowSize,
        ),
      );
      return tagWindowSize({ path, entries, selectedId: itemId }, windowSize);
    }
    return state;
  }

  if (tree.isRoot(node)) {
    return tagWindowSize({ path: [], entries: [], selectedId: itemId }, windowSize);
  }

  if (parentIndex >= 0) {
    return tagWindowSize(
      {
        path: state.path.slice(0, parentIndex + 1),
        entries: state.entries.slice(0, parentIndex + 1),
        selectedId: itemId,
      },
      windowSize,
    );
  }

  return tagWindowSize(
    {
      path: [...state.path],
      entries: [...state.entries],
      selectedId: itemId,
    },
    windowSize,
  );
}

/**
 * Replace one column's visible window with `[offset, offset + windowSize)`,
 * clamped to the full child list. `total` always reflects all children.
 */
export function loadColumnWindow(
  tree: Tree,
  state: ColumnState,
  columnIndex: number,
  offset: number,
  windowSize?: number,
): ColumnState {
  if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= state.entries.length) {
    return state;
  }
  const entry = state.entries[columnIndex];
  const node = tree.node(entry.nodeId);
  if (!node) return state;

  const keys = getChildrenKeys(node);
  const total = keys.length;
  const explicit = normalizeWindowSize(windowSize);
  const stored = windowSizeByState.get(state);
  const size = explicit ?? stored ?? DEFAULT_COLUMN_WINDOW_SIZE;
  const clamped = clampOffset(offset, total, size);
  const end = Math.min(total, clamped + size);
  const nextEntry: ColumnEntry = {
    nodeId: entry.nodeId,
    label: entry.label,
    items: sliceItems(tree, node, keys, clamped, end),
    total,
    offset: clamped,
  };
  const entries = state.entries.slice();
  entries[columnIndex] = nextEntry;

  return tagWindowSize(
    {
      path: [...state.path],
      entries,
      ...(state.selectedId !== undefined ? { selectedId: state.selectedId } : {}),
    },
    explicit ?? stored,
  );
}

/**
 * Breadcrumb from root to the current selection (or deepest open container).
 */
export function columnBreadcrumb(
  tree: Tree,
  state: ColumnState,
): { id: string; label: string; key: string }[] {
  let currentId: string | undefined;
  if (state.selectedId !== undefined && tree.node(state.selectedId)) {
    currentId = state.selectedId;
  } else {
    for (let i = state.path.length - 1; i >= 0; i--) {
      if (tree.node(state.path[i])) {
        currentId = state.path[i];
        break;
      }
    }
    if (currentId === undefined) {
      currentId = tree.root()?.id;
    }
  }
  if (currentId === undefined) return [];

  const chain: { id: string; label: string; key: string }[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = currentId;
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    const node = tree.node(cursor);
    if (!node) break;
    if (tree.isRoot(node)) {
      chain.unshift({ id: node.id, label: "$", key: "$" });
      break;
    }
    const parent = tree.getParent(cursor);
    const key = lastKey(cursor);
    chain.unshift({
      id: cursor,
      label: parent?.type === "array" ? `[${key}]` : key,
      key,
    });
    cursor = parent?.id;
  }
  return chain;
}

/**
 * Restore state from a saved path of node ids. Stops at the first missing,
 * disconnected or invalid entry, keeping all valid columns up to that point.
 */
export function restoreColumnState(
  tree: Tree,
  pathIds: string[],
  windowSize?: number,
  offsets?: number[],
): ColumnState {
  const size = normalizeWindowSize(windowSize);
  const root = tree?.root();
  if (!root) {
    return tagWindowSize({ path: [], entries: [] }, size);
  }

  const base = createColumnState(tree, size !== undefined ? { windowSize: size } : undefined);
  if (!Array.isArray(pathIds) || pathIds.length === 0) return base;
  if (pathIds[0] !== root.id) return base;

  if (!isContainerNode(root)) {
    return tagWindowSize({ path: [], entries: [], selectedId: root.id }, size);
  }

  const offsetAt = (index: number) => {
    if (!Array.isArray(offsets)) return 0;
    const value = offsets[index];
    return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
  };

  const path: string[] = [root.id];
  const entries: ColumnEntry[] = [buildEntry(tree, root, "$", offsetAt(0), size)];
  let selectedId: string | undefined;

  for (let i = 1; i < pathIds.length; i++) {
    const id = pathIds[i];
    if (typeof id !== "string") break;
    const node = tree.node(id);
    if (!node) break;
    const parentId = path[path.length - 1];
    const parent = tree.getParent(id);
    if (!parent || parent.id !== parentId) break;

    if (isContainerNode(node)) {
      path.push(id);
      entries.push(buildEntry(tree, node, labelForChild(parent, id), offsetAt(path.length - 1), size));
    } else {
      selectedId = id;
      break;
    }
  }

  const state: ColumnState = { path, entries };
  if (selectedId !== undefined) state.selectedId = selectedId;
  return tagWindowSize(state, size);
}

/**
 * Exact text for copying/exporting a node: decoded string, raw scalar token,
 * or pretty-printed JSON for containers.
 */
export function columnItemValueText(tree: Tree, itemId: string): string {
  const node = tree.node(itemId);
  if (!node) return "";
  if (isContainerNode(node)) {
    return JSON.stringify(tree.toJSON(node), null, 2);
  }
  if (node.type === "string") {
    return leafValueText(node);
  }
  return leafValueText(node);
}

export function copyPayload(item: ColumnItem): { value: string; path: string } {
  return { value: item.valueText, path: item.path };
}
