import { describe, expect, it } from "vitest";
import { convertText } from "../desktop/lib/converters";
import {
  extractAllJsonFragments,
  extractJsonAtCursor,
  parseJsonLines,
  recordToJsonText,
  runYq,
  type LineRecord,
} from "../desktop/lib/structured";
import { generateTypes } from "../desktop/lib/typegen";

function parseJson(text: string): unknown {
  return JSON.parse(text);
}

function roundTripJson(value: unknown, format: "yaml" | "toml"): string {
  const encoded = convertText(JSON.stringify(value), "json", format);
  expect(encoded.error).toBeUndefined();
  const decoded = convertText(encoded.text, format, "json");
  expect(decoded.error).toBeUndefined();
  expect(parseJson(decoded.text)).toEqual(value);
  return encoded.text;
}

function runYqJson(yaml: string, expression: string): unknown {
  const result = runYq(yaml, expression);
  expect(result.error).toBeUndefined();
  const converted = convertText(result.text, "yaml", "json");
  expect(converted.error).toBeUndefined();
  return parseJson(converted.text);
}

describe("converters: JSON <-> CSV", () => {
  it("converts JSON objects to CSV and parses quoted fields back", () => {
    const rows = [
      { name: "Alice", note: 'hello, "world"\nline2', age: 30 },
      { name: "Bob", note: "plain", age: 25 },
    ];
    const toCsv = convertText(JSON.stringify(rows), "json", "csv");
    expect(toCsv.error).toBeUndefined();
    expect(toCsv.warnings).toEqual([]);
    expect(toCsv.text).toBe(
      'name,note,age\nAlice,"hello, ""world""\nline2",30\nBob,plain,25'
    );

    const back = convertText(toCsv.text, "csv", "json");
    expect(back.error).toBeUndefined();
    expect(parseJson(back.text)).toEqual([
      { name: "Alice", note: 'hello, "world"\nline2', age: "30" },
      { name: "Bob", note: "plain", age: "25" },
    ]);
  });

  it("roundtrips CSV -> JSON -> CSV and keeps header mode values as strings", () => {
    const csv = "name,score\nAlice,10\nBob,20";
    const asJson = convertText(csv, "csv", "json");
    expect(asJson.error).toBeUndefined();
    expect(parseJson(asJson.text)).toEqual([
      { name: "Alice", score: "10" },
      { name: "Bob", score: "20" },
    ]);
    const backToCsv = convertText(asJson.text, "json", "csv");
    expect(backToCsv.error).toBeUndefined();
    expect(backToCsv.text).toBe(csv);
  });

  it("supports csvHeader:false and withHeader:false array mode", () => {
    const noHeader = convertText(JSON.stringify([[1, "a"], [2, "b"]]), "json", "csv", {
      csvHeader: false,
    });
    expect(noHeader.error).toBeUndefined();
    expect(noHeader.text).toBe("1,a\n2,b");

    const matrices = convertText(noHeader.text, "csv", "json", { withHeader: false });
    expect(matrices.error).toBeUndefined();
    expect(parseJson(matrices.text)).toEqual([["1", "a"], ["2", "b"]]);
  });

  it("warns about missing/extra keys, non-scalar values, and row widths", () => {
    const result = convertText(
      JSON.stringify([{ a: 1, nested: { x: 1 } }, { a: 2, b: "extra" }]),
      "json",
      "csv"
    );
    expect(result.error).toBeUndefined();
    expect(result.text.split("\n")[0]).toBe("a,nested,b");
    expect(result.text).toContain('"{""x"":1}"');
    expect(result.warnings.some((w) => /missing key/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => /non-scalar/i.test(w))).toBe(true);

    const ragged = convertText("a,b\n1\n3,4,5", "csv", "json");
    expect(ragged.error).toBeUndefined();
    expect(ragged.warnings.filter((w) => /expected 2 column/i.test(w))).toHaveLength(2);
  });

  it("errors for non-array JSON to CSV, invalid input, and empty input", () => {
    expect(convertText('{"a":1}', "json", "csv").error).toMatch(/array/i);
    expect(convertText("[1,2]", "json", "csv").error).toMatch(/array|object/i);
    expect(convertText("", "json", "csv")).toMatchObject({ text: "", error: "Input is empty." });
    expect(convertText("{not json", "json", "yaml").error).toBeTruthy();
    expect(convertText('a,b\n"unterminated', "csv", "json").error).toMatch(/unterminated/i);
  });
});

