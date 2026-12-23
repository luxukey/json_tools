import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import StreamingStructureView from "../desktop/StreamingStructureView";
import LargeFilePreview from "../desktop/LargeFilePreview";
import {
  createStreamingStructureParser,
  summarizeStructureChildren,
  type StreamingStructureSnapshot,
  type StructureNode,
} from "../desktop/lib/streamingStructure";
import {
  buildStreamingGraph,
  reconcileStreamingNodes,
  OVERFLOW_NODE_ID,
  type StreamingGraphNode,
} from "../desktop/lib/streamingGraph";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

interface ReferenceStats {
  nodes: number;
  objects: number;
  arrays: number;
  strings: number;
  numbers: number;
  booleans: number;
  nulls: number;
  keys: number;
  maxDepth: number;
}

function referenceStats(value: unknown): ReferenceStats {
  const stats: ReferenceStats = {
    nodes: 0,
    objects: 0,
    arrays: 0,
    strings: 0,
    numbers: 0,
    booleans: 0,
    nulls: 0,
    keys: 0,
    maxDepth: 0,
  };
  const walk = (v: unknown, depth: number): void => {
    stats.nodes += 1;
    if (depth > stats.maxDepth) stats.maxDepth = depth;
    if (Array.isArray(v)) {
      stats.arrays += 1;
      for (const item of v) walk(item, depth + 1);
    } else if (v !== null && typeof v === "object") {
      stats.objects += 1;
      const keys = Object.keys(v as Record<string, unknown>);
      stats.keys += keys.length;
      for (const key of keys) walk((v as Record<string, unknown>)[key], depth + 1);
    } else if (typeof v === "string") stats.strings += 1;
    else if (typeof v === "number") stats.numbers += 1;
    else if (typeof v === "boolean") stats.booleans += 1;
    else stats.nulls += 1;
  };
  walk(value, 0);
  return stats;
}

function statsOnly(snapshot: StreamingStructureSnapshot): ReferenceStats {
  const { nodes, objects, arrays, strings, numbers, booleans, nulls, keys, maxDepth } = snapshot.stats;
  return { nodes, objects, arrays, strings, numbers, booleans, nulls, keys, maxDepth };
}

function feedChunks(text: string, chunkSize: number, options: Parameters<typeof createStreamingStructureParser>[0] = {}) {
  const parser = createStreamingStructureParser({ mode: "json", ...options });
  for (let i = 0; i < text.length; i += chunkSize) parser.push(text.slice(i, i + chunkSize));
  return parser.finish();
}

function deterministicChunks(text: string, seed = 123456789): string[] {
  const chunks: string[] = [];
  let state = seed >>> 0;
  let index = 0;
  while (index < text.length) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const size = 1 + (state % 11);
    chunks.push(text.slice(index, index + size));
    index += size;
  }
  return chunks;
}

const SAMPLE_OBJECT = {
  name: "JSON4U \u6d4b\u8bd5 \ud83d\ude00",
  braces: "a {b} [c] \"quoted\" \\ backslash / slash \n newline \t tab",
  unicode: "\u00e9\u4e2d\u6587\ud83d\udd25",
  empty: "",
  negative: -123.45e+6,
  small: 0.0001,
  zero: 0,
  truthy: true,
  falsy: false,
  nothing: null,
  nested: {
    list: [1, "two", { three: [3, [4, [5]]], flag: false }, null, [], {}],
    deep: { a: { b: { c: { d: [10, 20, 30] } } } },
  },
  big: 9007199254740991,
};

const SAMPLE_JSON = JSON.stringify(SAMPLE_OBJECT, null, 2);

describe("streamingStructure chunk splitting", () => {
  it("produces identical stats/structure for every small chunk size and random splits", () => {
    const parsed = JSON.parse(SAMPLE_JSON);
    const expected = referenceStats(parsed);
    const utf8Bytes = new TextEncoder().encode(SAMPLE_JSON).length;
    const referenceKeys = Object.keys(parsed);

    for (let size = 1; size <= 9; size += 1) {
      const snap = feedChunks(SAMPLE_JSON, size, { maxDepth: 16, maxObjectKeys: 64 });
      expect(snap.error).toBeNull();
      expect(snap.done).toBe(true);
      expect(snap.version).toBeGreaterThan(0);
      expect(statsOnly(snap)).toEqual(expected);
      expect(snap.bytesConsumed).toBe(utf8Bytes);
      expect(snap.charsConsumed).toBe(SAMPLE_JSON.length);
      expect(snap.lines).toBe(SAMPLE_JSON.split("\n").length);
      expect(snap.root?.kind).toBe("object");
      expect(snap.root?.key).toBeNull();
      expect(snap.root?.children.map((child) => child.key)).toEqual(referenceKeys);
      expect(snap.root?.childCount).toBe(referenceKeys.length);
      expect(snap.root?.omittedChildren).toBe(0);
      expect(snap.truncated).toBe(false);
      const unicodeNode = snap.root?.children.find((child) => child.key === "unicode");
      expect(unicodeNode?.valuePreview).toBe("\u00e9\u4e2d\u6587\ud83d\udd25");
      const bracesNode = snap.root?.children.find((child) => child.key === "braces");
      expect(bracesNode?.valuePreview).toContain("{b} [c]");
      expect(snap.sampleTail.length).toBeLessThanOrEqual(160);
    }

    // Deterministic random splits across shared Unicode grapheme / escape boundaries.
    for (let seed = 1; seed <= 12; seed += 1) {
      const parser = createStreamingStructureParser({ mode: "json", maxDepth: 16, maxObjectKeys: 64 });
      for (const chunk of deterministicChunks(SAMPLE_JSON, seed * 7919)) parser.push(chunk);
      const snap = parser.finish();
      expect(snap.error).toBeNull();
      expect(statsOnly(snap)).toEqual(expected);
      expect(snap.bytesConsumed).toBe(utf8Bytes);
      expect(snap.root?.children.map((child) => child.key)).toEqual(referenceKeys);
    }
  });

  it("handles unicode escapes and surrogate pairs split across every boundary", () => {
    const json = '["\\u00e9\\u4e2d\\ud83d\\ude00", "\\ud83d\\ude80", "\\\\", "\\""]';
    const expected = referenceStats(JSON.parse(json));
    for (let size = 1; size <= json.length; size += 1) {
      const snap = feedChunks(json, size);
      expect(snap.error).toBeNull();
      expect(statsOnly(snap)).toEqual(expected);
      const values = snap.root?.children.map((child) => child.valuePreview);
      expect(values).toEqual(["\u00e9\u4e2d\ud83d\ude00", "\ud83d\ude80", "\\", '"']);
    }
  });
});

