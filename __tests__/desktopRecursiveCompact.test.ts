import {
  COMPACT_ROOT_PATH,
  DEFAULT_COMPACT_OPTIONS,
  MAX_COMPACT_DEPTH,
  compactRecursive,
  compactStructuredText,
} from "../desktop/lib/recursiveCompact";

describe("recursiveCompact", () => {
  test("exports deterministic defaults", () => {
    expect(DEFAULT_COMPACT_OPTIONS).toEqual({
      removeEmpty: true,
      unwrapSingleKey: true,
      unwrapSingleItemArray: true,
      dropNull: false,
      preserveKeys: [],
    });
    expect(COMPACT_ROOT_PATH).toBe("$");
  });

  test("compacts nested empty wrappers and single-item arrays by default", () => {
    const input = {
      a: {},
      b: [],
      c: { d: { e: 1 } },
      f: [42],
      g: "x",
    };
    const snapshot = JSON.parse(JSON.stringify(input));

    const result = compactRecursive(input);

    expect(result.changed).toBe(true);
    expect(result.value).toEqual({ c: 1, f: 42, g: "x" });
    expect(Object.keys(result.value as Record<string, unknown>)).toEqual(["c", "f", "g"]);
    // Input is never mutated.
    expect(input).toEqual(snapshot);

    const kinds = result.changes.map((change) => `${change.path}:${change.kind}`);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "$.a:empty-object",
        "$.b:empty-array",
        "$.c.d:unwrapped-key",
        "$.c:unwrapped-key",
        "$.f:unwrapped-array",
      ])
    );
    const emptyObject = result.changes.find((change) => change.path === "$.a");
    expect(emptyObject).toEqual({
      path: "$.a",
      kind: "empty-object",
      before: "{}",
      after: "(removed)",
    });
    const arrayUnwrap = result.changes.find((change) => change.path === "$.f");
    expect(arrayUnwrap).toEqual({
      path: "$.f",
      kind: "unwrapped-array",
      before: "[42]",
      after: "42",
    });
  });

  test("all options disabled returns an equal deep clone with no changes", () => {
    const input = {
      emptyObj: {},
      emptyArr: [],
      nullValue: null,
      wrapper: { only: [{ deep: { x: 1 } }] },
    };
    const result = compactRecursive(input, {
      removeEmpty: false,
      unwrapSingleKey: false,
      unwrapSingleItemArray: false,
      dropNull: false,
    });
    expect(result.changed).toBe(false);
    expect(result.changes).toEqual([]);
    expect(result.value).toEqual(input);
    expect(result.value).not.toBe(input);
    expect((result.value as typeof input).wrapper).not.toBe(input.wrapper);
    expect(input.emptyObj).toEqual({});
  });

  test("each option can disable its behavior independently", () => {
    expect(compactRecursive({ a: {}, b: 1 }, { removeEmpty: false }).value).toEqual({
      a: {},
      b: 1,
    });
    expect(compactRecursive({ wrapper: { x: 1 }, other: 2 }, { unwrapSingleKey: false }).value).toEqual({
      wrapper: { x: 1 },
      other: 2,
    });
    expect(compactRecursive({ arr: [7], other: 2 }, { unwrapSingleItemArray: false }).value).toEqual({
      arr: [7],
      other: 2,
    });
  });

  test("dropNull removes nulls from objects and arrays with original paths", () => {
    const input = {
      a: null,
      b: [null, 1, { c: null, d: 2 }],
      e: { f: null },
      keep: true,
    };
    const result = compactRecursive(input, {
      removeEmpty: false,
      unwrapSingleKey: false,
      unwrapSingleItemArray: false,
      dropNull: true,
    });
    expect(result.value).toEqual({
      b: [1, { d: 2 }],
      e: {},
      keep: true,
    });
    expect(result.changes.map((change) => [change.path, change.kind])).toEqual([
      ["$.a", "dropped-null"],
      ["$.b[0]", "dropped-null"],
      ["$.b[2].c", "dropped-null"],
      ["$.e.f", "dropped-null"],
    ]);
    for (const change of result.changes) {
      expect(change.before).toBe("null");
      expect(change.after).toBe("(removed)");
    }
  });

  test("dropNull combined with defaults recursively removes emptied containers and unwraps the root", () => {
    const result = compactRecursive(
      { a: null, nested: { only: null }, other: 1 },
      { dropNull: true }
    );
    // Root keeps single-key unwrapping: only `other` survives, so the root unwraps to 1.
    expect(result.value).toBe(1);
    expect(result.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$.a:dropped-null",
      "$.nested.only:dropped-null",
      "$.nested:empty-object",
      "$:unwrapped-key",
    ]);
  });

  test("preserveKeys keeps keys, empty values and wrappers but compacts descendants", () => {
    const result = compactRecursive(
      { keepEmpty: {}, dropEmpty: {}, keepNull: null, wrapper: { inner: 1 } },
      {
        dropNull: true,
        preserveKeys: ["keepEmpty", "keepNull", "wrapper"],
      }
    );
    expect(result.value).toEqual({
      keepEmpty: {},
      keepNull: null,
      wrapper: 1,
    });
    // `wrapper` stays even though its inner single-key object was unwrapped.
    expect(result.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$.dropEmpty:empty-object",
      "$.wrapper:unwrapped-key",
    ]);

    const nested = compactRecursive(
      { keep: { inner: {} } },
      { preserveKeys: ["keep"] }
    );
    expect(nested.value).toEqual({ keep: {} });
    expect(nested.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$.keep.inner:empty-object",
    ]);
  });

  test("compacts arrays of objects and preserves key order", () => {
    const input = {
      items: [
        { id: { value: 1 } },
        { empty: {}, z: 2, a: null },
      ],
      total: 2,
    };
    const result = compactRecursive(input, { dropNull: true });
    expect(result.value).toEqual({ items: [1, 2], total: 2 });
    expect(Object.keys(result.value as Record<string, unknown>)).toEqual(["items", "total"]);
    expect(result.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$.items[0].id:unwrapped-key",
      "$.items[0]:unwrapped-key",
      "$.items[1].empty:empty-object",
      "$.items[1].a:dropped-null",
      "$.items[1]:unwrapped-key",
    ]);
  });

  test("uses safe paths for keys with dots, spaces, quotes and leading digits", () => {
    const input = {
      "a.b": { "x y": {}, 'k"q': [], keep: 1 },
      "0start": [null, 2],
      normal: {},
      $ok: 1,
    };
    const result = compactRecursive(input, {
      unwrapSingleKey: false,
      unwrapSingleItemArray: false,
      dropNull: true,
    });
    expect(result.value).toEqual({
      "a.b": { keep: 1 },
      "0start": [2],
      $ok: 1,
    });
    expect(result.changes.map((change) => change.path)).toEqual([
      '$["a.b"]["x y"]',
      '$["a.b"]["k\\"q"]',
      '$["0start"][0]',
      "$.normal",
    ]);
  });

  test("root handling: empty containers, emptied root and root unwrapping", () => {
    const emptyObject = compactRecursive({});
    expect(emptyObject).toEqual({ value: {}, changes: [], changed: false });
    const emptyArray = compactRecursive([]);
    expect(emptyArray).toEqual({ value: [], changes: [], changed: false });

    const emptied = compactRecursive({ a: {} });
    expect(emptied.value).toEqual({});
    expect(emptied.changed).toBe(true);
    expect(emptied.changes).toEqual([
      { path: "$.a", kind: "empty-object", before: "{}", after: "(removed)" },
    ]);

    const emptiedByNull = compactRecursive({ only: null }, { dropNull: true });
    expect(emptiedByNull.value).toEqual({});
    expect(emptiedByNull.changes).toEqual([
      { path: "$.only", kind: "dropped-null", before: "null", after: "(removed)" },
    ]);

    const emptiedArray = compactRecursive([null, {}], { dropNull: true });
    expect(emptiedArray.value).toEqual([]);
    expect(emptiedArray.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$[0]:dropped-null",
      "$[1]:empty-object",
    ]);

    const rootNull = compactRecursive(null, { dropNull: true });
    expect(rootNull).toEqual({ value: null, changes: [], changed: false });

    const unwrappedRoot = compactRecursive({ only: { x: 1 } });
    expect(unwrappedRoot.value).toBe(1);
    expect(unwrappedRoot.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$.only:unwrapped-key",
      "$:unwrapped-key",
    ]);

    const unwrappedRootArray = compactRecursive([{ x: 1 }], { unwrapSingleKey: false });
    expect(unwrappedRootArray.value).toEqual({ x: 1 });
    expect(unwrappedRootArray.changes.map((change) => `${change.path}:${change.kind}`)).toEqual([
      "$:unwrapped-array",
    ]);
  });

  test("handles deep nesting and enforces the depth guard", () => {
    let deep: unknown = "leaf";
    for (let i = 99; i >= 0; i--) {
      deep = { [`k${i}`]: deep };
    }
    const result = compactRecursive(deep);
    expect(result.value).toBe("leaf");
    expect(result.changes).toHaveLength(100);
    expect(result.changes[result.changes.length - 1].path).toBe("$");

    let tooDeep: unknown = "x";
    for (let i = 0; i < MAX_COMPACT_DEPTH + 3; i++) {
      tooDeep = [tooDeep];
    }
    expect(() => compactRecursive(tooDeep)).toThrow(RangeError);
    expect(() => compactRecursive(tooDeep)).toThrow(/Maximum compact depth/);

    const text = JSON.stringify(tooDeep);
    const guarded = compactStructuredText(text);
    expect(guarded.ok).toBe(false);
    expect(guarded.text).toBe(text);
    expect(guarded.changes).toEqual([]);
    expect(guarded.changed).toBe(false);
    expect(guarded.diagnostics).toHaveLength(1);
    expect(guarded.diagnostics[0].message).toMatch(/Maximum compact depth/);
  });

  test("guards against circular references without mutating input", () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(() => compactRecursive(circular)).toThrow(TypeError);
    expect(() => compactRecursive(circular)).toThrow(/circular/i);
    expect(circular.a).toBe(1);
    expect(circular.self).toBe(circular);

    const shared = { x: 1 };
    const dag = { left: shared, right: shared };
    const result = compactRecursive(dag, { unwrapSingleKey: false });
    expect(result.value).toEqual({ left: { x: 1 }, right: { x: 1 } });
  });
});