describe("converters: JSON <-> YAML", () => {
  it("roundtrips nested objects, arrays and tricky strings", () => {
    const value = {
      title: "Hello: world",
      tricky: [
        "true",
        "false",
        "null",
        "123",
        "1.5",
        "yes",
        "no",
        "- starts with dash",
        "# hash",
        'quote " and \' single',
        "line\nbreak",
        "",
      ],
      nested: {
        list: [
          { id: 1, tags: ["a", "b"] },
          { id: 2, tags: [] },
        ],
        "weird key: x": { "k-1": "v" },
      },
      emptyObject: {},
      emptyArray: [],
      nothing: null,
      answer: 42,
      pi: 3.14,
      flag: false,
    };
    const yaml = roundTripJson(value, "yaml");
    expect(yaml).toContain("title:");
    expect(yaml).toContain("weird key: x");
  });

  it("supports flow collections and inline JSON-style values", () => {
    const yaml = 'flow: {a: [1, 2], b: {c: "x"}, d: [true, null]}\n';
    const result = convertText(yaml, "yaml", "json");
    expect(result.error).toBeUndefined();
    expect(parseJson(result.text)).toEqual({
      flow: { a: [1, 2], b: { c: "x" }, d: [true, null] },
    });
  });

  it("warns when YAML comments are dropped", () => {
    const yaml = [
      "# top comment",
      "name: Alice # inline comment",
      "nested:",
      "  list:",
      "    - one",
      "    - two",
      "  enabled: true",
      "  count: 3",
      "  empty: null",
      '  quoted: "a: b # not a comment"',
    ].join("\n");
    const result = convertText(yaml, "yaml", "json");
    expect(result.error).toBeUndefined();
    expect(parseJson(result.text)).toEqual({
      name: "Alice",
      nested: {
        list: ["one", "two"],
        enabled: true,
        count: 3,
        empty: null,
        quoted: "a: b # not a comment",
      },
    });
    expect(result.warnings.some((w) => /comment/i.test(w))).toBe(true);
  });

  it("warns for anchors/aliases and unsupported tags", () => {
    const yaml = "base: &base {name: demo}\ncopy: *base\ntag: !custom value\n";
    const result = convertText(yaml, "yaml", "json");
    expect(result.error).toBeUndefined();
    expect(parseJson(result.text)).toEqual({
      base: { name: "demo" },
      copy: { name: "demo" },
      tag: "value",
    });
    expect(result.warnings.some((w) => /anchor|alias/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => /tag/i.test(w))).toBe(true);
  });

  it("reports invalid YAML with line information", () => {
    const tab = convertText("a:\n\tb: 1\n", "yaml", "json");
    expect(tab.error).toMatch(/Line 2|tab/i);

    const unterminated = convertText('a: "unterminated\n', "yaml", "json");
    expect(unterminated.error).toMatch(/Line 1/);

    const unknownAlias = convertText("a: *missing\n", "yaml", "json");
    expect(unknownAlias.error).toMatch(/Line 1|alias/i);

    const unclosedFlow = convertText("a: [1, 2\n", "yaml", "json");
    expect(unclosedFlow.error).toBeTruthy();
  });

  it("serializes all JSON roots to YAML without error", () => {
    for (const value of [42, "text", true, null, [1, "two", null], { a: 1 }]) {
      const result = convertText(JSON.stringify(value), "json", "yaml");
      expect(result.error).toBeUndefined();
      const back = convertText(result.text, "yaml", "json");
      expect(back.error).toBeUndefined();
      expect(parseJson(back.text)).toEqual(value);
    }
  });
});