describe("streamingStructure validity and errors", () => {
  it("tolerates partial invalid/incomplete tails until the bad token or finish", () => {
    const parser = createStreamingStructureParser({ mode: "json" });
    parser.push('{"ok": [1, 2, {"na');
    const partial = parser.snapshot();
    expect(partial.done).toBe(false);
    expect(partial.error).toBeNull();
    expect(partial.root?.childCount).toBe(1);
    expect(partial.root?.children[0].kind).toBe("array");
    expect(partial.root?.children[0].childCount).toBe(3);
    parser.push("me");
    parser.push('":"value"}]}');
    const done = parser.finish();
    expect(done.error).toBeNull();
    expect(done.done).toBe(true);
    expect(done.stats.nodes).toBe(6);
  });

  it("reports JSON errors with line/column and does not hang on invalid input", () => {
    const cases: Array<{ input: string; line: number; column: number; match: RegExp }> = [
      { input: '{"a": }', line: 1, column: 7, match: /Unexpected token/ },
      { input: '{\n  "a": 1,\n  "b": [1, 2,]\n}', line: 3, column: 14, match: /trailing comma/i },
      { input: '{"a": "unterminated', line: 1, column: 20, match: /Unexpected end/ },
      { input: '{"a": "bad \\x escape"}', line: 1, column: 13, match: /Invalid escape/ },
      { input: '{"a": tru}', line: 1, column: 10, match: /literal|Unexpected/i },
      { input: '{"a": 01}', line: 1, column: 8, match: /leading zero/i },
      { input: '{"a": 1} trailing', line: 1, column: 10, match: /after JSON/i },
      { input: '{"a": 1}\n', line: 1, column: 1, match: /never/ },
    ];
    for (const testCase of cases.slice(0, -1)) {
      const parser = createStreamingStructureParser({ mode: "json" });
      for (let i = 0; i < testCase.input.length; i += 3) parser.push(testCase.input.slice(i, i + 3));
      const snap = parser.finish();
      expect(snap.error, testCase.input).not.toBeNull();
      expect(snap.error?.message, testCase.input).toMatch(testCase.match);
      expect(snap.error?.fatal).toBe(true);
      expect(snap.error?.line, testCase.input).toBe(testCase.line);
      expect(snap.error?.column, testCase.input).toBe(testCase.column);
      expect(snap.done).toBe(true);
      // Subsequent pushes are consumed for byte accounting but do not revive parsing.
      parser.push("more");
      expect(parser.snapshot().error?.message).toBe(snap.error?.message);
    }

    // Missing closing braces at EOF.
    const empty = createStreamingStructureParser({ mode: "json" });
    const emptySnap = empty.finish();
    expect(emptySnap.error?.message).toMatch(/Unexpected end/);
    expect(emptySnap.error?.line).toBe(1);
    expect(emptySnap.error?.column).toBe(1);

    const truncated = createStreamingStructureParser({ mode: "json" });
    truncated.push('{\n  "a": 1');
    const truncatedSnap = truncated.finish();
    expect(truncatedSnap.error?.message).toMatch(/Unexpected end/);
    expect(truncatedSnap.error?.line).toBe(2);
  });

  it("tracks scalar roots and numbers split at every char", () => {
    for (const [text, kind, preview] of [
      ["-0.5e-10", "number", "-0.5e-10"],
      ["true", "boolean", "true"],
      ["false", "boolean", "false"],
      ["null", "null", "null"],
      ['"hello"', "string", "hello"],
    ] as const) {
      const snap = feedChunks(text, 1);
      expect(snap.error).toBeNull();
      expect(snap.root?.kind).toBe(kind);
      expect(snap.root?.valuePreview).toBe(preview);
      expect(snap.stats.maxDepth).toBe(0);
      expect(snap.stats.nodes).toBe(1);
    }
  });

  it("counts UTF-8 bytes consistently across lone surrogate chunk boundaries", () => {
    const parser = createStreamingStructureParser({ mode: "json" });
    parser.push('["');
    parser.push("\ud83d");
    const midpoint = parser.snapshot();
    const lone = createStreamingStructureParser({ mode: "json" });
    lone.push('["abc');
    lone.push("\ud83d");
    lone.push('"]');
    const snap = lone.finish();
    expect(snap.error).toBeNull();
    expect(midpoint.charsConsumed).toBe(3);
    expect(snap.bytesConsumed).toBe(new TextEncoder().encode('["abc\ud83d"]').length);
    expect(snap.root?.children[0].valuePreview).toBe("abc\ud83d");
  });
});

