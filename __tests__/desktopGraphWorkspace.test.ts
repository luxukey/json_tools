import { genFlowNodes } from "@/lib/graph/layout";
import {
  hasEdgeGeometryChanges,
  hasNodePositionChanges,
  reconcileGraphEdges,
  reconcileGraphNodes,
} from "@/lib/graph/incremental";
import {
  clipRectToMinimap,
  computeFitViewport,
  computeGraphBounds,
  computeMinimapTransform,
  computeViewportRect,
  getMinimapNodes,
  getNodeBoxSize,
  isMinimapNode,
  minimapPointToFlow,
  transformRectToMinimap,
} from "@/lib/graph/minimap";
import {
  OPEN_SUBGRAPH_EVENT,
  buildFocusBreadcrumb,
  buildFocusSubgraph,
  createOpenSubgraphDetail,
  formatSubtreeJson,
  getGraphNodeLabel,
  getSubgraphStats,
  serializeSubgraphText,
} from "@/lib/graph/subgraph";
import {
  buildTableCellPath,
  buildTableModel,
  buildTableRowPath,
  createTableCellEdit,
  getRowWindow,
  getTableCellKey,
  getTableNodePath,
  isCellEditable,
} from "@/lib/graph/table";
import type { EdgeWithData, NodeWithData } from "@/lib/graph/types";
import { join } from "@/lib/idgen";
import { parseJSON } from "@/lib/parser/parse";

interface NodeOpts {
  parentId?: string;
  targetIds?: string[];
  position?: { x: number; y: number };
  selected?: boolean;
  width?: number;
  height?: number;
  type?: string;
  hidden?: boolean;
}

