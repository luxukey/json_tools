import { genFlowNodes, Layouter } from "@/lib/graph/layout";
import { parseJSON } from "@/lib/parser/parse";

function checkNodes(jsonStr: string, nodeNum: number, edgeNum: number) {
  const tree = parseJSON(jsonStr);
  const { nodes, edges } = genFlowNodes(tree);
  expect(nodes.length).equals(nodeNum);
  expect(edges.length).equals(edgeNum);

  nodes.forEach((node) => {
    node.measured = { width: 200, height: 100 };
  });

  const { ordered, levelMeta } = new Layouter(tree, nodes, edges).layout();
  expect(ordered.length).equals(nodeNum);
  expect(levelMeta.length).greaterThan(0);
}

describe("genFlowNodes", () => {
  test("value", () => {
    checkNodes("6", 1, 0);
  });

  test("empty object", () => {
    checkNodes("{}", 1, 0);
  });

  test("empty array", () => {
    checkNodes("[]", 1, 0);
  });

  test("simple object", () => {
    checkNodes(
      `{
  "int64": 12345678987654321,
  "key": "value",
}`,
      1,
      0,
    );
  });

  test("object inside object", () => {
    checkNodes(
      `{
  "int64": 12345678987654321,
  "key": "value",
  "array": {"a": 1, "b": 2}
}`,
      2,
      1,
    );
  });

  test("array inside object", () => {
    checkNodes(
      `{
  "int64": 12345678987654321,
  "key": "value",
  "array": [12345678987654321, 0.1234567891111111111]
}`,
      2,
      1,
    );
  });

  test("simple array", () => {
    checkNodes("[12345678987654321, 0.1234567891111111111]", 1, 0);
  });

  test("object inside array", () => {
    checkNodes('[{"a": 1}, {"b": 2}]', 3, 2);
  });

  test("array inside array", () => {
    checkNodes("[[1, 1], [2, 2]]", 3, 2);
  });
});

test("viewport updates send only the changed visible graph", async () => {
  const { createGraph, getViewState, setGraphSize, setGraphViewport } = await import("@/lib/worker/stores/viewStore");
  const tree = parseJSON(JSON.stringify({ rows: Array.from({ length: 400 }, (_, id) => ({ id })) }));
  getViewState().setTree(tree);
  setGraphSize(800, 600);
  const initial = createGraph(true, tree.version!);
  expect(initial?.renderable.nodes.length).toBeGreaterThan(0);

  const viewport = { x: 0, y: 1800, zoom: 1 };
  const visible = setGraphViewport(viewport);
  expect(visible?.nodes.length).toBeGreaterThan(0);
  expect(visible?.nodes.length).toBeLessThan(400);
  expect(setGraphViewport(viewport)).toBeUndefined();
});

test("layout fingerprint preserves geometry across formatting-only edits", async () => {
  const { getViewState, setGraphSize } = await import("@/lib/worker/stores/viewStore");
  const source = { rows: Array.from({ length: 40 }, (_, id) => ({ id, label: `row-${id}` })) };
  const tree = parseJSON(JSON.stringify(source));
  getViewState().setTree(tree);
  setGraphSize(900, 700);
  const first = getViewState().createGraph(true);
  const firstPositions = first.graph.nodes.map((node) => ({ id: node.id, ...node.position }));
  const firstEdges = first.graph.edges.map((edge) => ({ id: edge.id, ...edge.data!.start, end: { ...edge.data!.end } }));

  const formatted = parseJSON(JSON.stringify(source, null, 2));
  getViewState().setTree(formatted);
  const second = getViewState().createGraph(false);
  expect(second.graph.layoutSignature).toBe(first.graph.layoutSignature);
  expect(second.graph.nodes.map((node) => ({ id: node.id, ...node.position }))).toEqual(firstPositions);
  expect(second.graph.edges.map((edge) => ({ id: edge.id, ...edge.data!.start, end: { ...edge.data!.end } }))).toEqual(firstEdges);

  const wider = parseJSON(JSON.stringify({ rows: [{ id: 1, label: "a much wider value changes the node width" }] }));
  getViewState().setTree(wider);
  const third = getViewState().createGraph(false);
  expect(third.graph.layoutSignature).not.toBe(first.graph.layoutSignature);
});