describe("streamingStructure bounded memory and performance", () => {
  it("parses a 150k-element generated array quickly with a bounded sampled tree", () => {
    const count = 150_000;
    const parts: string[] = new Array(count);
    for (let i = 0; i < count; i += 1) parts[i] = String(i);
    const json = `[${parts.join(",")}]`;

    const started = performance.now();
    const parser = createStreamingStructureParser({ mode: "json", maxNodes: 200 });
    for (let i = 0; i < json.length; i += 65536) parser.push(json.slice(i, i + 65536));
    const snap = parser.finish();
    const elapsed = performance.now() - started;

    expect(snap.error).toBeNull();
    expect(snap.done).toBe(true);
    expect(snap.stats.nodes).toBe(count + 1);
    expect(snap.stats.arrays).toBe(1);
    expect(snap.stats.numbers).toBe(count);
    expect(snap.stats.maxDepth).toBe(1);
    expect(snap.truncated).toBe(true);
    const root = snap.root as StructureNode;
    expect(root.childCount).toBe(count);
    expect(root.children.length).toBe(8);
    expect(root.children.map((child) => child.index)).toEqual([0, 1, 2, 3, count - 4, count - 3, count - 2, count - 1]);
    expect(root.children[0].id).toBe("$[0]");
    expect(root.children[7].id).toBe(`$[${count - 1}]`);
    expect(root.children[7].valuePreview).toBe(String(count - 1));
    expect(root.omittedChildren).toBe(count - 8);
    expect(root.omittedAfter).toBe(4);
    expect(root.sampled).toBe(true);
    expect(snap.stats.storedNodes).toBeLessThanOrEqual(200);
    expect(countTreeNodes(root)).toBeLessThanOrEqual(200);
    expect(elapsed).toBeLessThan(2500);
  });

  it("keeps snapshot memory bounded for a huge repeated string and enforces maxNodes", () => {
    const bigString = "x".repeat(2_000_000);
    const parser = createStreamingStructureParser({ mode: "json", maxScalarPreview: 40 });
    parser.push('{"blob":"');
    for (let i = 0; i < bigString.length; i += 32768) parser.push(bigString.slice(i, i + 32768));
    parser.push('"}');
    const snap = parser.finish();
    expect(snap.error).toBeNull();
    expect(snap.stats.nodes).toBe(2);
    expect(snap.stats.keys).toBe(1);
    expect(snap.root?.children[0].valuePreview).toBe(`${"x".repeat(40)}…`);
    expect(snap.bytesConsumed).toBe(bigString.length + 11);

    const manyKeys = `{${Array.from({ length: 40 }, (_, i) => `"k${i}":${i}`).join(",")}}`;
    const bounded = feedChunks(manyKeys, 7, { maxNodes: 10, maxDepth: 1 });
    expect(bounded.error).toBeNull();
    expect(countTreeNodes(bounded.root)).toBeLessThanOrEqual(10);
    expect(bounded.truncated).toBe(true);
    expect(bounded.root?.childCount).toBe(40);
    const summary = summarizeStructureChildren(bounded.root as StructureNode);
    expect(summary.total).toBe(40);
    expect(summary.stored).toBe(9);
    expect(summary.omitted).toBe(31);
    expect(summary.kinds.number).toBe(9);
  });

  it("emits growing incremental snapshots and immutable versions", () => {
    const chunks = ['{"meta":{"nb', 'ame":"x"},"items":[{"id":1', '},{"id":2},{"id":3}]}'];
    const parser = createStreamingStructureParser({ mode: "json", expectedBytes: chunks.join("").length });
    const snapshots: StreamingStructureSnapshot[] = [];
    parser.push(chunks[0]);
    const first = parser.snapshot();
    snapshots.push(first);
    parser.push(chunks[1]);
    const second = parser.snapshot();
    snapshots.push(second);
    parser.push(chunks[2]);
    const third = parser.finish();
    snapshots.push(third);

    expect(first.done).toBe(false);
    expect(first.version).toBeLessThan(second.version);
    expect(second.version).toBeLessThan(third.version);
    expect(first.root?.kind).toBe("object");
    expect(first.stats.nodes).toBeLessThan(second.stats.nodes);
    expect(second.stats.nodes).toBeLessThan(third.stats.nodes);
    expect(first.stats.keys).toBeLessThan(second.stats.keys);
    expect(first.bytesConsumed).toBeLessThan(second.bytesConsumed);
    expect(first.progress ?? 0).toBeLessThanOrEqual(1);
    expect(third.done).toBe(true);
    expect(third.progress).toBe(1);
    expect(third.stats.objects).toBe(5);
    expect(third.stats.arrays).toBe(1);
    expect(third.stats.numbers).toBe(3);
    expect(third.stats.strings).toBe(1);
    expect(third.stats.keys).toBe(6);
    expect(third.stats.maxDepth).toBe(3);

    // Earlier snapshots remain unchanged and immutable at the top level.
    expect(first.done).toBe(false);
    expect(first.stats.nodes).toBeLessThan(third.stats.nodes);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.root)).toBe(true);
    expect(parser.getNode("$.items[2].id")?.valuePreview).toBe("3");
    expect(parser.getNode("$.missing")).toBeUndefined();

    // Snapshot cache: repeated snapshot() calls return the same object until push/finish.
    expect(parser.snapshot()).toBe(third);
    parser.dispose();
    expect(parser.snapshot()).toBe(third);
    expect(() => parser.push("x")).toThrow(/disposed/);
  });
});