describe("converters: JSON <-> TOML", () => {
  it("roundtrips tables, nested tables and arrays of tables", () => {
    const value = {
      title: "Demo",
      owner: { name: "Alice", age: 30 },
      tags: ["a", "b"],
      items: [
        { id: 1, name: "one", flags: [true, false] },
        { id: 2, name: "two" },
      ],
      nested: { deep: { value: 42 } },
      quoted: "say \"hi\"",
    };
    const toml = roundTripJson(value, "toml");
    expect(toml).toContain("[owner]");
    expect(toml).toContain("[[items]]");
    expect(toml).toContain("[nested.deep]");
  });

  it("parses nested tables, inline arrays, comments and scalar types", () => {
    const toml = [
      "# comment is ignored",
      "title = 'local'",
      "count = 7",
      "ratio = 1.5",
      "enabled = true",
      "list = [1, 2, 3]",
      "",
      "[a.b]",
      "name = \"nested\"",
      "",
      "[[servers]]",
      "host = \"one\"",
      "",
      "[[servers]]",
      "host = \"two\"",
    ].join("\n");
    const result = convertText(toml, "toml", "json");
    expect(result.error).toBeUndefined();
    expect(parseJson(result.text)).toEqual({
      title: "local",
      count: 7,
      ratio: 1.5,
      enabled: true,
      list: [1, 2, 3],
      a: { b: { name: "nested" } },
      servers: [{ host: "one" }, { host: "two" }],
    });
  });

  it("errors on null, mixed arrays, non-object roots and invalid syntax", () => {
    const nullResult = convertText('{"a":null}', "json", "toml");
    expect(nullResult.text).toBe("");
    expect(nullResult.error).toMatch(/null/i);

    const mixed = convertText('{"a":[1,"x"]}', "json", "toml");
    expect(mixed.text).toBe("");
    expect(mixed.error).toMatch(/mixed/i);

    const root = convertText("[1,2]", "json", "toml");
    expect(root.text).toBe("");
    expect(root.error).toMatch(/root|object/i);

    const invalid = convertText('a = "unterminated\n', "toml", "json");
    expect(invalid.text).toBe("");
    expect(invalid.error).toMatch(/Line 1/i);

    const duplicate = convertText("a = 1\na = 2\n", "toml", "json");
    expect(duplicate.error).toMatch(/Line 2|duplicate/i);
  });

  it("warns when date/time literals are kept as strings", () => {
    const result = convertText("created = 2024-01-02\n", "toml", "json");
    expect(result.error).toBeUndefined();
    expect(parseJson(result.text)).toEqual({ created: "2024-01-02" });
    expect(result.warnings.some((w) => /date|time/i.test(w))).toBe(true);
  });

  it("normalizes same-format conversions and preserves warnings", () => {
    const json = convertText('{"b":1,"a":2}', "json", "json");
    expect(json.text).toBe('{\n  "b": 1,\n  "a": 2\n}');

    const toml = convertText("# note\nb = 1\na = 2\n", "toml", "toml");
    expect(toml.error).toBeUndefined();
    expect(toml.text).toContain("a = 2");
    expect(toml.text).toContain("b = 1");

    const yaml = convertText("# note\na: 1\n", "yaml", "yaml");
    expect(yaml.error).toBeUndefined();
    expect(yaml.text).toContain("a: 1");
    expect(yaml.warnings.some((w) => /comment/i.test(w))).toBe(true);
  });
});

describe("structured: JSON Lines", () => {
  it("parses each non-empty line independently and reports line errors", () => {
    const input = [
      '{"a":1}',
      "",
      "not json",
      '{"b":[1,2]}',
      "[1,2]",
      "   ",
    ].join("\n");
    const parsed = parseJsonLines(input);
    expect(parsed.records).toHaveLength(4);
    expect(parsed.validCount).toBe(3);
    expect(parsed.invalidCount).toBe(1);
    expect(parsed.records[0]).toMatchObject({ line: 1, valid: true, value: { a: 1 } });
    expect(parsed.records[1]).toMatchObject({ line: 3, valid: false, text: "not json" });
    expect(parsed.records[1].error).toMatch(/Line 3/);
    expect(parsed.records[2]).toMatchObject({ line: 4, valid: true, value: { b: [1, 2] } });
    expect(parsed.records[3]).toMatchObject({ line: 5, valid: true, value: [1, 2] });
    expect(parsed.warnings.some((w) => /array/i.test(w) && /Line 5/.test(w))).toBe(true);
  });

  it("handles empty input and CRLF line endings", () => {
    expect(parseJsonLines("")).toEqual({
      records: [],
      validCount: 0,
      invalidCount: 0,
      warnings: [],
    });
    const parsed = parseJsonLines('{"a":1}\r\n{"b":2}\r\n');
    expect(parsed.validCount).toBe(2);
    expect(parsed.records[1].line).toBe(2);
  });

  it("converts valid records to pretty JSON and throws for invalid ones", () => {
    const record: LineRecord = {
      line: 1,
      text: '{"a":1}',
      valid: true,
      value: { a: 1 },
    };
    expect(recordToJsonText(record)).toBe('{\n  "a": 1\n}');

    const withoutValue: LineRecord = { line: 2, text: '{"x":true}', valid: true };
    expect(recordToJsonText(withoutValue)).toContain('"x": true');

    const invalid: LineRecord = {
      line: 3,
      text: "nope",
      valid: false,
      error: "Line 3: Unexpected token",
    };
    expect(() => recordToJsonText(invalid)).toThrow(/Line 3/);
  });
});