function makeNode(id: string, opts: NodeOpts = {}): NodeWithData {
  return {
    id,
    type: opts.type ?? "object",
    position: opts.position ?? { x: 0, y: 0 },
    hidden: opts.hidden,
    data: {
      parentId: opts.parentId ?? "",
      targetIds: opts.targetIds ?? [],
      level: 0,
      depth: 0,
      width: opts.width ?? 200,
      height: opts.height ?? 100,
      kvWidthMap: {},
      render: { kvStart: 0, kvEnd: 0, virtualHandleIndices: {} },
      ...(opts.selected !== undefined ? { selected: opts.selected } : {}),
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  start = { x: 0, y: 0 },
  end = { x: 100, y: 0 },
): EdgeWithData {
  return {
    id,
    source,
    target,
    data: { sourceHandleIndex: 0, targetHandleOffset: 0, start, end },
  };
}

function buildGraphFixture() {
  const nodes: NodeWithData[] = [
    makeNode("$", { position: { x: 0, y: 0 } }),
    makeNode("$/a", { parentId: "$", position: { x: 200, y: 0 } }),
    makeNode("$/a/1", { parentId: "$/a", position: { x: 400, y: -50 } }),
    makeNode("$/a/1/x", { parentId: "$/a/1", position: { x: 600, y: -50 } }),
    makeNode("$/a/2", { parentId: "$/a", position: { x: 400, y: 80 } }),
    makeNode("$/b", { parentId: "$", position: { x: 200, y: 200 } }),
    makeNode("$/b/1", { parentId: "$/b", position: { x: 400, y: 200 } }),
  ];
  const edges: EdgeWithData[] = [
    makeEdge("e-root-a", "$", "$/a"),
    makeEdge("e-root-b", "$", "$/b"),
    makeEdge("e-a-1", "$/a", "$/a/1"),
    makeEdge("e-a-2", "$/a", "$/a/2"),
    makeEdge("e-a1-x", "$/a/1", "$/a/1/x"),
    makeEdge("e-b-1", "$/b", "$/b/1"),
  ];
  return { nodes, edges };
}

describe("subgraph focus helpers", () => {
  test("retains focus + descendants and excludes siblings/ancestors", () => {
    const { nodes, edges } = buildGraphFixture();
    const result = buildFocusSubgraph(nodes, edges, "$/a");
    expect(result.found).toBe(true);
    expect(result.nodes.map((n) => n.id).sort()).toEqual(["$/a", "$/a/1", "$/a/1/x", "$/a/2"]);
    expect(result.edges.map((e) => e.id).sort()).toEqual(["e-a-1", "e-a-2", "e-a1-x"]);
    expect(result.ancestorIds).toEqual(["$"]);
    expect(result.stats).toEqual({ nodeCount: 4, edgeCount: 3, truncated: false });
  });

  test("handles leaf node, root node, missing id and deep nesting", () => {
    const { nodes, edges } = buildGraphFixture();
    const leaf = buildFocusSubgraph(nodes, edges, "$/a/1/x");
    expect(leaf.found).toBe(true);
    expect(leaf.nodes.map((n) => n.id)).toEqual(["$/a/1/x"]);
    expect(leaf.edges).toHaveLength(0);
    expect(leaf.ancestorIds).toEqual(["$", "$/a", "$/a/1"]);
    expect(leaf.stats).toEqual({ nodeCount: 1, edgeCount: 0, truncated: false });

    const root = buildFocusSubgraph(nodes, edges, "$");
    expect(root.found).toBe(true);
    expect(root.nodes).toHaveLength(7);
    expect(root.edges).toHaveLength(6);
    expect(root.ancestorIds).toEqual([]);
    expect(root.stats).toEqual({ nodeCount: 7, edgeCount: 6, truncated: false });

    const missing = buildFocusSubgraph(nodes, edges, "$/does-not-exist");
    expect(missing.found).toBe(false);
    expect(missing.nodes).toEqual([]);
    expect(missing.edges).toEqual([]);
    expect(missing.stats).toEqual({ nodeCount: 0, edgeCount: 0, truncated: false });
  });

  test("handles nested depth >= 4 and includeAncestors option", () => {
    const nodes: NodeWithData[] = [];
    const edges: EdgeWithData[] = [];
    let parent = "$";
    nodes.push(makeNode("$"));
    for (let i = 1; i <= 5; i++) {
      const id = join(parent, `l${i}`);
      nodes.push(makeNode(id, { parentId: parent }));
      edges.push(makeEdge(`e-${i}`, parent, id));
      parent = id;
    }
    nodes.push(makeNode("$/sibling", { parentId: "$" }));
    edges.push(makeEdge("e-sibling", "$", "$/sibling"));
    const focusId = join("$", "l1", "l2", "l3", "l4");
    const result = buildFocusSubgraph(nodes, edges, focusId);
    expect(result.nodes.map((n) => n.id)).toEqual([focusId, join(focusId, "l5")]);
    expect(result.edges.map((e) => e.id)).toEqual(["e-5"]);
    expect(result.ancestorIds).toEqual(["$", "$/l1", "$/l1/l2", "$/l1/l2/l3"]);

    const withAncestors = buildFocusSubgraph(nodes, edges, focusId, { includeAncestors: true });
    expect(withAncestors.nodes.map((n) => n.id)).toEqual([
      "$",
      "$/l1",
      "$/l1/l2",
      "$/l1/l2/l3",
      focusId,
      join(focusId, "l5"),
    ]);
    expect(withAncestors.nodes.some((n) => n.id === "$/sibling")).toBe(false);
    expect(withAncestors.edges.some((e) => e.id === "e-sibling")).toBe(false);
  });

  test("supports parentId/targetIds metadata without explicit edges and truncation", () => {
    const nodes: NodeWithData[] = [
      makeNode("$/a", { parentId: "$", targetIds: ["$/a/1", "$/a/2"] }),
      makeNode("$/a/1", { parentId: "$/a", targetIds: ["$/a/1/x"] }),
      makeNode("$/a/1/x", { parentId: "$/a/1" }),
      makeNode("$/a/2", { parentId: "$/a" }),
      makeNode("$/b", { parentId: "$" }),
    ];
    const result = buildFocusSubgraph(nodes, [], "$/a");
    expect(result.found).toBe(true);
    expect(result.nodes.map((n) => n.id).sort()).toEqual(["$/a", "$/a/1", "$/a/1/x", "$/a/2"]);
    expect(result.stats.edgeCount).toBe(0);

    const { nodes: fixtureNodes, edges: fixtureEdges } = buildGraphFixture();
    const truncated = buildFocusSubgraph(fixtureNodes, fixtureEdges, "$", { maxNodes: 3 });
    expect(truncated.found).toBe(true);
    expect(truncated.stats.nodeCount).toBe(3);
    expect(truncated.stats.truncated).toBe(true);
    expect(truncated.nodes.map((n) => n.id)).toEqual(["$", "$/a", "$/b"]);
    expect(truncated.edges.map((e) => e.id).sort()).toEqual(["e-root-a", "e-root-b"]);

    const zeroLimit = buildFocusSubgraph(fixtureNodes, fixtureEdges, "$/a/2", { maxNodes: 0 });
    expect(zeroLimit.nodes.map((n) => n.id)).toEqual(["$/a/2"]);
    expect(zeroLimit.stats.truncated).toBe(false);
  });

  test("guards against cycles in parentId/edges", () => {
    const nodes: NodeWithData[] = [
      makeNode("$/c1", { parentId: "$/c2", targetIds: ["$/c2"] }),
      makeNode("$/c2", { parentId: "$/c1", targetIds: ["$/c1"] }),
    ];
    const edges = [makeEdge("e-12", "$/c1", "$/c2"), makeEdge("e-21", "$/c2", "$/c1")];
    const result = buildFocusSubgraph(nodes, edges, "$/c1");
    expect(result.found).toBe(true);
    const ids = result.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("$/c1");
    expect(ids).toContain("$/c2");
    expect(result.stats.nodeCount).toBe(2);

    const breadcrumb = buildFocusBreadcrumb(nodes, edges, "$/c1");
    expect(breadcrumb.length).toBeGreaterThanOrEqual(1);
    expect(breadcrumb.length).toBeLessThanOrEqual(2);
    expect(breadcrumb[breadcrumb.length - 1].id).toBe("$/c1");
    expect(breadcrumb[breadcrumb.length - 1].isCurrent).toBe(true);
  });

  test("breadcrumb ordering and stats", () => {
    const { nodes, edges } = buildGraphFixture();
    const crumb = buildFocusBreadcrumb(nodes, edges, "$/a/1/x");
    expect(crumb.map((c) => c.id)).toEqual(["$", "$/a", "$/a/1", "$/a/1/x"]);
    expect(crumb.map((c) => c.label)).toEqual(["$", "a", "1", "x"]);
    expect(crumb.map((c) => c.isCurrent)).toEqual([false, false, false, true]);

    const rootCrumb = buildFocusBreadcrumb(nodes, edges, "$");
    expect(rootCrumb).toEqual([{ id: "$", label: "$", isCurrent: true }]);
    expect(buildFocusBreadcrumb(nodes, edges, "$/missing")).toEqual([]);

    // parentId fallback without edges
    const noEdges = { nodes: buildGraphFixture().nodes, edges: [] };
    const parentCrumb = buildFocusBreadcrumb(noEdges.nodes, noEdges.edges, "$/a/1/x");
    expect(parentCrumb.map((c) => c.label)).toEqual(["$", "a", "1", "x"]);

    expect(getGraphNodeLabel("$/users/0/name")).toBe("name");
    expect(getGraphNodeLabel("$/full%20name")).toBe("full name");
    expect(getGraphNodeLabel("$")).toBe("$");

    expect(getSubgraphStats(nodes, edges)).toEqual({ nodeCount: 7, edgeCount: 6, truncated: false });
    expect(getSubgraphStats(3, 2, { maxNodes: 2 })).toEqual({ nodeCount: 3, edgeCount: 2, truncated: true });
    expect(getSubgraphStats(2, 2, { maxNodes: 5 })).toEqual({ nodeCount: 2, edgeCount: 2, truncated: false });
  });
});

describe("subgraph serialization", () => {
  const doc = '{"users":[{"name":"Ada","age":36},{"name":"Bob","tags":["x","y"]}],"big":12345678901234567890}';
  const tree = parseJSON(doc);

  test("formats subtree pretty JSON and falls back gracefully", () => {
    const usersId = join("$", "users");
    const text = serializeSubgraphText(tree, usersId)!;
    expect(JSON.parse(text)).toEqual([
      { name: "Ada", age: 36 },
      { name: "Bob", tags: ["x", "y"] },
    ]);
    expect(text.split("\n").length).toBeGreaterThan(1);

    const bigText = serializeSubgraphText(tree, join("$", "big"));
    expect(bigText).toBe("12345678901234567890");

    const rootText = serializeSubgraphText(tree, "$")!;
    expect(JSON.parse(rootText)).toEqual(JSON.parse(doc));
    expect(rootText).toContain("12345678901234567890");

    expect(serializeSubgraphText(tree, "$/missing")).toBeUndefined();
    expect(formatSubtreeJson(tree, "$/missing")).toBeUndefined();
    expect(formatSubtreeJson(tree, usersId, "")).toBe(JSON.stringify(JSON.parse(text)));
  });

  test("builds json4u:open-subgraph event detail", () => {
    expect(OPEN_SUBGRAPH_EVENT).toBe("json4u:open-subgraph");
    const usersId = join("$", "users");
    const detail = createOpenSubgraphDetail(tree, usersId);
    expect(detail.nodeId).toBe(usersId);
    expect(detail.label).toBe("users");
    expect(JSON.parse(detail.text)).toHaveLength(2);

    const rootDetail = createOpenSubgraphDetail(tree, "$");
    expect(rootDetail.label).toBe("$");
    expect(JSON.parse(rootDetail.text)).toEqual(JSON.parse(doc));

    const missing = createOpenSubgraphDetail(tree, "$/missing", { fallbackText: "{}" });
    expect(missing.text).toBe("{}");
    expect(missing.label).toBe("missing");
  });
});

describe("incremental graph reconciliation", () => {
  test("unchanged nodes keep identity, positions and measured dimensions", () => {
    const prev = buildGraphFixture().nodes;
    prev[1].position = { x: 250, y: 10 };
    prev[1].measured = { width: 210, height: 90 };
    const next = buildGraphFixture().nodes;
    next[1].position = { x: 250, y: 10 };
    const result = reconcileGraphNodes(prev, next);
    expect(result.changed).toBe(false);
    expect(result.unchanged).toBe(prev.length);
    expect(result.added).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.updated).toBe(0);
    expect(result.total).toBe(prev.length);
    result.items.forEach((item, index) => {
      expect(item).toBe(prev[index]);
    });
    expect(result.items[1].position).toEqual({ x: 250, y: 10 });
    expect(result.items[1].measured).toEqual({ width: 210, height: 90 });
    expect(hasNodePositionChanges(prev, next)).toBe(false);
  });

  test("updated nodes get new data while preserving position and measured", () => {
    const prev = [makeNode("$/a", { position: { x: 10, y: 20 }, selected: false })];
    prev[0].measured = { width: 200, height: 100 };
    const next = [makeNode("$/a", { position: { x: 999, y: 999 }, selected: true, width: 320 })];
    const result = reconcileGraphNodes(prev, next);
    expect(result.changed).toBe(true);
    expect(result.updated).toBe(1);
    expect(result.updatedIds).toEqual(["$/a"]);
    expect(result.items[0]).not.toBe(prev[0]);
    expect(result.items[0].data.selected).toBe(true);
    expect(result.items[0].data.width).toBe(320);
    expect(result.items[0].position).toEqual({ x: 10, y: 20 });
    expect(result.items[0].measured).toEqual({ width: 200, height: 100 });
    expect(prev[0].position).toEqual({ x: 10, y: 20 });
    expect(next[0].position).toEqual({ x: 999, y: 999 });
  });

  test("preservePosition=false accepts new layout positions and reports layout changes", () => {
    const prev = [makeNode("$/a", { position: { x: 0, y: 0 } })];
    const next = [makeNode("$/a", { position: { x: 100, y: 50 } })];
    expect(hasNodePositionChanges(prev, next)).toBe(true);
    const result = reconcileGraphNodes(prev, next, { preservePosition: false });
    expect(result.changed).toBe(true);
    expect(result.updated).toBe(1);
    expect(result.items[0].position).toEqual({ x: 100, y: 50 });
    expect(result.items[0]).not.toBe(prev[0]);
  });

  test("reports added and removed nodes with metrics", () => {
    const prev = [makeNode("$/a"), makeNode("$/b", { position: { x: 100, y: 0 } })];
    const next = [makeNode("$/b", { position: { x: 100, y: 0 } }), makeNode("$/c", { position: { x: 200, y: 0 } })];
    const result = reconcileGraphNodes(prev, next);
    expect(result.added).toBe(1);
    expect(result.addedIds).toEqual(["$/c"]);
    expect(result.removed).toBe(1);
    expect(result.removedIds).toEqual(["$/a"]);
    expect(result.updated).toBe(0);
    expect(result.unchanged).toBe(1);
    expect(result.items.map((n) => n.id)).toEqual(["$/b", "$/c"]);
    expect(result.items[0]).toBe(prev[1]);
    expect(result.items[1]).toBe(next[1]);
  });

  test("edge reconciliation preserves identity and geometry", () => {
    const prev = [makeEdge("e1", "$", "$/a", { x: 0, y: 0 }, { x: 10, y: 0 }), makeEdge("e2", "$", "$/b")];
    const same = [makeEdge("e1", "$", "$/a", { x: 0, y: 0 }, { x: 10, y: 0 }), makeEdge("e2", "$", "$/b")];
    const unchanged = reconcileGraphEdges(prev, same);
    expect(unchanged.changed).toBe(false);
    expect(unchanged.items[0]).toBe(prev[0]);
    expect(unchanged.items[1]).toBe(prev[1]);

    const next = [
      { ...makeEdge("e1", "$", "$/a", { x: 5, y: 5 }, { x: 50, y: 5 }), animated: true },
      makeEdge("e3", "$", "$/c"),
    ];
    expect(hasEdgeGeometryChanges(prev, next)).toBe(true);
    const changed = reconcileGraphEdges(prev, next);
    expect(changed.addedIds).toEqual(["e3"]);
    expect(changed.removedIds).toEqual(["e2"]);
    expect(changed.updatedIds).toEqual(["e1"]);
    expect(changed.items[0]).not.toBe(prev[0]);
    expect(changed.items[0].data?.start).toEqual({ x: 0, y: 0 });
    expect(changed.items[0].data?.end).toEqual({ x: 10, y: 0 });

    const geometryDisabled = reconcileGraphEdges(prev, next, { preserveGeometry: false });
    expect(geometryDisabled.items[0].data?.start).toEqual({ x: 5, y: 5 });
    expect(geometryDisabled.items[0].data?.end).toEqual({ x: 50, y: 5 });

    // Geometry-only changes are skipped while preserving geometry, and applied when disabled.
    const geometryOnly = [
      makeEdge("e1", "$", "$/a", { x: 5, y: 5 }, { x: 50, y: 5 }),
      makeEdge("e2", "$", "$/b"),
    ];
    const preserved = reconcileGraphEdges(prev, geometryOnly);
    expect(preserved.changed).toBe(false);
    expect(preserved.items[0]).toBe(prev[0]);
    expect(preserved.items[0].data?.start).toEqual({ x: 0, y: 0 });
    const reapplied = reconcileGraphEdges(prev, geometryOnly, { preserveGeometry: false });
    expect(reapplied.updatedIds).toEqual(["e1"]);
    expect(reapplied.items[0].data?.start).toEqual({ x: 5, y: 5 });
  });

  test("focus enter/exit and regeneration keep stable ids and reuse identities", () => {
    const { nodes, edges } = buildGraphFixture();
    const prevNodes = nodes.map((n) => ({ ...n, position: { ...n.position } }));
    const focused = buildFocusSubgraph(nodes, edges, "$/a");
    const enter = reconcileGraphNodes(prevNodes, focused.nodes);
    expect(enter.removedIds.sort()).toEqual(["$", "$/b", "$/b/1"]);
    expect(enter.unchanged).toBe(4);
    expect(enter.changed).toBe(true);
    // Nodes that stay in focus keep their exact previous references.
    const focusedPrev = enter.items;
    const byId = new Map(prevNodes.map((n) => [n.id, n]));
    for (const node of focusedPrev) expect(node).toBe(byId.get(node.id));

    const exit = reconcileGraphNodes(focusedPrev, buildGraphFixture().nodes);
    expect(exit.addedIds.sort()).toEqual(["$", "$/b", "$/b/1"]);
    expect(exit.unchanged).toBe(4);
    expect(exit.removed).toBe(0);
    for (const node of exit.items) {
      if (focusedPrev.some((n) => n.id === node.id)) {
        expect(node).toBe(focusedPrev.find((n) => n.id === node.id));
      }
    }
    expect(new Set(exit.items.map((n) => n.id)).size).toBe(exit.items.length);

    // Regenerating the graph from the same tree yields stable ids and no updates.
    const tree = parseJSON('{"a":{"b":1,"c":[1,2,3]},"d":"x"}');
    const first = genFlowNodes(tree);
    const second = genFlowNodes(tree);
    expect(second.nodes.map((n) => n.id)).toEqual(first.nodes.map((n) => n.id));
    const regen = reconcileGraphNodes(first.nodes, second.nodes, { preservePosition: false });
    expect(regen.added).toBe(0);
    expect(regen.removed).toBe(0);
    expect(regen.updated).toBe(0);
    expect(regen.unchanged).toBe(first.nodes.length);
    const regenEdges = reconcileGraphEdges(first.edges, second.edges, { preserveGeometry: false });
    expect(regenEdges.changed).toBe(false);
    expect(regenEdges.unchanged).toBe(first.edges.length);
  });
});

describe("tabular node helpers", () => {
  const doc =
    '{"users":[{"name":"Ada","age":36,"tags":["x","y"],"address":{"city":"London"}},{"name":"Bob"}],"matrix":[[1,2],[3]],"items":[1,"two",true,null],"mixed":[{"a":1},2],"empty":[]}';
  const tree = parseJSON(doc);
  const usersId = join("$", "users");

  test("array of objects uses union of keys and formats nested values", () => {
    const model = buildTableModel(tree, usersId)!;
    expect(model.kind).toBe("objects");
    expect(model.nodeId).toBe(usersId);
    expect(model.totalRows).toBe(2);
    expect(model.columns.map((c) => c.key)).toEqual(["name", "age", "tags", "address"]);
    expect(model.columns.every((c) => c.kind === "property")).toBe(true);

    const row0 = model.rows[0];
    expect(row0.index).toBe(0);
    expect(row0.rowTreeNodeId).toBe("$/users/0");
    expect(row0.cells.name).toMatchObject({ text: "Ada", type: "string", editable: true });
    expect(row0.cells.age).toMatchObject({ text: "36", type: "number", editable: true });
    expect(row0.cells.tags).toMatchObject({ text: '["x","y"]', type: "array", editable: false });
    expect(row0.cells.address).toMatchObject({ text: '{"city":"London"}', type: "object", editable: false });
    expect(row0.cells.address.treeNodeId).toBe("$/users/0/address");

    const row1 = model.rows[1];
    expect(row1.cells.name).toMatchObject({ text: "Bob", editable: true });
    expect(row1.cells.age).toMatchObject({ text: "", type: "missing", editable: false, missing: true });
    expect(row1.cells.age.treeNodeId).toBe("$/users/1/age");
    expect(isCellEditable(row1.cells.age)).toBe(false);
    expect(isCellEditable(row0.cells.tags)).toBe(false);
    expect(isCellEditable(row0.cells.name)).toBe(true);
  });

  test("arrays of arrays use index columns with missing cells", () => {
    const matrixId = join("$", "matrix");
    const model = buildTableModel(tree, matrixId)!;
    expect(model.kind).toBe("arrays");
    expect(model.columns.map((c) => ({ key: c.key, kind: c.kind }))).toEqual([
      { key: "0", kind: "index" },
      { key: "1", kind: "index" },
    ]);
    expect(model.rows[0].cells["0"]).toMatchObject({ text: "1", type: "number", editable: true });
    expect(model.rows[0].cells["1"]).toMatchObject({ text: "2", type: "number", editable: true });
    expect(model.rows[1].cells["0"]).toMatchObject({ text: "3", editable: true });
    expect(model.rows[1].cells["1"]).toMatchObject({ type: "missing", editable: false, missing: true });
    expect(model.rows[1].rowTreeNodeId).toBe("$/matrix/1");
  });

  test("primitive array, mixed array and empty array fallbacks", () => {
    const itemsModel = buildTableModel(tree, join("$", "items"))!;
    expect(itemsModel.kind).toBe("values");
    expect(itemsModel.columns).toEqual([{ key: "value", label: "value", kind: "value" }]);
    expect(itemsModel.rows.map((r) => r.cells.value.text)).toEqual(["1", "two", "true", "null"]);
    expect(itemsModel.rows[0].cells.value.treeNodeId).toBe("$/items/0");
    expect(itemsModel.rows.every((r) => r.cells.value.editable)).toBe(true);

    const mixedModel = buildTableModel(tree, join("$", "mixed"))!;
    expect(mixedModel.kind).toBe("values");
    expect(mixedModel.rows[0].cells.value).toMatchObject({ text: '{"a":1}', type: "object", editable: false });
    expect(mixedModel.rows[1].cells.value).toMatchObject({ text: "2", type: "number", editable: true });

    const emptyModel = buildTableModel(tree, join("$", "empty"))!;
    expect(emptyModel).toEqual({ nodeId: "$/empty", kind: "empty", columns: [], rows: [], totalRows: 0 });

    expect(buildTableModel(tree, "$")).toBeUndefined();
    expect(buildTableModel(tree, "$/missing")).toBeUndefined();
    expect(buildTableModel(tree, "$/users/0/name")).toBeUndefined();
  });

  test("cell path generation and edit queue entries", () => {
    expect(buildTableRowPath(usersId, 2)).toBe("$/users/2");
    expect(buildTableCellPath(usersId, 1, "name")).toBe("$/users/1/name");
    expect(buildTableCellPath(usersId, 1)).toBe("$/users/1");
    expect(buildTableCellPath(usersId, 0, "full name")).toBe("$/users/0/full%20name");
    expect(buildTableCellPath(rootMarker(), 0, "a/b")).toBe("$/0/a~1b");

    const model = buildTableModel(tree, usersId)!;
    const nameCell = model.rows[0].cells.name;
    expect(createTableCellEdit(nameCell, "Ada", 4)).toBeUndefined();
    expect(createTableCellEdit(nameCell, "Grace", 4)).toEqual({
      treeNodeId: "$/users/0/name",
      target: "value",
      value: "Grace",
      version: 4,
    });
    expect(createTableCellEdit(nameCell, "Grace", undefined)).toBeUndefined();
    expect(createTableCellEdit(model.rows[0].cells.tags, "[]", 4)).toBeUndefined();
    expect(createTableCellEdit(model.rows[1].cells.age, "10", 4)).toBeUndefined();
    expect(createTableCellEdit(undefined, "x", 4)).toBeUndefined();

    expect(getTableCellKey(2, "name")).toBe("2:name");
    expect(getTableNodePath(usersId)).toBe(usersId);
    expect(getTableNodePath("$")).toBe("$");
  });

  test("row windowing for large tables", () => {
    const start = getRowWindow({ totalRows: 1000, scrollTop: 0, rowHeight: 28, viewportHeight: 280, overscan: 2 });
    expect(start).toEqual({ startIndex: 0, endIndex: 12, topPadding: 0, bottomPadding: (1000 - 12) * 28, visibleCount: 12 });

    const middle = getRowWindow({ totalRows: 1000, scrollTop: 2800, rowHeight: 28, viewportHeight: 280, overscan: 2 });
    expect(middle.startIndex).toBe(98);
    expect(middle.endIndex).toBe(112);
    expect(middle.topPadding).toBe(98 * 28);
    expect(middle.bottomPadding).toBe((1000 - 112) * 28);
    expect(middle.visibleCount).toBe(14);

    const end = getRowWindow({ totalRows: 1000, scrollTop: 28000, rowHeight: 28, viewportHeight: 280, overscan: 2 });
    expect(end.endIndex).toBe(1000);
    expect(end.bottomPadding).toBe(0);
    expect(end.startIndex).toBeLessThan(1000);

    const empty = getRowWindow({ totalRows: 0, scrollTop: 100, rowHeight: 28, viewportHeight: 280 });
    expect(empty).toEqual({ startIndex: 0, endIndex: 0, topPadding: 0, bottomPadding: 0, visibleCount: 0 });
    // window bounds stay valid for single row
    const single = getRowWindow({ totalRows: 1, scrollTop: 0, rowHeight: 28, viewportHeight: 100 });
    expect(single.startIndex).toBe(0);
    expect(single.endIndex).toBe(1);
    expect(single.topPadding + single.bottomPadding).toBe(0);
  });
});

describe("minimap math helpers", () => {
  test("bounds include rendered size and skip hidden/table/virtual nodes", () => {
    const nodes = [
      makeNode("$/a", { position: { x: 10, y: 20 }, width: 100, height: 50 }),
      makeNode("$/b", { position: { x: 200, y: 120 }, width: 80, height: 40 }),
      makeNode("$/hidden", { position: { x: -500, y: -500 }, width: 100, height: 100, hidden: true }),
      makeNode("table:1", { position: { x: 900, y: 900 }, width: 500, height: 300, type: "table" }),
      makeNode("v:1", { position: { x: 800, y: -900 }, width: 1, height: 1, type: "virtualTarget" }),
    ];
    expect(computeGraphBounds(nodes)).toEqual({ x: 10, y: 20, width: 270, height: 140 });
    expect(computeGraphBounds(nodes, { padding: 5 })).toEqual({ x: 5, y: 15, width: 280, height: 150 });
    expect(computeGraphBounds([])).toBeNull();
    expect(computeGraphBounds(nodes.filter((n) => n.hidden))).toBeNull();

    const measured = makeNode("$/m", { position: { x: 0, y: 0 }, width: 0, height: 0 });
    measured.data.width = 0;
    measured.data.height = 0;
    measured.measured = { width: 120, height: 60 };
    expect(getNodeBoxSize(measured)).toEqual({ width: 120, height: 60 });
    expect(computeGraphBounds([measured])).toEqual({ x: 0, y: 0, width: 120, height: 60 });

    expect(isMinimapNode(nodes[0])).toBe(true);
    expect(isMinimapNode(nodes[2])).toBe(false);
    expect(isMinimapNode(nodes[3])).toBe(false);
    expect(getMinimapNodes(nodes).map((n) => n.id)).toEqual(["$/a", "$/b"]);
  });

  test("minimap transform maps flow coordinates into svg space and back", () => {
    const bounds = { x: 0, y: 0, width: 400, height: 200 };
    const size = { width: 200, height: 120 };
    const transform = computeMinimapTransform(bounds, size, 10);
    // usable 180x100 -> scale = min(0.45, 0.5) = 0.45
    expect(transform.scale).toBeCloseTo(0.45);
    const rect = transformRectToMinimap(bounds, transform);
    expect(rect.x).toBeCloseTo(10);
    expect(rect.width).toBeCloseTo(180);
    expect(rect.height).toBeCloseTo(90);
    expect(rect.y).toBeGreaterThanOrEqual(10);
    expect(rect.y + rect.height).toBeLessThanOrEqual(110);

    const point = { x: 123, y: 45 };
    const mapped = { x: point.x * transform.scale + transform.offsetX, y: point.y * transform.scale + transform.offsetY };
    const roundTrip = minimapPointToFlow(mapped, transform);
    expect(roundTrip.x).toBeCloseTo(point.x);
    expect(roundTrip.y).toBeCloseTo(point.y);

    expect(computeMinimapTransform(null, size, 10)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
    expect(computeMinimapTransform({ x: 0, y: 0, width: 0, height: 0 }, size)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
  });

  test("viewport rectangle, clipping and fit viewport", () => {
    expect(computeViewportRect({ x: -100, y: -50, zoom: 0.5 }, { width: 800, height: 600 })).toEqual({
      x: 200,
      y: 100,
      width: 1600,
      height: 1200,
    });
    expect(computeViewportRect({ x: 10, y: 20, zoom: 0 }, { width: 800, height: 600 })).toEqual({
      x: -10,
      y: -20,
      width: 800,
      height: 600,
    });

    expect(clipRectToMinimap({ x: -50, y: -20, width: 100, height: 50 }, { width: 180, height: 120 }, 2)).toEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 30,
    });
    expect(clipRectToMinimap({ x: 20, y: 20, width: 500, height: 500 }, { width: 180, height: 120 }, 2)).toEqual({
      x: 20,
      y: 20,
      width: 160,
      height: 100,
    });
    expect(clipRectToMinimap({ x: -10, y: -10, width: 500, height: 500 }, { width: 180, height: 120 }, 2)).toEqual({
      x: 0,
      y: 0,
      width: 180,
      height: 120,
    });
    // Fully offscreen rects clamp to a visible edge indicator.
    const offRight = clipRectToMinimap({ x: 200, y: 130, width: 50, height: 40 }, { width: 180, height: 120 }, 2);
    expect(offRight).toEqual({ x: 178, y: 118, width: 2, height: 2 });
    const offLeft = clipRectToMinimap({ x: -100, y: -100, width: 20, height: 20 }, { width: 180, height: 120 }, 2);
    expect(offLeft).toEqual({ x: 0, y: 0, width: 2, height: 2 });

    const fit = computeFitViewport(
      { x: 0, y: 0, width: 1000, height: 500 },
      { width: 800, height: 600 },
      { padding: 0.1, minZoom: 0.2, maxZoom: 2 },
    );
    expect(fit.zoom).toBeCloseTo(0.64);
    expect(fit.x).toBeCloseTo(80);
    expect(fit.y).toBeCloseTo(140);
    expect(computeFitViewport({ x: 0, y: 0, width: 10, height: 10 }, { width: 100, height: 100 }, { minZoom: 1, maxZoom: 2 }).zoom).toBe(2);
  });
});

function rootMarker() {
  return "$";
}