describe("streamingStructure JSONL mode and auto detection", () => {
  const jsonl = '{"a":1}\n{"b":[2,3]}\n\nnot json\n"str"\r\n';

  it("parses valid JSONL lines, skips blanks, records recoverable invalid lines", () => {
    const parser = createStreamingStructureParser({ mode: "jsonl" });
    for (let i = 0; i < jsonl.length; i += 5) parser.push(jsonl.slice(i, i + 5));
    const snap = parser.finish();
    expect(snap.mode).toBe("jsonl");
    expect(snap.done).toBe(true);
    expect(snap.root).toBeNull();
    expect(snap.jsonl).not.toBeNull();
    expect(snap.jsonl?.totalRecords).toBe(3);
    expect(snap.jsonl?.invalidLines).toBe(1);
    expect(snap.jsonl?.truncated).toBe(false);
    expect(snap.jsonl?.records.map((record) => record.line)).toEqual([1, 2, 5]);
    expect(snap.jsonl?.records.map((record) => record.kind)).toEqual(["object", "object", "string"]);
    expect(snap.jsonl?.records[1].preview).toBe('{"b":[2,3]}');
    expect(snap.error).not.toBeNull();
    expect(snap.error?.fatal).toBe(false);
    expect(snap.error?.line).toBe(4);
    expect(snap.error?.column).toBe(1);
    expect(snap.stats).toMatchObject({
      nodes: 7,
      objects: 2,
      arrays: 1,
      strings: 1,
      numbers: 3,
      keys: 2,
      maxDepth: 2,
      storedNodes: 3,
    });
    expect(snap.jsonl?.records[0]).toMatchObject({ line: 1, charOffset: 0, byteOffset: 0, nodeCount: 2, keys: 1, maxDepth: 1 });
    expect(snap.jsonl?.records[1].charOffset).toBe(jsonl.indexOf('{"b"'));
  });

  it("supports bounded JSONL record summaries and line overflow errors", () => {
    const lines = Array.from({ length: 6 }, (_, i) => `{"i":${i}}`).join("\n");
    const capped = createStreamingStructureParser({ mode: "jsonl", jsonlMaxRecords: 2 });
    capped.push(lines);
    const snap = capped.finish();
    expect(snap.jsonl?.records.length).toBe(2);
    expect(snap.jsonl?.totalRecords).toBe(6);
    expect(snap.jsonl?.truncated).toBe(true);
    expect(snap.truncated).toBe(true);
    expect(snap.stats.nodes).toBe(12);

    const overflow = createStreamingStructureParser({ mode: "jsonl", jsonlMaxLineChars: 256 });
    overflow.push(`{"big":"${"y".repeat(400)}"}\n{"ok":true}\n`);
    const overflowSnap = overflow.finish();
    expect(overflowSnap.jsonl?.invalidLines).toBe(1);
    expect(overflowSnap.jsonl?.totalRecords).toBe(1);
    expect(overflowSnap.error?.message).toMatch(/exceeds/);
    expect(overflowSnap.error?.fatal).toBe(false);
    expect(overflowSnap.error?.line).toBe(1);
    expect(overflowSnap.jsonl?.records[0].line).toBe(2);
  });

  it("auto-detects JSONL, pretty JSON, and minified single-line JSON", () => {
    const jsonlParser = createStreamingStructureParser(); // auto
    jsonlParser.push('{"a":1}\n{"b":2}\n');
    const jsonlMid = jsonlParser.snapshot();
    expect(jsonlMid.mode).toBe("jsonl");
    expect(jsonlMid.jsonl?.totalRecords).toBe(2);
    const jsonlDone = jsonlParser.finish();
    expect(jsonlDone.error).toBeNull();
    expect(jsonlDone.jsonl?.totalRecords).toBe(2);

    const prettyParser = createStreamingStructureParser({ autoDetectLimit: 32 });
    prettyParser.push('{\n  "a": 1,\n  "b": 2\n}');
    const prettyMid = prettyParser.snapshot();
    expect(prettyMid.mode).toBe("json");
    expect(prettyMid.root?.kind).toBe("object");
    const prettyDone = prettyParser.finish();
    expect(prettyDone.error).toBeNull();
    expect(prettyDone.stats.nodes).toBe(3);

    const largeMinified = `{"pad":"${"z".repeat(80)}","n":1}`;
    const minParser = createStreamingStructureParser({ autoDetectLimit: 32 });
    minParser.push(largeMinified.slice(0, 40));
    expect(minParser.snapshot().mode).toBe("json");
    expect(minParser.snapshot().root).not.toBeNull();
    minParser.push(largeMinified.slice(40));
    const minDone = minParser.finish();
    expect(minDone.error).toBeNull();
    expect(minDone.root?.childCount).toBe(2);

    // Tiny single-line JSON stays buffered until finish, then parses as JSON.
    const tiny = createStreamingStructureParser();
    tiny.push('{"x":[1,2]}');
    const tinyMid = tiny.snapshot();
    expect(tinyMid.done).toBe(false);
    expect(tinyMid.charsConsumed).toBe(11);
    const tinyDone = tiny.finish();
    expect(tinyDone.mode).toBe("json");
    expect(tinyDone.error).toBeNull();
    expect(tinyDone.root?.children[0].childCount).toBe(2);
  });
});