describe("structured: extract JSON fragments", () => {
  it("extracts a JSON object inside a mixed log line with cursor inside or outside", () => {
    const log =
      '2026-01-01 INFO payload={"a":[1,2],"s":"braces { } \\" quoted"} tail';
    const fragmentText = '{"a":[1,2],"s":"braces { } \\" quoted"}';
    const start = log.indexOf(fragmentText);
    const end = start + fragmentText.length;

    const inside = extractJsonAtCursor(log, log.indexOf("[1,2]"));
    expect(inside.ok).toBe(true);
    if (inside.ok) {
      expect(inside.json.start).toBe(start);
      expect(inside.json.end).toBe(end);
      expect(inside.json.text).toBe(fragmentText);
      expect(inside.json.value).toEqual({
        a: [1, 2],
        s: 'braces { } " quoted',
      });
    }

    const justAfter = extractJsonAtCursor(log, end);
    expect(justAfter.ok).toBe(true);
    if (justAfter.ok) {
      expect(justAfter.json.start).toBe(start);
      expect(justAfter.json.end).toBe(end);
    }

    const inTail = extractJsonAtCursor(log, log.indexOf("tail"));
    expect(inTail.ok).toBe(true);
    if (inTail.ok) {
      expect(inTail.json.start).toBe(start);
      expect(inTail.json.end).toBe(end);
    }
  });

  it("extracts pretty multiline JSON and respects strings containing braces", () => {
    const pretty = [
      "header log",
      "{",
      '  "user": {',
      '    "name": "A",',
      '    "note": "line with } and ]"',
      "  },",
      '  "items": [1, 2]',
      "}",
      "footer",
    ].join("\n");
    const start = pretty.indexOf("{");
    const end = pretty.lastIndexOf("}") + 1;

    for (const cursor of [
      pretty.indexOf('"note"'),
      pretty.indexOf('"items"'),
      end,
      pretty.indexOf("footer"),
    ]) {
      const result = extractJsonAtCursor(pretty, cursor);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.json.start).toBe(start);
        expect(result.json.end).toBe(end);
        expect(result.json.text).toBe(pretty.slice(start, end));
        expect(result.json.value).toEqual(JSON.parse(pretty.slice(start, end)));
      }
    }
  });

  it("skips invalid braces and finds all valid top-level fragments", () => {
    const input = 'bad {not json} then {"ok":true} middle [1,2] and {"nested":{"x":1}}';
    const all = extractAllJsonFragments(input);
    expect(all.map((fragment) => fragment.value)).toEqual([
      { ok: true },
      [1, 2],
      { nested: { x: 1 } },
    ]);
    for (const fragment of all) {
      expect(fragment.text).toBe(input.slice(fragment.start, fragment.end));
    }

    const atValid = extractJsonAtCursor(input, input.indexOf('"ok"'));
    expect(atValid.ok).toBe(true);
    if (atValid.ok) expect(atValid.json.value).toEqual({ ok: true });
  });

  it("returns a clear failure when no JSON fragment exists", () => {
    const result = extractJsonAtCursor("no json here {broken", 3);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBeTruthy();
    expect(extractAllJsonFragments("")).toEqual([]);
  });
});

