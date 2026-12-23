import { parseJSON } from "@/lib/parser";
import {
  columnBreadcrumb,
  columnItemValueText,
  copyPayload,
  createColumnState,
  itemsForNode,
  loadColumnWindow,
  restoreColumnState,
  selectColumnItem,
} from "../desktop/lib/columns";

const sample = `{
  "name": "json4u",
  "count": 3,
  "active": true,
  "nothing": null,
  "nested": { "a/b": [10, {"x": "y"}] },
  "escaped~key": "line\\nbreak",
  "rawNumber": 1.00e0
}`;

describe("desktop columns", () => {
  test("createColumnState exposes root children with metadata and insertion order", () => {
    const tree = parseJSON('{"b": 1, "a": "hi", "c": {"d": [true, null]}}');
    const state = createColumnState(tree);

    expect(state.path).toEqual(["$"]);
    expect(state.selectedId).toBeUndefined();
    expect(state.entries).toHaveLength(1);

    const entry = state.entries[0];
    expect(entry.nodeId).toBe("$");
    expect(entry.label).toBe("$");
    expect(entry.total).toBe(3);
    expect(entry.offset).toBe(0);
    expect(entry.items.map((item) => item.key)).toEqual(["b", "a", "c"]);

    expect(entry.items[0]).toMatchObject({
      id: "$/b",
      key: "b",
      path: "/b",
      kind: "number",
      valueText: "1",
      rawValue: "1",
      summary: "number",
      childCount: 0,
    });
    expect(entry.items[1]).toMatchObject({
      id: "$/a",
      key: "a",
      path: "/a",
      kind: "string",
      valueText: "hi",
      rawValue: '"hi"',
      summary: "string",
      childCount: 0,
    });
    expect(entry.items[2]).toMatchObject({
      id: "$/c",
      key: "c",
      path: "/c",
      kind: "object",
      valueText: "{1 keys}",
      summary: "{1 keys}",
      childCount: 1,
      searchText: expect.stringContaining("c"),
    });
    expect(entry.items[2].rawValue).toBeUndefined();
  });

  test("navigates nested containers and leaves, truncating deeper columns", () => {
    const tree = parseJSON(sample);
    let state = createColumnState(tree);
    const rootItems = state.entries[0].items;
    expect(rootItems.map((item) => item.key)).toEqual([
      "name",
      "count",
      "active",
      "nothing",
      "nested",
      "escaped~key",
      "rawNumber",
    ]);

    const leafName = rootItems[0];
    expect(leafName).toMatchObject({
      id: "$/name",
      path: "/name",
      valueText: "json4u",
      rawValue: '"json4u"',
    });
    expect(rootItems[3]).toMatchObject({ kind: "null", valueText: "null", summary: "null" });
    expect(rootItems[4]).toMatchObject({
      id: "$/nested",
      kind: "object",
      valueText: "{1 keys}",
      childCount: 1,
    });
    expect(rootItems[5]).toMatchObject({
      key: "escaped~key",
      path: "/escaped~0key",
      valueText: "line\nbreak",
      rawValue: '"line\\nbreak"',
    });
    expect(rootItems[6]).toMatchObject({ valueText: "1.00e0", rawValue: "1.00e0" });

    // Open nested object column.
    state = selectColumnItem(tree, state, "$/nested");
    expect(state.path).toEqual(["$", "$/nested"]);
    expect(state.selectedId).toBe("$/nested");
    expect(state.entries).toHaveLength(2);
    expect(state.entries[1]).toMatchObject({ nodeId: "$/nested", label: "nested", total: 1 });
    const arrayItem = state.entries[1].items[0];
    expect(arrayItem).toMatchObject({
      id: "$/nested/a~1b",
      key: "a/b",
      path: "/nested/a~1b",
      kind: "array",
      valueText: "[2 items]",
      childCount: 2,
    });

    // Open the array column.
    state = selectColumnItem(tree, state, "$/nested/a~1b");
    expect(state.path).toEqual(["$", "$/nested", "$/nested/a~1b"]);
    expect(state.entries).toHaveLength(3);
    expect(state.entries[2]).toMatchObject({ label: "a/b", total: 2 });
    expect(state.entries[2].items.map((item) => item.key)).toEqual(["0", "1"]);
    expect(state.entries[2].items[0]).toMatchObject({ id: "$/nested/a~1b/0", valueText: "10" });

    // Select an array element that is an object.
    state = selectColumnItem(tree, state, "$/nested/a~1b/1");
    expect(state.path).toEqual(["$", "$/nested", "$/nested/a~1b", "$/nested/a~1b/1"]);
    expect(state.entries[3]).toMatchObject({ label: "[1]", total: 1 });
    expect(state.entries[3].items[0]).toMatchObject({
      id: "$/nested/a~1b/1/x",
      key: "x",
      valueText: "y",
    });

    // Select a leaf in the deepest column.
    state = selectColumnItem(tree, state, "$/nested/a~1b/1/x");
    expect(state.selectedId).toBe("$/nested/a~1b/1/x");
    expect(state.path).toEqual(["$", "$/nested", "$/nested/a~1b", "$/nested/a~1b/1"]);
    expect(state.entries).toHaveLength(4);

    // Selecting a leaf in an earlier column collapses columns below it.
    state = selectColumnItem(tree, state, "$/count");
    expect(state.selectedId).toBe("$/count");
    expect(state.path).toEqual(["$"]);
    expect(state.entries).toHaveLength(1);

    // Re-selecting an ancestor container truncates deeper columns and reuses its entry.
    state = selectColumnItem(tree, state, "$/nested");
    state = selectColumnItem(tree, state, "$/nested/a~1b");
    const nestedEntryBefore = state.entries[1];
    state = selectColumnItem(tree, state, "$/nested");
    expect(state.path).toEqual(["$", "$/nested"]);
    expect(state.entries).toHaveLength(2);
    expect(state.entries[1]).toBe(nestedEntryBefore);
    expect(state.selectedId).toBe("$/nested");

    // Selecting a container from an ancestor column rebuilds after that column.
    state = selectColumnItem(tree, state, "$/nested/a~1b/1");
    expect(state.path).toEqual(["$", "$/nested", "$/nested/a~1b", "$/nested/a~1b/1"]);
    state = selectColumnItem(tree, state, "$/nested/a~1b");
    expect(state.path).toEqual(["$", "$/nested", "$/nested/a~1b"]);
    expect(state.entries).toHaveLength(3);

    // Unknown ids leave the state untouched.
    expect(selectColumnItem(tree, state, "$/missing")).toBe(state);
    expect(selectColumnItem(tree, state, "$/nested/a~1b/0")).toMatchObject({
      selectedId: "$/nested/a~1b/0",
      path: ["$", "$/nested", "$/nested/a~1b"],
    });
  });

  test("handles root scalars and invalid trees", () => {
    const stringTree = parseJSON('"hello"');
    const scalarState = createColumnState(stringTree);
    expect(scalarState).toEqual({ path: [], entries: [], selectedId: "$" });
    expect(itemsForNode(stringTree, "$")).toEqual([]);
    expect(columnBreadcrumb(stringTree, scalarState)).toEqual([{ id: "$", label: "$", key: "$" }]);
    expect(columnItemValueText(stringTree, "$")).toBe("hello");
    expect(selectColumnItem(stringTree, scalarState, "$")).toEqual(scalarState);

    const numberTree = parseJSON("1.50");
    expect(columnItemValueText(numberTree, "$")).toBe("1.50");

    const emptyTree = parseJSON("");
    expect(createColumnState(emptyTree)).toEqual({ path: [], entries: [] });
    expect(restoreColumnState(emptyTree, ["$"])).toEqual({ path: [], entries: [] });
    expect(columnBreadcrumb(emptyTree, createColumnState(emptyTree))).toEqual([]);
    expect(columnItemValueText(emptyTree, "$")).toBe("");
    expect(itemsForNode(emptyTree, "$")).toEqual([]);
  });

  test("itemsForNode supports range slicing without building outside the window", () => {
    const tree = parseJSON(
      JSON.stringify({ items: Array.from({ length: 30 }, (_, index) => index) }),
    );
    expect(itemsForNode(tree, "$/items", { start: 10, end: 13 }).map((item) => item.key)).toEqual([
      "10",
      "11",
      "12",
    ]);
    expect(itemsForNode(tree, "$", { start: -5, end: 1 }).map((item) => item.key)).toEqual(["items"]);
    expect(itemsForNode(tree, "$/items", { start: 28, end: 100 }).map((item) => item.id)).toEqual([
      "$/items/28",
      "$/items/29",
    ]);
    expect(itemsForNode(tree, "$/items", { start: 10, end: 5 })).toEqual([]);
    expect(itemsForNode(tree, "$/items/0")).toEqual([]);
    expect(itemsForNode(tree, "$/missing")).toEqual([]);
  });

  test("windows large arrays and loads/clamps column windows", () => {
    const bigArray = Array.from({ length: 1000 }, (_, index) => index);
    const tree = parseJSON(JSON.stringify(bigArray));

    const initial = createColumnState(tree);
    expect(initial.path).toEqual(["$"]);
    expect(initial.entries[0].total).toBe(1000);
    expect(initial.entries[0].offset).toBe(0);
    expect(initial.entries[0].items).toHaveLength(100);
    expect(initial.entries[0].items[0].valueText).toBe("0");
    expect(initial.entries[0].items[99].valueText).toBe("99");

    const sliced = loadColumnWindow(tree, initial, 0, 500);
    expect(sliced.entries[0]).toMatchObject({ total: 1000, offset: 500 });
    expect(sliced.entries[0].items.map((item) => item.key)).toEqual(
      Array.from({ length: 100 }, (_, index) => String(500 + index)),
    );
    // Original state is immutable.
    expect(initial.entries[0].offset).toBe(0);
    expect(initial.entries[0].items).toHaveLength(100);

    // Clamps to the last full window.
    const tail = loadColumnWindow(tree, initial, 0, 950);
    expect(tail.entries[0].offset).toBe(900);
    expect(tail.entries[0].items[0].key).toBe("900");
    expect(tail.entries[0].items[99].key).toBe("999");

    const negative = loadColumnWindow(tree, initial, 0, -50);
    expect(negative.entries[0].offset).toBe(0);
    expect(loadColumnWindow(tree, initial, 0, Number.NaN).entries[0].offset).toBe(0);
    expect(loadColumnWindow(tree, initial, 5, 10)).toBe(initial);
    expect(loadColumnWindow(tree, initial, -1, 10)).toBe(initial);

    // Explicit window sizes apply to the loaded window and subsequent derived states.
    const explicit = loadColumnWindow(tree, initial, 0, 100, 50);
    expect(explicit.entries[0]).toMatchObject({ offset: 100, total: 1000 });
    expect(explicit.entries[0].items).toHaveLength(50);
    expect(explicit.entries[0].items[0].key).toBe("100");

    const custom = createColumnState(tree, { windowSize: 20 });
    expect(custom.entries[0].items).toHaveLength(20);
    const customWindow = loadColumnWindow(tree, custom, 0, 950);
    expect(customWindow.entries[0]).toMatchObject({ offset: 950, total: 1000 });
    expect(customWindow.entries[0].items).toHaveLength(20);
    expect(customWindow.entries[0].items[19].key).toBe("969");
    const customTail = loadColumnWindow(tree, custom, 0, 2000);
    expect(customTail.entries[0].offset).toBe(980);
    expect(customTail.entries[0].items).toHaveLength(20);
    expect(customTail.entries[0].items[19].key).toBe("999");

    // Small collections build all children unless a window is requested.
    const small = parseJSON(JSON.stringify(Array.from({ length: 10 }, (_, index) => index)));
    const smallState = createColumnState(small);
    expect(smallState.entries[0].items).toHaveLength(10);
    const smallWindowed = createColumnState(small, { windowSize: 4 });
    expect(smallWindowed.entries[0]).toMatchObject({ offset: 0, total: 10 });
    expect(smallWindowed.entries[0].items).toHaveLength(4);
    const smallSliced = loadColumnWindow(small, smallState, 0, 8);
    expect(smallSliced.entries[0].offset).toBe(0);
    expect(smallSliced.entries[0].items).toHaveLength(10);
    expect(loadColumnWindow(small, smallState, 0, 8, 4).entries[0]).toMatchObject({
      offset: 6,
      total: 10,
    });
  });

  test("builds breadcrumbs from root to selected leaf or deepest open container", () => {
    const tree = parseJSON(sample);
    let state = createColumnState(tree);
    expect(columnBreadcrumb(tree, state)).toEqual([{ id: "$", label: "$", key: "$" }]);

    state = selectColumnItem(tree, state, "$/nested");
    state = selectColumnItem(tree, state, "$/nested/a~1b");
    state = selectColumnItem(tree, state, "$/nested/a~1b/1");
    state = selectColumnItem(tree, state, "$/nested/a~1b/1/x");
    expect(columnBreadcrumb(tree, state)).toEqual([
      { id: "$", label: "$", key: "$" },
      { id: "$/nested", label: "nested", key: "nested" },
      { id: "$/nested/a~1b", label: "a/b", key: "a/b" },
      { id: "$/nested/a~1b/1", label: "[1]", key: "1" },
      { id: "$/nested/a~1b/1/x", label: "x", key: "x" },
    ]);

    // Without a selected id, use the deepest existing open container.
    const restored = restoreColumnState(tree, ["$", "$/nested", "$/nested/a~1b"]);
    expect(restored.selectedId).toBeUndefined();
    expect(columnBreadcrumb(tree, restored)).toEqual([
      { id: "$", label: "$", key: "$" },
      { id: "$/nested", label: "nested", key: "nested" },
      { id: "$/nested/a~1b", label: "a/b", key: "a/b" },
    ]);

    // Missing path entries are skipped when resolving breadcrumbs.
    const broken = { ...restored, path: ["$", "$/missing", "$/nested"], selectedId: "$/missing" };
    expect(columnBreadcrumb(tree, broken)).toEqual([
      { id: "$", label: "$", key: "$" },
      { id: "$/nested", label: "nested", key: "nested" },
    ]);
  });

  test("restores saved paths and tolerates missing or disconnected ids", () => {
    const tree = parseJSON(sample);
    const deepPath = ["$", "$/nested", "$/nested/a~1b", "$/nested/a~1b/1"];
    const restored = restoreColumnState(tree, deepPath);
    expect(restored.path).toEqual(deepPath);
    expect(restored.entries.map((entry) => entry.nodeId)).toEqual(deepPath);
    expect(restored.entries.map((entry) => entry.label)).toEqual(["$", "nested", "a/b", "[1]"]);
    expect(restored.entries[3].items.map((item) => item.key)).toEqual(["x"]);
    expect(restored.selectedId).toBeUndefined();

    // A trailing leaf becomes selectedId rather than an open column.
    const withLeaf = restoreColumnState(tree, [...deepPath, "$/nested/a~1b/1/x"]);
    expect(withLeaf.path).toEqual(deepPath);
    expect(withLeaf.selectedId).toBe("$/nested/a~1b/1/x");
    expect(withLeaf.entries).toHaveLength(4);

    // Missing id truncates at the last valid column.
    const missing = restoreColumnState(tree, ["$", "$/nested", "$/missing", "$/nested/a~1b"]);
    expect(missing.path).toEqual(["$", "$/nested"]);
    expect(missing.entries).toHaveLength(2);
    expect(missing.selectedId).toBeUndefined();

    // Disconnected / out-of-order ids truncate at the break.
    const jump = restoreColumnState(tree, ["$", "$/nested/a~1b"]);
    expect(jump.path).toEqual(["$"]);
    expect(jump.entries).toHaveLength(1);

    // Paths not anchored at the root fall back to a valid root state.
    const wrongRoot = restoreColumnState(tree, ["$/nested", "$/nested/a~1b"]);
    expect(wrongRoot.path).toEqual(["$"]);
    expect(wrongRoot.entries).toHaveLength(1);

    expect(restoreColumnState(tree, [])).toEqual(createColumnState(tree));
    expect(restoreColumnState(parseJSON('"x"'), ["$", "$/a"])).toEqual({
      path: [],
      entries: [],
      selectedId: "$",
    });

    // Window size option applies when restoring large containers.
    const big = parseJSON(JSON.stringify(Array.from({ length: 1000 }, (_, index) => index)));
    const windowed = restoreColumnState(big, ["$"], 25);
    expect(windowed.entries[0]).toMatchObject({ total: 1000, offset: 0 });
    expect(windowed.entries[0].items).toHaveLength(25);
  });

  test("copies exact values and pretty-prints containers", () => {
    const tree = parseJSON(sample);

    expect(columnItemValueText(tree, "$/name")).toBe("json4u");
    expect(columnItemValueText(tree, "$/escaped~0key")).toBe("line\nbreak");
    expect(columnItemValueText(tree, "$/count")).toBe("3");
    expect(columnItemValueText(tree, "$/active")).toBe("true");
    expect(columnItemValueText(tree, "$/nothing")).toBe("null");
    expect(columnItemValueText(tree, "$/rawNumber")).toBe("1.00e0");
    expect(columnItemValueText(tree, "$/nested/a~1b")).toBe(
      JSON.stringify([10, { x: "y" }], null, 2),
    );
    expect(columnItemValueText(tree, "$/nested")).toBe(
      JSON.stringify(tree.toJSON(tree.node("$/nested")), null, 2),
    );
    expect(columnItemValueText(tree, "$/missing")).toBe("");

    const state = createColumnState(tree);
    const item = state.entries[0].items[0];
    expect(copyPayload(item)).toEqual({ value: "json4u", path: "/name" });
    expect(item.searchText).toContain("json4u");
    expect(item.searchText).toContain("/name");
  });
});