function countTreeNodes(root: StructureNode | null | undefined): number {
  if (!root) return 0;
  let total = 1;
  for (const child of root.children) total += countTreeNodes(child);
  return total;
}

function graphSnapshot(snapshot: StreamingStructureSnapshot, language: "en" | "zh" = "en") {
  return buildStreamingGraph(snapshot, { language });
}

describe("streamingGraph", () => {
  const graphJson = JSON.stringify({
    name: "root",
    nested: { list: [1, 2, 3], flag: true },
    items: [{ id: 0 }, { id: 1 }, { id: 2 }],
  });

  it("builds deterministic layouts with valid edges and collapsible expansion", () => {
    const snap = feedChunks(graphJson, 4);
    expect(snap.error).toBeNull();

    const full = graphSnapshot(snap);
    const again = graphSnapshot(snap);
    expect(full).toEqual(again);
    expect(full.nodes.length).toBeGreaterThan(5);
    const nodeIds = new Set(full.nodes.map((node) => node.id));
    expect(nodeIds.has("$")).toBe(true);
    expect(full.edges.length).toBe(full.nodes.length - 1);
    for (const edge of full.edges) {
      expect(nodeIds.has(edge.source)).toBe(true);
      expect(nodeIds.has(edge.target)).toBe(true);
      expect(edge.id).toBe(`${edge.source}->${edge.target}`);
    }
    const root = full.nodes.find((node) => node.id === "$");
    expect(root?.isExpanded).toBe(true);
    expect(root?.label).toBe("$");
    expect(root?.subtitle).toBe("3 keys");
    expect(root?.count).toBe(3);
    expect(root?.x).toBe(full.nodes.find((node) => node.id === "$.name")?.x);
    expect(full.bounds.width).toBeGreaterThan(0);
    expect(full.bounds.height).toBeGreaterThan(root?.y ?? 0);
    // Children sit one layer below their parent.
    const nested = full.nodes.find((node) => node.id === "$.nested");
    const list = full.nodes.find((node) => node.id === "$.nested.list");
    expect((list?.y ?? 0) - (nested?.y ?? 0)).toBe(44 + 56);
    expect(full.hiddenCount).toBe(0);

    const collapsed = buildStreamingGraph(snap, { expandedIds: new Set<string>() });
    expect(collapsed.nodes.map((node) => node.id)).toEqual(["$"]);
    expect(collapsed.edges).toEqual([]);
    expect(collapsed.nodes[0].isExpanded).toBe(false);
    expect(collapsed.hiddenCount).toBe(full.nodes.length - 1);
    expect(collapsed.bounds.height).toBe(28 + 44 + 28);

    // Expanding only the root exposes its direct children and nothing deeper.
    const rootOnly = buildStreamingGraph(snap, { expandedIds: new Set(["$"]) });
    expect(rootOnly.nodes.map((node) => node.id)).toEqual([
      "$",
      "$.name",
      "$.nested",
      "$.items",
    ]);
    expect(rootOnly.nodes.find((node) => node.id === "$.nested")?.isExpanded).toBe(false);
    expect(rootOnly.nodes.find((node) => node.id === "$.nested")?.hasChildren).toBe(true);
    expect(rootOnly.hiddenCount).toBe(full.nodes.length - rootOnly.nodes.length);
    // Layers stay fixed; nodes before any newly revealed subtree keep their x.
    for (const node of rootOnly.nodes) {
      expect(node.y).toBe(full.nodes.find((candidate) => candidate.id === node.id)?.y);
    }
    expect(rootOnly.nodes.find((node) => node.id === "$")?.x).toBe(root?.x);
    expect(rootOnly.nodes.find((node) => node.id === "$.name")?.x).toBe(
      full.nodes.find((node) => node.id === "$.name")?.x,
    );
    expect(rootOnly.nodes.find((node) => node.id === "$.nested")?.x).toBe(
      full.nodes.find((node) => node.id === "$.nested")?.x,
    );

    // Expanding additional nodes adds descendants with valid edges.
    const more = buildStreamingGraph(snap, { expandedIds: new Set(["$", "$.nested"]) });
    expect(more.nodes.length).toBeGreaterThan(rootOnly.nodes.length);
    const moreIds = new Set(more.nodes.map((node) => node.id));
    expect(moreIds.has("$.nested.list")).toBe(true);
    expect(moreIds.has("$.nested.list[0]")).toBe(false); // "list" itself is not expanded
    for (const edge of more.edges) {
      expect(moreIds.has(edge.source)).toBe(true);
      expect(moreIds.has(edge.target)).toBe(true);
    }
  });

  it("emits an omitted-children summary node at the sampled gap", () => {
    const arrayJson = "[1,2,3,4,5,6]";
    const snap = feedChunks(arrayJson, 2, { maxArrayHead: 2, maxArrayTail: 2 });
    expect(snap.root?.children.map((child) => child.index)).toEqual([0, 1, 4, 5]);
    expect(snap.root?.omittedChildren).toBe(2);
    const graph = buildStreamingGraph(snap, { language: "zh" });
    expect(graph.nodes.map((node) => node.id)).toEqual(["$", "$[0]", "$[1]", "$::more", "$[4]", "$[5]"]);
    const more = graph.nodes.find((node) => node.id === "$::more");
    expect(more?.kind).toBe("more");
    expect(more?.label).toBe("还有 2 项");
    expect(more?.count).toBe(2);
    expect(more?.synthetic).toBe(true);
    expect(more?.depth).toBe(1);
    expect(graph.edges.some((edge) => edge.source === "$" && edge.target === "$::more")).toBe(true);
    expect(graph.hiddenCount).toBe(0);
  });

  it("caps very large visible graphs with a bounded overflow summary node", () => {
    const json = JSON.stringify(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`key${i}`, i])));
    // Raise stored object keys to make a wide root, then cap visible nodes tightly.
    const parser = createStreamingStructureParser({ mode: "json", maxObjectKeys: 40 });
    parser.push(json);
    const snap = parser.finish();
    expect(snap.root?.children.length).toBe(30);
    const graph = buildStreamingGraph(snap, { maxVisibleNodes: 8 });
    expect(graph.nodes.length).toBeLessThanOrEqual(8);
    expect(graph.nodes.length).toBe(8);
    const overflow = graph.nodes.find((node) => node.id === OVERFLOW_NODE_ID);
    expect(overflow?.kind).toBe("more");
    expect(overflow?.synthetic).toBe(true);
    expect(overflow?.count).toBe(31 - 7);
    expect(graph.edges.length).toBe(graph.nodes.length - 1);
    const ids = new Set(graph.nodes.map((node) => node.id));
    for (const edge of graph.edges) {
      expect(ids.has(edge.source)).toBe(true);
      expect(ids.has(edge.target)).toBe(true);
    }
    expect(graph.hiddenCount).toBe(31 - 7);

    const zh = buildStreamingGraph(snap, { maxVisibleNodes: 8, language: "zh" });
    expect(zh.nodes.find((node) => node.id === OVERFLOW_NODE_ID)?.label).toMatch(/^还有 \d+ 项$/);

    const single = buildStreamingGraph(snap, { maxVisibleNodes: 1 });
    expect(single.nodes.map((node) => node.id)).toEqual(["$"]);
    expect(single.hiddenCount).toBe(30);

    const empty = buildStreamingGraph(null);
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(empty.bounds.width).toBe(0);
  });

  it("keeps ids/positions stable while counts grow and reconciles in place", () => {
    const snapshots: StreamingStructureSnapshot[] = [];
    const parser = createStreamingStructureParser({ mode: "json" });
    parser.push('{"a":{"x":1,"y":2},"items":[1,2,3');
    snapshots.push(parser.snapshot());
    parser.push(",4,5");
    snapshots.push(parser.snapshot());
    parser.push("]");
    snapshots.push(parser.snapshot());
    parser.push(',"count":1}');
    snapshots.push(parser.finish());
    expect(snapshots[3].error).toBeNull();

    const graphs = snapshots.map((snap) => graphSnapshot(snap));
    const first = graphs[0];
    const second = graphs[1];
    for (const id of ["$", "$.a", "$.a.x", "$.a.y", "$.items", "$.items[0]", "$.items[2]"]) {
      const nodeA = first.nodes.find((node) => node.id === id);
      const nodeB = second.nodes.find((node) => node.id === id);
      expect(nodeA, id).toBeDefined();
      expect(nodeB, id).toBeDefined();
      expect(nodeB?.x).toBe(nodeA?.x);
      expect(nodeB?.y).toBe(nodeA?.y);
    }
    expect(first.nodes.find((node) => node.id === "$.items")?.count).toBe(3);
    expect(second.nodes.find((node) => node.id === "$.items")?.count).toBe(5);
    expect(second.nodes.some((node) => node.id === "$.items[4]")).toBe(true);
    // The final number "count" being parsed does not disturb existing positions.
    const third = graphs[2];
    for (const node of first.nodes) {
      const later = third.nodes.find((candidate) => candidate.id === node.id);
      expect(later?.x).toBe(node.x);
      expect(later?.y).toBe(node.y);
    }

    // Reconcile: stable nodes reuse object references and positions.
    const r1 = reconcileStreamingNodes(null, first);
    expect(r1.changed).toBe(true);
    expect(r1.added.length).toBe(first.nodes.length);
    expect(r1.removed).toEqual([]);

    const r2 = reconcileStreamingNodes(first, second);
    expect(r2.changed).toBe(true);
    expect(r2.added).toContain("$.items[4]");
    expect(r2.updated).toContain("$.items");
    expect(r2.removed).toEqual([]);
    expect(r2.unchanged).toContain("$.a");
    for (const original of first.nodes) {
      const merged = r2.nodes.find((node) => node.id === original.id);
      if (r2.unchanged.includes(original.id)) {
        expect(merged).toBe(original);
        expect(merged?.x).toBe(original.x);
        expect(merged?.y).toBe(original.y);
      } else {
        expect(merged?.x).toBe(original.x);
        expect(merged?.y).toBe(original.y);
      }
    }
    // Unchanged edges keep identity too.
    for (const edge of r2.edges) {
      const previousEdge = first.edges.find((candidate) => candidate.id === edge.id);
      if (previousEdge) expect(edge).toBe(previousEdge);
    }

    // Identical layout reconciles to a no-op with the same array references.
    const stableNext = graphSnapshot(snapshots[3]);
    const r3 = reconcileStreamingNodes(second, stableNext);
    expect(r3.changed).toBe(true); // count node and final topology changed
    const r4 = reconcileStreamingNodes(stableNext, graphSnapshot(snapshots[3]));
    expect(r4.changed).toBe(false);
    expect(r4.nodes).toBe(stableNext.nodes);
    expect(r4.edges).toBe(stableNext.edges);
    expect(r4.added).toEqual([]);
    expect(r4.removed).toEqual([]);
    expect(r4.updated).toEqual([]);
    expect(r4.unchanged.length).toBe(stableNext.nodes.length);
    expect(r4.nodes.every((node, index) => node === stableNext.nodes[index])).toBe(true);

    // Collapsing removes descendants and preserves the root reference.
    const collapsed = buildStreamingGraph(snapshots[3], { expandedIds: new Set<string>() });
    const r5 = reconcileStreamingNodes(stableNext, collapsed);
    expect(r5.changed).toBe(true);
    expect(r5.updated).toEqual(["$"]);
    expect(r5.removed.length).toBe(stableNext.nodes.length - 1);
    expect(r5.nodes.length).toBe(1);
    expect(r5.nodes[0].isExpanded).toBe(false);
    expect(r5.hiddenCount).toBe(stableNext.nodes.length - 1);

    // Node payload sanity for labels/subtitles and click-to-offset metadata.
    const itemsNode = stableNext.nodes.find((node: StreamingGraphNode) => node.id === "$.items");
    expect(itemsNode?.label).toBe("items");
    expect(itemsNode?.subtitle).toBe("5 items");
    expect(itemsNode?.charOffset).toBeGreaterThan(0);
    expect(itemsNode?.byteOffset).toBeGreaterThan(0);
    const nestedList = graphSnapshot(snapshots[3]).nodes.find((node) => node.id === "$.a");
    expect(nestedList?.subtitle).toBe("2 keys");
    expect(stableNext.nodes.find((node) => node.id === "$.count")?.subtitle).toBe("1");
  });
});