describe("structured: runYq", () => {
  const yaml = [
    "service:",
    "  name: api",
    "  ports:",
    "    - 8080",
    "    - 8081",
    "  meta:",
    "    owner: platform",
    "    tags:",
    "      - blue",
    "      - green",
    "list:",
    "  - name: a",
    "    value: 1",
    "  - name: b",
    "    value: 2",
  ].join("\n");

  it("supports dot paths with and without leading dot, brackets and pipes", () => {
    expect(runYqJson(yaml, ".service.name")).toBe("api");
    expect(runYqJson(yaml, "service.meta.owner")).toBe("platform");
    expect(runYqJson(yaml, ".service.ports[0]")).toBe(8080);
    expect(runYqJson(yaml, ".service.ports.[1]")).toBe(8081);
    expect(runYqJson(yaml, ".service.ports | .[0]")).toBe(8080);
  });

  it("supports iteration, keys and length", () => {
    expect(runYqJson(yaml, ".list[] | .name")).toEqual(["a", "b"]);
    expect(runYqJson(yaml, ".list[].value")).toEqual([1, 2]);
    expect(runYqJson(yaml, ".service.meta.tags[]")).toEqual(["blue", "green"]);
    expect(runYqJson(yaml, ".service | keys")).toEqual(["meta", "name", "ports"]);
    expect(runYqJson(yaml, ".list | length")).toBe(2);
    expect(runYqJson(yaml, ".service.name | length")).toBe(3);
    expect(runYqJson(yaml, ".service.missing")).toBeNull();
  });

  it("reports errors for unsupported or invalid expressions", () => {
    expect(runYq(yaml, 'select(.service.name == "api")').error).toMatch(/unsupported/i);
    expect(runYq(yaml, "..").error).toMatch(/unsupported|recursive/i);
    expect(runYq(yaml, ".service.name |").error).toMatch(/empty pipe|unsupported/i);
    expect(runYq(yaml, ".service.name | .foo").error).toMatch(/cannot access/i);
    expect(runYq(yaml, ".service.ports[abc]").error).toMatch(/unsupported/i);
    expect(runYq("", ".a").error).toBeTruthy();
    expect(runYq(yaml, "").error).toBeTruthy();
    expect(runYq("a: [1, 2", ".a").error).toBeTruthy();
    expect(runYq(yaml, ".list | .[0").error).toBeTruthy();
  });
});