describe("compactStructuredText", () => {
  test("compacts valid JSON and returns formatted text, value and changed paths", () => {
    const input = JSON.stringify(
      {
        a: { x: 1, y: 2 },
        b: [1, 2],
        empty: {},
      },
      null,
      2
    );
    const result = compactStructuredText(input);

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.value).toEqual({ a: { x: 1, y: 2 }, b: [1, 2] });
    expect(result.changes).toEqual([
      { path: "$.empty", kind: "empty-object", before: "{}", after: "(removed)" },
    ]);
    expect(result.changedPaths).toEqual(["$.empty"]);
    expect(JSON.parse(result.text)).toEqual(result.value);
    expect(result.text).toBe(JSON.stringify({ a: { x: 1, y: 2 }, b: [1, 2] }, null, 2));
  });

  test("supports custom indent including minified output", () => {
    const input = '{"wrapper":{"x":1,"y":2},"other":3}';
    const indent4 = compactStructuredText(input, { indent: 4 });
    expect(indent4.ok).toBe(true);
    expect(indent4.text).toBe(
      JSON.stringify({ wrapper: { x: 1, y: 2 }, other: 3 }, null, 4)
    );

    const minified = compactStructuredText(input, { indent: 0 });
    expect(minified.ok).toBe(true);
    expect(minified.text).toBe('{"wrapper":{"x":1,"y":2},"other":3}');

    const defaultIndent = compactStructuredText(input);
    expect(defaultIndent.ok).toBe(true);
    expect(defaultIndent.text).toContain('\n  "wrapper"');
  });

  test("reports unchanged structure for already-compacted JSON (formatting still normalized)", () => {
    const minified = '{"a":{"x":1,"y":2},"b":[1,2]}';
    const result = compactStructuredText(minified);
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.changes).toEqual([]);
    expect(result.changedPaths).toEqual([]);
    expect(result.text).toBe(JSON.stringify({ a: { x: 1, y: 2 }, b: [1, 2] }, null, 2));
  });

  test("handles an empty root deterministically", () => {
    const obj = compactStructuredText("{}");
    expect(obj).toEqual({
      ok: true,
      text: "{}",
      value: {},
      changes: [],
      changed: false,
      changedPaths: [],
      diagnostics: [],
    });
    const arr = compactStructuredText("[]");
    expect(arr.ok).toBe(true);
    expect(arr.text).toBe("[]");
    expect(arr.value).toEqual([]);

    const emptied = compactStructuredText('{"a": {}}');
    expect(emptied.ok).toBe(true);
    expect(emptied.value).toEqual({});
    expect(emptied.text).toBe("{}");
    expect(emptied.changed).toBe(true);
    expect(emptied.changes[0].path).toBe("$.a");
  });

  test("accepts a UTF-8 BOM and valid root scalars", () => {
    const bom = compactStructuredText('\uFEFF{"a":{},"b":1,"c":2}');
    expect(bom.ok).toBe(true);
    expect(bom.value).toEqual({ b: 1, c: 2 });

    const scalar = compactStructuredText("42");
    expect(scalar.ok).toBe(true);
    expect(scalar.text).toBe("42");
    expect(scalar.value).toBe(42);
    expect(scalar.changed).toBe(false);
  });

  test("returns line/column diagnostics for invalid JSON without throwing", () => {
    const invalid = '{\n  "a": bad\n}';
    const result = compactStructuredText(invalid);
    expect(result.ok).toBe(false);
    expect(result.text).toBe(invalid);
    expect(result.value).toBeUndefined();
    expect(result.changes).toEqual([]);
    expect(result.changed).toBe(false);
    expect(result.changedPaths).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0];
    expect(diagnostic.severity).toBe("error");
    expect(diagnostic.line).toBe(2);
    expect(diagnostic.column).toBe(8);
    expect(diagnostic.offset).toBe(9);
    expect(diagnostic.message).toMatch(/Invalid JSON at line 2, column 8/);

    const trailing = compactStructuredText('{"a": 1} trailing');
    expect(trailing.ok).toBe(false);
    expect(trailing.diagnostics[0].line).toBe(1);
    expect(trailing.diagnostics[0].column).toBe(10);

    const empty = compactStructuredText("");
    expect(empty.ok).toBe(false);
    expect(empty.text).toBe("");
    expect(empty.diagnostics).toHaveLength(1);
    expect(empty.diagnostics[0].line).toBe(1);
    expect(empty.diagnostics[0].column).toBe(1);

    const comment = compactStructuredText('{"a": 1 // nope\n}');
    expect(comment.ok).toBe(false);
    expect(comment.diagnostics[0].severity).toBe("error");
  });

  test("is idempotent", () => {
    const input = JSON.stringify(
      {
        users: [{ profile: { name: "Ada" } }, { profile: { name: "Bob" } }],
        empty: {},
        meta: { tags: ["dev"], unused: [] },
        nullable: null,
      },
      null,
      2
    );
    const first = compactStructuredText(input, { dropNull: true });
    expect(first.ok).toBe(true);
    expect(first.changed).toBe(true);

    const second = compactStructuredText(first.text, { dropNull: true });
    expect(second.ok).toBe(true);
    expect(second.changed).toBe(false);
    expect(second.changes).toEqual([]);
    expect(second.text).toBe(first.text);
    expect(second.value).toEqual(first.value);

    const again = compactRecursive(first.value, { dropNull: true });
    expect(again.changed).toBe(false);
    expect(again.changes).toEqual([]);
    expect(again.value).toEqual(first.value);
  });
});