/* -------------------------------------------------------------------------- */
/* StreamingStructureView + LargeFilePreview integration                      */
/* -------------------------------------------------------------------------- */

const VIEW_JSON = JSON.stringify({
  name: "demo",
  items: Array.from({ length: 12 }, (_, i) => ({ id: i, label: `item-${i}`, active: i % 2 === 0 })),
  meta: { ok: true, nested: [1, 2, { deep: "value" }] },
});

function mockReadPages(text: string, maxChars: number): number {
  const encoder = new TextEncoder();
  const pages: Array<{ start: number; end: number; text: string }> = [];
  let offset = 0;
  let cursor = 0;
  while (cursor < text.length) {
    let next = Math.min(text.length, cursor + maxChars);
    const code = text.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff && next < text.length) next += 1;
    const part = text.slice(cursor, next);
    const end = offset + encoder.encode(part).length;
    pages.push({ start: offset, end, text: part });
    offset = end;
    cursor = next;
  }
  invokeMock.mockImplementation(async (_command: string, args: { offset: number }) => {
    const page = pages.find((item) => item.start === args.offset);
    return page ?? { start: args.offset, end: args.offset, text: "" };
  });
  return offset;
}

function previewDoc(id: number, name: string, bytes: number, pageText = "") {
  return {
    preview: { id, name, path: `/${name}`, bytes },
    page: { start: 0, end: new TextEncoder().encode(pageText).length, text: pageText },
  };
}