describe("typegen", () => {
  const users = [
    {
      id: 1,
      name: "Alice",
      nickname: "Al",
      score: 1.5,
      active: true,
      tags: ["admin"],
      mixed: "x",
      address: { city: "Paris", zip: 75000 },
      note: "hi",
    },
    {
      id: 2,
      name: "Bob",
      score: 2,
      active: false,
      tags: [],
      mixed: 5,
      address: { city: "Rome" },
      note: null,
    },
  ];

  it("generates TypeScript interfaces with merged optional fields and unions", () => {
    const result = generateTypes(users, { target: "typescript" });
    const code = result.code;
    expect(result.warnings).toEqual([]);
    expect(code).toContain("export interface RootItem {");
    expect(code).toContain("  id: number;");
    expect(code).toContain("  name: string;");
    expect(code).toContain("  nickname?: string;");
    expect(code).toContain("  tags: Array<string>;");
    expect(code).toContain("  mixed: string | number;");
    expect(code).toContain("  note: string | null;");
    expect(code).toContain("  address: RootAddress;");
    expect(code).toContain("export interface RootAddress {");
    expect(code).toContain("  city: string;");
    expect(code).toContain("  zip?: number;");
    expect(code).toContain("export type Root = Array<RootItem>;");

    const again = generateTypes(users, { target: "typescript" });
    expect(again.code).toBe(code);
  });

  it("generates Go structs with json tags and pointers for optional fields", () => {
    const result = generateTypes(users, { target: "go" });
    const code = result.code;
    expect(code).toContain("type RootItem struct {");
    expect(code).toContain("Id int64 `json:\"id\"`");
    expect(code).toContain("Nickname *string `json:\"nickname,omitempty\"`");
    expect(code).toContain("Score float64 `json:\"score\"`");
    expect(code).toContain("Tags []string `json:\"tags\"`");
    expect(code).toContain("Mixed any `json:\"mixed\"`");
    expect(code).toContain("Note *string `json:\"note\"`");
    expect(code).toContain("Address RootAddress `json:\"address\"`");
    expect(code).toContain("type RootAddress struct {");
    expect(code).toContain("Zip *int64 `json:\"zip,omitempty\"`");
    expect(code).toContain("type Root = []RootItem");
    expect(result.warnings.some((w) => /mixed-type union/i.test(w))).toBe(true);
  });

  it("generates Java classes with list types and optional comments", () => {
    const result = generateTypes(users, { target: "java" });
    const code = result.code;
    expect(code).toContain("import java.util.List;");
    expect(code).toContain("class RootItem {");
    expect(code).toContain("public Long id;");
    expect(code).toContain("public String nickname; // optional");
    expect(code).toContain("public Double score;");
    expect(code).toContain("public List<String> tags;");
    expect(code).toContain("public Object mixed;");
    expect(code).toContain("public RootAddress address;");
    expect(code).toContain("class RootAddress {");
    expect(code).toContain("public Long zip; // optional");
    expect(code).toContain("public class Root {");
    expect(code).toContain("public List<RootItem> value;");
    expect(result.warnings.some((w) => /mixed-type union/i.test(w))).toBe(true);
  });

  it("generates Python dataclasses with Optional and Union annotations", () => {
    const result = generateTypes(users, { target: "python" });
    const code = result.code;
    expect(result.warnings).toEqual([]);
    expect(code).toContain("from __future__ import annotations");
    expect(code).toContain("from dataclasses import dataclass");
    expect(code).toContain("@dataclass");
    expect(code).toContain("class RootItem:");
    expect(code).toContain("    id: int");
    expect(code).toContain("    nickname: Optional[str]");
    expect(code).toContain("    score: float");
    expect(code).toContain("    tags: List[str]");
    expect(code).toContain("    mixed: Union[str, int]");
    expect(code).toContain("    note: Optional[str]");
    expect(code).toContain("    address: RootAddress");
    expect(code).toContain("class RootAddress:");
    expect(code).toContain("    zip: Optional[int]");
    expect(code).toContain("Root = List[RootItem]");
  });

  it("generates Rust structs with serde derives and Option fields", () => {
    const result = generateTypes(users, { target: "rust" });
    const code = result.code;
    expect(code).toContain("#[derive(Debug, Clone, Serialize, Deserialize)]");
    expect(code).toContain("pub struct RootItem {");
    expect(code).toContain("pub id: i64,");
    expect(code).toContain("pub nickname: Option<String>,");
    expect(code).toContain("pub score: f64,");
    expect(code).toContain("pub tags: Vec<String>,");
    expect(code).toContain("pub mixed: serde_json::Value,");
    expect(code).toContain("pub note: Option<String>,");
    expect(code).toContain("pub address: RootAddress,");
    expect(code).toContain("pub struct RootAddress {");
    expect(code).toContain("pub zip: Option<i64>,");
    expect(code).toContain("pub type Root = Vec<RootItem>;");
    expect(result.warnings.some((w) => /mixed-type union/i.test(w))).toBe(true);
  });

  it("supports custom rootName and marks every field optional when optional:true", () => {
    const value = { id: 1, name: "A", address: { city: "X" } };
    const ts = generateTypes(value, { target: "typescript", rootName: "User", optional: true });
    expect(ts.code).toContain("export interface User {");
    expect(ts.code).toContain("  id?: number;");
    expect(ts.code).toContain("export interface UserAddress {");
    expect(ts.code).toContain("  city?: string;");

    const go = generateTypes(value, { target: "go", optional: true });
    expect(go.code).toContain("Id *int64 `json:\"id,omitempty\"`");
    expect(go.code).toContain("City *string `json:\"city,omitempty\"`");

    const java = generateTypes(value, { target: "java", optional: true });
    expect(java.code).toContain("public Long id; // optional");
    expect(java.code).toContain("public String city; // optional");

    const py = generateTypes(value, { target: "python", optional: true });
    expect(py.code).toContain("    id: Optional[int]");
    expect(py.code).toContain("    city: Optional[str]");

    const rust = generateTypes(value, { target: "rust", optional: true });
    expect(rust.code).toContain("pub id: Option<i64>,");
    expect(rust.code).toContain("pub city: Option<String>,");
  });

  it("sanitizes invalid identifiers, reserved keywords and duplicate fields with warnings", () => {
    const messy = {
      class: "x",
      "first-name": "y",
      123: "z",
      "foo-bar": 1,
      foo_bar: 2,
      valid: true,
      "nested obj": { type: "ok" },
    };

    const ts = generateTypes(messy, { target: "typescript" });
    expect(ts.code).toContain("export interface Root {");
    expect(ts.code).toContain("  class_: string;");
    expect(ts.code).toContain("  first_name: string;");
    expect(ts.code).toContain("  _123: string;");
    expect(ts.code).toContain("  foo_bar: number;");
    expect(ts.code).toContain("  foo_bar2: number;");
    expect(ts.code).toContain("  valid: boolean;");
    expect(ts.code).toContain("  nested_obj: RootNestedObj;");
    expect(ts.code).toContain("  type: string;");
    expect(ts.warnings.some((w) => /reserved/i.test(w))).toBe(true);
    expect(ts.warnings.some((w) => /not a valid/i.test(w))).toBe(true);
    expect(ts.warnings.some((w) => /collides/i.test(w))).toBe(true);

    const go = generateTypes(messy, { target: "go" });
    expect(go.code).toContain("FirstName string `json:\"first-name\"`");
    expect(go.code).toContain("Field123 string `json:\"123\"`");
    expect(go.code).toContain("FooBar2 int64 `json:\"foo_bar\"`");
    expect(go.warnings.some((w) => /not a valid/i.test(w))).toBe(true);
    expect(go.warnings.some((w) => /collides/i.test(w))).toBe(true);

    const java = generateTypes(messy, { target: "java" });
    expect(java.code).toContain("public String class_;");
    expect(java.code).toContain("public String firstName;");
    expect(java.code).toContain("public String _123;");
    expect(java.code).toContain("public Long fooBar2;");
    expect(java.warnings.some((w) => /reserved/i.test(w))).toBe(true);
    expect(java.warnings.some((w) => /collides/i.test(w))).toBe(true);

    const py = generateTypes(messy, { target: "python" });
    expect(py.code).toContain("    class_: str");
    expect(py.code).toContain("    first_name: str");
    expect(py.code).toContain("    _123: str");
    expect(py.code).toContain("    foo_bar_2: int");
    expect(py.warnings.some((w) => /reserved/i.test(w))).toBe(true);
    expect(py.warnings.some((w) => /collides/i.test(w))).toBe(true);

    const rust = generateTypes(messy, { target: "rust" });
    expect(rust.code).toContain('#[serde(rename = "first-name")]');
    expect(rust.code).toContain("    pub first_name: String,");
    expect(rust.code).toContain('#[serde(rename = "foo_bar")]');
    expect(rust.code).toContain("    pub foo_bar_2: i64,");
    expect(rust.code).toContain('#[serde(rename = "type")]');
    expect(rust.code).toContain("    pub type_: String,");
    expect(rust.code).toContain('#[serde(rename = "nested obj")]');
    expect(rust.warnings.some((w) => /reserved/i.test(w))).toBe(true);
    expect(rust.warnings.some((w) => /not a valid/i.test(w))).toBe(true);
    expect(rust.warnings.some((w) => /collides/i.test(w))).toBe(true);
  });

  it("handles primitive unions, empty arrays, null-only fields and invalid rootName", () => {
    const ts = generateTypes(
      {
        a: 1,
        b: "x",
        c: true,
        d: null,
        e: [],
        f: [{ x: 1 }, { x: 2, y: "s" }],
        g: [1, "two", true, null],
      },
      { target: "typescript" }
    );
    expect(ts.code).toContain("  a: number;");
    expect(ts.code).toContain("  b: string;");
    expect(ts.code).toContain("  c: boolean;");
    expect(ts.code).toContain("  d: null;");
    expect(ts.code).toContain("  e: Array<unknown>;");
    expect(ts.code).toContain("  f: Array<RootF>;");
    expect(ts.code).toContain("  g: Array<number | string | boolean | null>;");
    expect(ts.code).toContain("export interface RootF {");
    expect(ts.code).toContain("  x: number;");
    expect(ts.code).toContain("  y?: string;");

    const mixedRoot = generateTypes([1, "a", true, null], { target: "typescript" });
    expect(mixedRoot.code).toContain(
      "export type Root = Array<number | string | boolean | null>;"
    );

    const badRoot = generateTypes({ x: 1 }, { target: "typescript", rootName: "123 bad" });
    expect(badRoot.code).toContain("export interface Type123Bad {");
    expect(badRoot.warnings.some((w) => /root name/i.test(w))).toBe(true);

    const py = generateTypes([1, "a"], { target: "python" });
    expect(py.code).toContain("Root = List[Union[int, str]]");
  });

  it("handles empty objects and empty arrays for all targets", () => {
    for (const target of ["typescript", "go", "java", "python", "rust"] as const) {
      const result = generateTypes({}, { target });
      expect(result.code.length).toBeGreaterThan(0);
    }
    expect(generateTypes({}, { target: "typescript" }).code).toBe(
      "export interface Root {}\n"
    );
    expect(generateTypes({}, { target: "python" }).code).toContain("    pass");
    expect(generateTypes([], { target: "rust" }).code).toContain(
      "pub type Root = Vec<serde_json::Value>;"
    );
  });
});