describe("StreamingStructureView", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it("reads pages sequentially, draws the graph, toggles nodes and jumps to a byte offset", async () => {
    const bytes = mockReadPages(VIEW_JSON, 64);
    const onJump = vi.fn();
    const doc = previewDoc(7, "big.json", bytes);
    render(createElement(StreamingStructureView, { document: doc, isChinese: false, onJumpToOffset: onJump }));
    expect(screen.getByText("Build structure graph")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("Build structure graph"));
    });
    await waitFor(
      () => expect(screen.getByTestId("streaming-structure-status").textContent).toContain("Done"),
      { timeout: 3000 },
    );
    expect(invokeMock.mock.calls.length).toBeGreaterThan(1);
    expect(invokeMock.mock.calls[0][0]).toBe("read_preview");
    expect(invokeMock.mock.calls[0][1]).toMatchObject({ id: 7, offset: 0, before: false });
    const rootNode = document.querySelector('[data-graph-node="$"]') as HTMLElement;
    expect(rootNode).toBeTruthy();
    expect(rootNode.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-graph-node="$.items"]')).toBeTruthy();
    expect(screen.getByTestId("streaming-structure-graph").textContent).toContain("items");

    await act(async () => {
      fireEvent.click(rootNode);
    });
    expect(document.querySelector('[data-graph-node="$"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-graph-node="$.items"]')).toBeNull();

    const jumpButton = screen.getByText("Jump to source");
    fireEvent.click(jumpButton);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(typeof onJump.mock.calls[0][0]).toBe("number");

    fireEvent.click(screen.getByText("Expand all"));
    expect(document.querySelector('[data-graph-node="$.items"]')).toBeTruthy();
    fireEvent.click(screen.getByText("Collapse all"));
    expect(document.querySelector('[data-graph-node="$.items"]')).toBeNull();
  });

  it("cancels a pending read cleanly and handles read errors plus document resets", async () => {
    let resolvePending: ((value: unknown) => void) | undefined;
    invokeMock.mockImplementation((_command: string, args: { offset: number }) => {
      if (args.offset === 0) {
        return Promise.resolve({ start: 0, end: 10, text: VIEW_JSON.slice(0, 10) });
      }
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    });
    const docA = previewDoc(8, "big.json", 500);
    const { rerender } = render(createElement(StreamingStructureView, { document: docA, isChinese: false }));
    fireEvent.click(screen.getByText("Build structure graph"));
    await waitFor(() => expect(invokeMock.mock.calls.length).toBe(2), { timeout: 3000 });
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() =>
      expect(screen.getByTestId("streaming-structure-status").textContent).toContain("Cancelled"),
    );
    const callsAfterCancel = invokeMock.mock.calls.length;
    await act(async () => {
      resolvePending?.({ start: 10, end: 20, text: "xxxx" });
    });
    expect(invokeMock.mock.calls.length).toBe(callsAfterCancel);
    expect(screen.getByText("Rebuild")).toBeTruthy();

    // Changing documents resets the parser/view back to idle.
    invokeMock.mockRejectedValue(new Error("boom disk"));
    const docB = previewDoc(9, "other.json", 20);
    rerender(createElement(StreamingStructureView, { document: docB, isChinese: false }));
    await waitFor(() =>
      expect(screen.getByTestId("streaming-structure-status").textContent).toContain("Ready"),
    );
    expect(screen.getByText("Build structure graph")).toBeTruthy();
    fireEvent.click(screen.getByText("Build structure graph"));
    await waitFor(() => expect(screen.getAllByRole("alert").join(" ")).toContain("boom disk"));
    expect(screen.getByTestId("streaming-structure-status").textContent).toContain("Failed");
  });

  it("detects JSONL in auto mode and renders bounded line records", async () => {
    const text = '{"a":1}\n{"b":[1,2,3]}\nnot json\n{"c":"x"}\n';
    const bytes = mockReadPages(text, 1000);
    const doc = previewDoc(3, "log.jsonl", bytes);
    render(createElement(StreamingStructureView, { document: doc, isChinese: false }));
    fireEvent.click(screen.getByText("Build structure graph"));
    await waitFor(() => expect(screen.getByTestId("streaming-jsonl-records")).toBeTruthy());
    const status = screen.getByTestId("streaming-structure-status").textContent ?? "";
    expect(status).toContain("records 3");
    expect(status).toContain("invalid lines 1");
    const records = screen.getByTestId("streaming-jsonl-records").textContent ?? "";
    expect(records).toContain('"a":1');
    expect(records).toContain('"b":[1,2,3]');
    expect(records).toContain('"c":"x"');
  });

  it("integrates with LargeFilePreview mode toggle while preserving page preview controls", async () => {
    const bytes = mockReadPages(VIEW_JSON, 500);
    const doc = previewDoc(5, "big.json", bytes, VIEW_JSON.slice(0, 50));
    render(createElement(LargeFilePreview, { document: doc, isChinese: false }));
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(screen.getByText("Index")).toBeTruthy();
    fireEvent.click(screen.getByTestId("large-file-mode-structure"));
    expect(screen.getByTestId("streaming-structure-view")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();

    fireEvent.click(screen.getByText("Build structure graph"));
    await waitFor(
      () => expect(screen.getByTestId("streaming-structure-status").textContent).toContain("Done"),
      { timeout: 3000 },
    );
    const itemsNode = document.querySelector('[data-graph-node="$.items"]') as HTMLElement;
    expect(itemsNode).toBeTruthy();
    fireEvent.click(itemsNode);
    fireEvent.click(screen.getByText("Jump to source"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toBeTruthy());
    expect(invokeMock.mock.calls.some((call) => (call[1] as { offset: number }).offset > 0)).toBe(true);

    fireEvent.click(screen.getByTestId("large-file-mode-page"));
    expect(screen.getByText("Index")).toBeTruthy();
    expect(screen.queryByTestId("streaming-structure-view")).toBeNull();
  });
});
