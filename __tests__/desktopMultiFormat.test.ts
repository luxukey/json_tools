import { describe, expect, it } from "vitest";
import {
  convertStructuredDocument,
  detectStructuredFormat,
  fileNameForFormat,
  formatStructuredDocument,
  languageForFormat,
  minifyStructuredDocument,
  parseStructuredDocument,
  serializeStructuredDocument,
  serializeYaml,
  sortStructuredDocument,
  type StructuredDiagnostic,
  type StructuredFormat,
} from "../desktop/lib/multiFormat";

function firstError(result: { diagnostics: StructuredDiagnostic[] }) {
  return result.diagnostics.find((entry) => entry.severity === "error");
}

describe("detectStructuredFormat", () => {
  it("prefers filename extensions and language hints over content", () => {
    expect(detectStructuredFormat("anything", { fileName: "config.YAML" })).toBe("yaml");
    expect(detectStructuredFormat("anything", { fileName: "config.yml" })).toBe("yaml");
    expect(detectStructuredFormat("anything", { fileName: "Cargo.toml" })).toBe("toml");
    expect(detectStructuredFormat("anything", { fileName: "data.csv" })).toBe("csv");
    expect(detectStructuredFormat("anything", { fileName: "events.jsonl" })).toBe("jsonl");
    expect(detectStructuredFormat("anything", { fileName: "events.ndjson" })).toBe("jsonl");
    expect(detectStructuredFormat("anything", { fileName: "script.py" })).toBe("python");
    expect(detectStructuredFormat("anything", { fileName: "module.mjs" })).toBe("javascript");
    expect(detectStructuredFormat("anything", { fileName: "module.cjs" })).toBe("javascript");
    expect(detectStructuredFormat("anything", { fileName: "module.ts" })).toBe("javascript");
    expect(detectStructuredFormat("name,age\nAda,30", { language: "toml" })).toBe("toml");
    expect(detectStructuredFormat("key: value", { language: "python" })).toBe("python");
    expect(detectStructuredFormat("key: value", { language: "javascript" })).toBe("javascript");
    // Generic text hints should still allow content detection.
    expect(detectStructuredFormat('{"a": 1}', { fileName: "notes.txt", language: "plaintext" })).toBe("json");
  });

  it("detects structured text formats from content", () => {
    expect(detectStructuredFormat('{"a": 1, "b": [true, null]}')).toBe("json");
    expect(detectStructuredFormat('{"a": 1}\n{"a": 2}\n{"a": 3}')).toBe("jsonl");
    expect(detectStructuredFormat('{"a": 1}\n{broken}\n{"a": 2}')).toBe("jsonl");
    expect(detectStructuredFormat("- apples, pears\n- milk, eggs\n")).toBe("yaml");
    expect(detectStructuredFormat('config: {"a": 1}\nother: 2\n')).toBe("yaml");
    expect(
      detectStructuredFormat(
        "title = \"JSON4U\"\n[server]\nhost = \"localhost\"\nport = 8080\n"
      )
    ).toBe("toml");
    expect(detectStructuredFormat("name,age,active\nAda,30,true\nBob,25,false\n")).toBe("csv");
    expect(
      detectStructuredFormat(
        "# config\nname: JSON4U\nenabled: true\nfeatures:\n  - json\n  - yaml\ndatabase:\n  host: localhost\n  port: 5432\n"
      )
    ).toBe("yaml");
    expect(detectStructuredFormat("---\nname: demo\nitems:\n  - one\n  - two\n")).toBe("yaml");
  });

  it("distinguishes JSON, Python, and JavaScript literals", () => {
    expect(detectStructuredFormat('{"active": true, "missing": null}')).toBe("json");
    expect(detectStructuredFormat("{'name': 'Ada', 'active': True, 'score': None}")).toBe("python");
    expect(detectStructuredFormat('{"active": True, "score": None}')).toBe("python");
    expect(detectStructuredFormat("{name: 'Ada', active: true, extra: null}")).toBe("javascript");
    expect(detectStructuredFormat('{"name": "Ada", active: false}')).toBe("javascript");
  });

  it("detects mixed logs and falls back to text", () => {
    const timestamped =
      '2026-12-16 10:00:00 INFO {"event":"start","id":1}\n' +
      '2026-12-16 10:00:01 WARN {"event":"stop","id":2}\n';
    expect(detectStructuredFormat(timestamped)).toBe("mixed-log");
    expect(
      detectStructuredFormat('INFO: {"event":"start","id":1}\nWARN: {"event":"stop","id":2}')
    ).toBe("mixed-log");
    expect(
      detectStructuredFormat(
        'worker-1 {"event":"tick","count":2}\nworker-2 {"event":"done"}'
      )
    ).toBe("mixed-log");
    expect(detectStructuredFormat('{"a":1}\nplain noise line\n{"b":2}')).toBe("mixed-log");
    expect(detectStructuredFormat("just some notes\nwith another line")).toBe("text");
    expect(detectStructuredFormat("   \n\n")).toBe("text");
  });
});

describe("JSON, JSONL, and mixed logs", () => {
  it("parses JSON and produces a pretty json preview", () => {
    const result = parseStructuredDocument('{"b":2,"a":[1,true,null]}', "json");
    expect(result.ok).toBe(true);
    expect(result.format).toBe("json");
    expect(result.value).toEqual({ b: 2, a: [1, true, null] });
    expect(JSON.parse(result.json ?? "")).toEqual({ b: 2, a: [1, true, null] });
    expect(result.json).toContain("\n  ");
    expect(result.diagnostics).toEqual([]);
  });

  it("reports JSON syntax errors with real line and column positions", () => {
    const trailingComma = parseStructuredDocument('{\n  "a": 1,\n  "b": 2,\n}', "json");
    expect(trailingComma.ok).toBe(false);
    expect(trailingComma.value).toBeUndefined();
    expect(trailingComma.json).toBeUndefined();
    const error = firstError(trailingComma);
    expect(error).toBeDefined();
    expect(error?.line).toBe(4);
    expect(error?.column).toBe(1);

    const badToken = parseStructuredDocument('{\n  "a": 1,\n  "b": tru\n}', "json");
    const badError = firstError(badToken);
    expect(badToken.ok).toBe(false);
    expect(badError?.line).toBe(3);
    expect(badError?.column).toBeGreaterThanOrEqual(1);
  });

  it("parses JSONL with mixed validity best-effort and reports each invalid line", () => {
    const result = parseStructuredDocument(
      '{"a":1}\n\n{bad}\n{"a":2,"b":[3]}\n{"a": }\n',
      "jsonl"
    );
    expect(result.format).toBe("jsonl");
    expect(result.ok).toBe(false);
    expect(result.value).toEqual([{ a: 1 }, { a: 2, b: [3] }]);
    expect(JSON.parse(result.json ?? "")).toEqual([{ a: 1 }, { a: 2, b: [3] }]);
    const errors = result.diagnostics.filter((entry) => entry.severity === "error");
    expect(errors.map((entry) => entry.line)).toEqual([3, 5]);
    expect(errors.every((entry) => entry.column >= 1)).toBe(true);

    const allValid = parseStructuredDocument('{"a":1}\n[1,2]\n"ok"\n', "jsonl");
    expect(allValid.ok).toBe(true);
    expect(allValid.value).toEqual([{ a: 1 }, [1, 2], "ok"]);
  });

  it("extracts embedded JSON values from mixed log lines in order", () => {
    const log = [
      '2026-12-16 10:00:00 INFO start {"event":"boot","meta":{"ok":true}}',
      "plain noise without any payload {not json}",
      '2026-12-16 10:00:01 WARN payload=[1,{"x":"a } brace in string"},"tail"] done',
      '2026-12-16 10:00:02 INFO {"event":"shutdown"}',
    ].join("\n");
    const result = parseStructuredDocument(log, "mixed-log");
    expect(result.format).toBe("mixed-log");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual([
      { event: "boot", meta: { ok: true } },
      [1, { x: "a } brace in string" }, "tail"],
      { event: "shutdown" },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.parse(result.json ?? "")).toEqual(result.value);

    const jsonFirst = parseStructuredDocument(
      '{"a":1}\nplain noise line\n{"b":2}',
      "mixed-log"
    );
    expect(jsonFirst.ok).toBe(true);
    expect(jsonFirst.value).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it("reports mixed logs without JSON and preserves them during transforms", () => {
    const noise = "INFO service started\nWARN nothing structured here\n";
    const result = parseStructuredDocument(noise, "mixed-log");
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(firstError(result)?.line).toBe(1);
    expect(firstError(result)?.column).toBe(1);

    const logWithData = '2026-12-16 INFO {"event":"ping","n":1}\n';
    for (const transformed of [
      formatStructuredDocument(logWithData, { format: "mixed-log" }),
      minifyStructuredDocument(logWithData, { format: "mixed-log" }),
      sortStructuredDocument(logWithData, { format: "mixed-log" }),
    ]) {
      expect(transformed.ok).toBe(true);
      expect(transformed.text).toBe(logWithData);
      expect(transformed.format).toBe("mixed-log");
      expect(transformed.diagnostics.some((entry) => entry.severity === "info")).toBe(true);
    }
  });
});

describe("CSV", () => {
  it("parses quoted fields, escaped quotes, and embedded newlines", () => {
    const raw =
      'name,note\n"Ada, A.","said ""hi"""\nBob,"line1\nline2"\n';
    const result = parseStructuredDocument(raw, "csv");
    expect(result.format).toBe("csv");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual([
      { name: "Ada, A.", note: 'said "hi"' },
      { name: "Bob", note: "line1\nline2" },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it("chooses headers deterministically using header-like unique first rows", () => {
    expect(parseStructuredDocument("name,age\nAda,30\nBob,25\n", "csv").value).toEqual([
      { name: "Ada", age: "30" },
      { name: "Bob", age: "25" },
    ]);
    expect(parseStructuredDocument("1,2\n3,4\n", "csv").value).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(parseStructuredDocument("a,a\n1,2\n", "csv").value).toEqual([
      ["a", "a"],
      ["1", "2"],
    ]);
    const empty = parseStructuredDocument("   \n", "csv");
    expect(empty.ok).toBe(true);
    expect(empty.value).toEqual([]);
  });

  it("normalizes formatting and minifies CSV while preserving cells", () => {
    const raw = 'name,note\nAda,"hello, world"\nBob,"line1\nline2"\n';
    const formatted = formatStructuredDocument(raw, { format: "csv" });
    expect(formatted.ok).toBe(true);
    expect(formatted.text).toBe('name,note\nAda,"hello, world"\nBob,"line1\nline2"\n');
    expect(parseStructuredDocument(formatted.text, "csv").value).toEqual(
      parseStructuredDocument(raw, "csv").value
    );

    const compact = minifyStructuredDocument(raw, { format: "csv" });
    expect(compact.ok).toBe(true);
    expect(compact.text.endsWith("\n")).toBe(false);
    expect(parseStructuredDocument(compact.text, "csv").value).toEqual(
      parseStructuredDocument(raw, "csv").value
    );
  });

  it("reports malformed CSV quotes with a line number and keeps best-effort rows", () => {
    const result = parseStructuredDocument('name,note\n"unterminated,2\n', "csv");
    expect(result.ok).toBe(false);
    expect(Array.isArray(result.value)).toBe(true);
    const error = firstError(result);
    expect(error).toBeDefined();
    expect(error?.line).toBe(2);
    expect(error?.column).toBeGreaterThanOrEqual(1);
    expect(error?.message.length).toBeGreaterThan(0);
  });
});

describe("YAML", () => {
  it("parses nested mappings, sequences, flow collections, comments, and block scalars", () => {
    const yaml = [
      "# config comment",
      'name: "JSON4U: Desktop"',
      "enabled: true",
      "count: 42",
      "ratio: 3.5",
      "empty: null",
      'tags: [json, yaml, "a, b"]',
      "inline: {a: 1, b: [true, false]}",
      "nested:",
      "  server:",
      "    host: localhost",
      "    ports:",
      "      - 8080",
      "      - 8443",
      "  items:",
      "    - id: 1",
      "      label: one",
      "    - id: 2",
      "      label: two",
      "script: |",
      "  line one",
      "  line two",
      "folded: >",
      "  hello",
      "  world",
      "after: done",
    ].join("\n");
    const result = parseStructuredDocument(yaml, "yaml");
    expect(result.format).toBe("yaml");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      name: "JSON4U: Desktop",
      enabled: true,
      count: 42,
      ratio: 3.5,
      empty: null,
      tags: ["json", "yaml", "a, b"],
      inline: { a: 1, b: [true, false] },
      nested: {
        server: { host: "localhost", ports: [8080, 8443] },
        items: [
          { id: 1, label: "one" },
          { id: 2, label: "two" },
        ],
      },
      script: "line one\nline two\n",
      folded: "hello world\n",
      after: "done",
    });
  });

  it("parses the first YAML document and reports malformed syntax with line/column", () => {
    const multi = parseStructuredDocument("---\na: 1\n---\nb: 2\n", "yaml");
    expect(multi.ok).toBe(true);
    expect(multi.value).toEqual({ a: 1 });
    expect(
      multi.diagnostics.some(
        (entry) => entry.severity === "info" && /Multiple YAML documents/i.test(entry.message)
      )
    ).toBe(true);

    const edgeCases = parseStructuredDocument(
      'url: http://a#b\nquoted: "x # y" # trailing comment\nkeep: |-\n  no newline\nfolded: >-\n  a\n  b\nlist:\n  - one\n  - two\n',
      "yaml"
    );
    expect(edgeCases.ok).toBe(true);
    expect(edgeCases.value).toEqual({
      url: "http://a#b",
      quoted: "x # y",
      keep: "no newline",
      folded: "a b",
      list: ["one", "two"],
    });

    const unterminated = parseStructuredDocument('name: ok\nbroken: "oops\nnext: 1\n', "yaml");
    expect(unterminated.ok).toBe(false);
    const quoteError = firstError(unterminated);
    expect(quoteError?.line).toBe(2);
    expect(quoteError?.column).toBeGreaterThan(0);

    const badIndent = parseStructuredDocument("root:\n  child: 1\n   sibling: 2\n", "yaml");
    expect(badIndent.ok).toBe(false);
    const indentError = firstError(badIndent);
    expect(indentError?.line).toBe(3);
    expect(indentError?.column).toBeGreaterThan(1);
  });

  it("serializes nested YAML and roundtrips through the parser", () => {
    const doc = {
      title: "JSON4U: Desktop",
      enabled: true,
      count: 42,
      negative: -3.5,
      empty: null,
      tags: ["json", "yaml", "a, b"],
      nested: { host: "localhost", ports: [8080, 8443], tls: { enabled: false } },
      matrix: [
        [1, 2],
        [3, 4],
      ],
      emptyList: [],
      emptyObject: {},
      multiline: "line one\nline two",
    };
    const yaml = serializeYaml(doc);
    expect(yaml.endsWith("\n")).toBe(true);
    const parsed = parseStructuredDocument(yaml, "yaml");
    expect(parsed.ok).toBe(true);
    expect(parsed.value).toEqual(doc);

    const compact = serializeYaml(doc, { compact: true });
    expect(compact).not.toContain("\n");
    expect(parseStructuredDocument(compact, "yaml").value).toEqual(doc);
  });

  it("formats and minifies YAML with the same semantics", () => {
    const raw = "name: Ada\nnested:\n    a: 1\n    b: [x, y]\n";
    const formatted = formatStructuredDocument(raw, { format: "yaml" });
    expect(formatted.ok).toBe(true);
    expect(formatted.text).toContain("\n");
    expect(parseStructuredDocument(formatted.text, "yaml").value).toEqual({
      name: "Ada",
      nested: { a: 1, b: ["x", "y"] },
    });

    const compact = minifyStructuredDocument(raw, { format: "yaml" });
    expect(compact.ok).toBe(true);
    expect(compact.text).not.toContain("\n");
    expect(parseStructuredDocument(compact.text, "yaml").value).toEqual(
      parseStructuredDocument(raw, "yaml").value
    );
  });
});

describe("TOML", () => {
  it("parses tables, nested tables, arrays of tables, dotted keys, and TOML values", () => {
    const toml = [
      'title = "JSON4U"',
      "enabled = true",
      "count = 1_000",
      "ratio = 3.14",
      "hex = 0x10",
      "link = 'https://example.com'",
      'multi = """',
      "line one",
      'line two"""',
      "date = 2026-12-16T10:30:00Z",
      "local = 2026-12-16t10:30:00z",
      "tags = [",
      '  "json",',
      '  "toml",',
      "]",
      "point = { x = 1, y = 2 }",
      'dotted.key = "value"',
      "",
      "[server]",
      'host = "localhost"',
      "port = 8080",
      "",
      "[server.tls]",
      "enabled = false",
      "",
      "[[items]]",
      'name = "one"',
      "",
      "[[items]]",
      'name = "two"',
      "",
    ].join("\n");
    const result = parseStructuredDocument(toml, "toml");
    expect(result.format).toBe("toml");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      title: "JSON4U",
      enabled: true,
      count: 1000,
      ratio: 3.14,
      hex: 16,
      link: "https://example.com",
      multi: "line one\nline two",
      date: "2026-12-16T10:30:00Z",
      local: "2026-12-16t10:30:00z",
      tags: ["json", "toml"],
      point: { x: 1, y: 2 },
      dotted: { key: "value" },
      server: { host: "localhost", port: 8080, tls: { enabled: false } },
      items: [{ name: "one" }, { name: "two" }],
    });
  });

  it("reports TOML syntax and duplicate-key diagnostics with line/column", () => {
    const badTable = parseStructuredDocument('title = "ok"\n[server\nhost = "x"\n', "toml");
    expect(badTable.ok).toBe(false);
    const error = firstError(badTable);
    expect(error?.line).toBe(2);
    expect(error?.column).toBeGreaterThanOrEqual(1);

    const duplicate = parseStructuredDocument("a = 1\na = 2\n", "toml");
    expect(duplicate.ok).toBe(false);
    expect(duplicate.diagnostics.some((entry) => entry.severity === "error" && entry.line === 2)).toBe(
      true
    );
  });

  it("serializes nested TOML, including arrays of tables, and roundtrips", () => {
    const doc = {
      title: "Demo",
      enabled: true,
      count: 3,
      labels: ["a", "b"],
      nested: { host: "localhost", ports: [8080, 8443], tls: { enabled: false } },
      items: [
        { name: "one", score: 1 },
        { name: "two", score: 2 },
      ],
    };
    const toml = serializeStructuredDocument(doc, "toml");
    expect(toml.endsWith("\n")).toBe(true);
    expect(toml).toContain("[[items]]");
    expect(toml).toContain("[nested.tls]");
    const parsed = parseStructuredDocument(toml, "toml");
    expect(parsed.ok).toBe(true);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.value).toEqual(doc);

    const compact = serializeStructuredDocument(doc, "toml", { compact: true });
    const compactParsed = parseStructuredDocument(compact, "toml");
    expect(compactParsed.ok).toBe(true);
    expect(compactParsed.value).toEqual(doc);
  });

  it("formats and minifies TOML and reports null serialization failures", () => {
    const source = 'title = "Demo"\n[server]\nhost = "localhost"\nport = 8080\n';
    const formatted = formatStructuredDocument(source, { format: "toml" });
    expect(formatted.ok).toBe(true);
    expect(formatted.text.endsWith("\n")).toBe(true);
    expect(parseStructuredDocument(formatted.text, "toml").value).toEqual({
      title: "Demo",
      server: { host: "localhost", port: 8080 },
    });

    const compact = minifyStructuredDocument(source, { format: "toml" });
    expect(compact.ok).toBe(true);
    expect(compact.text.endsWith("\n")).toBe(false);
    expect(parseStructuredDocument(compact.text, "toml").value).toEqual({
      title: "Demo",
      server: { host: "localhost", port: 8080 },
    });

    expect(() => serializeStructuredDocument({ a: null }, "toml")).toThrow(/null/i);
  });
});

describe("Python and JavaScript literals", () => {
  it("parses Python dict/list literals safely with comments and trailing commas", () => {
    const py = [
      "{",
      "  # python comment",
      "  'name': 'Ada',",
      '  "active": True,',
      '  "nothing": None,',
      "  scores: [1, 2, 3,],",
      "  nested: {'ok': False},",
      "  hex: 0x10,",
      "  delta: -2.5,",
      "  raw: r'a\\nb',",
      '  doc: """alpha beta""",',
      "}",
    ].join("\n");
    const result = parseStructuredDocument(py, "python");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      name: "Ada",
      active: true,
      nothing: null,
      scores: [1, 2, 3],
      nested: { ok: false },
      hex: 16,
      delta: -2.5,
      raw: "a\\nb",
      doc: "alpha beta",
    });
  });

  it("parses JavaScript object literals with comments and JS null/undefined", () => {
    const js = [
      "{",
      "  // line comment",
      "  name: 'Ada',",
      "  active: true,",
      "  missing: null,",
      "  other: undefined,",
      "  /* block comment */ scores: [1, 2.5, 0x10, -4, +1.5],",
      '  nested: { "a-b": "x" },',
      "}",
    ].join("\n");
    const result = parseStructuredDocument(js, "javascript");
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      name: "Ada",
      active: true,
      missing: null,
      other: null,
      scores: [1, 2.5, 16, -4, 1.5],
      nested: { "a-b": "x" },
    });
  });

  it("reports malformed literal syntax with line and column", () => {
    const jsBad = parseStructuredDocument("{\n  ok: 1,\n  broken: @\n}", "javascript");
    expect(jsBad.ok).toBe(false);
    const jsError = firstError(jsBad);
    expect(jsError?.line).toBe(3);
    expect(jsError?.column).toBe(11);

    const pyBad = parseStructuredDocument("{'a': 1,\n 'b': }", "python");
    expect(pyBad.ok).toBe(false);
    const pyError = firstError(pyBad);
    expect(pyError?.line).toBe(2);
    expect(pyError?.column).toBe(7);
  });

  it("never evaluates malicious Python or JavaScript input", () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    delete scope.__json4uPwned;

    const pyAttack = parseStructuredDocument(
      "__import__('os').system('touch /tmp/json4u-pwned')",
      "python"
    );
    expect(pyAttack.ok).toBe(false);
    expect(firstError(pyAttack)?.severity).toBe("error");

    const pyDictAttack = parseStructuredDocument(
      "{'safe': 1, 'evil': __import__('os').system('echo pwned')}",
      "python"
    );
    expect(pyDictAttack.ok).toBe(false);
    expect(pyDictAttack.value).toBeUndefined();
    expect(pyDictAttack.diagnostics.length).toBeGreaterThan(0);

    const jsAssignment = parseStructuredDocument(
      "(globalThis.__json4uPwned = true, 1)",
      "javascript"
    );
    expect(jsAssignment.ok).toBe(false);
    expect(scope.__json4uPwned).toBeUndefined();

    const jsFunction = parseStructuredDocument(
      "{ run: (() => { throw new Error('should not run') })() }",
      "javascript"
    );
    expect(jsFunction.ok).toBe(false);
    expect(jsFunction.diagnostics.some((entry) => entry.severity === "error")).toBe(true);
  });
});

describe("format, minify, and sort transforms", () => {
  it("formats JSON with indentation and minifies JSON compactly", () => {
    const raw = '{"b":1,"a":[1,2]}';
    const pretty = formatStructuredDocument(raw, { format: "json", indent: 4 });
    expect(pretty.ok).toBe(true);
    expect(pretty.text).toBe('{\n    "b": 1,\n    "a": [\n        1,\n        2\n    ]\n}\n');
    const compact = minifyStructuredDocument(raw, { format: "json" });
    expect(compact.ok).toBe(true);
    expect(compact.text).toBe('{"b":1,"a":[1,2]}');
    expect(JSON.parse(compact.text)).toEqual(JSON.parse(raw));
  });

  it("formats and minifies JSONL as one compact JSON value per record", () => {
    const raw = '  { "a": 1, "b": [ 2, 3 ] }\n\n{"a": 4}\n';
    const formatted = formatStructuredDocument(raw, { format: "jsonl" });
    expect(formatted.ok).toBe(true);
    expect(formatted.text).toBe('{"a":1,"b":[2,3]}\n{"a":4}\n');
    const compact = minifyStructuredDocument(raw, { format: "jsonl" });
    expect(compact.ok).toBe(true);
    expect(compact.text).toBe('{"a":1,"b":[2,3]}\n{"a":4}');
    expect(parseStructuredDocument(compact.text, "jsonl").value).toEqual([
      { a: 1, b: [2, 3] },
      { a: 4 },
    ]);
  });

  it("recursively sorts JSON object keys while preserving array order", () => {
    const raw = '{"z":1,"a":{"c":2,"b":[{"y":1,"x":2}]},"m":[3,1,2]}';
    const sorted = sortStructuredDocument(raw, { format: "json" });
    expect(sorted.ok).toBe(true);
    const value = JSON.parse(sorted.text) as {
      a: { b: Array<Record<string, number>>; c: number };
      m: number[];
      z: number;
    };
    expect(Object.keys(value)).toEqual(["a", "m", "z"]);
    expect(Object.keys(value.a)).toEqual(["b", "c"]);
    expect(Object.keys(value.a.b[0])).toEqual(["x", "y"]);
    expect(value.a.b[0]).toEqual({ x: 2, y: 1 });
    expect(value.m).toEqual([3, 1, 2]);

    const shallow = sortStructuredDocument(raw, { format: "json", recursive: false });
    expect(shallow.ok).toBe(true);
    const shallowValue = JSON.parse(shallow.text) as typeof value;
    expect(Object.keys(shallowValue)).toEqual(["a", "m", "z"]);
    expect(Object.keys(shallowValue.a)).toEqual(["c", "b"]);
    expect(Object.keys(shallowValue.a.b[0])).toEqual(["y", "x"]);
    expect(shallowValue.m).toEqual([3, 1, 2]);
  });

  it("sorts CSV object keys into alphabetical headers without reordering rows", () => {
    const sorted = sortStructuredDocument("z,name\n1,Ada\n2,Bob\n", { format: "csv" });
    expect(sorted.ok).toBe(true);
    expect(sorted.text.split("\n")[0]).toBe("name,z");
    expect(parseStructuredDocument(sorted.text, "csv").value).toEqual([
      { name: "Ada", z: "1" },
      { name: "Bob", z: "2" },
    ]);
  });

  it("formats and minifies Python and JavaScript literals with preserved values", () => {
    const cases: Array<[StructuredFormat, string]> = [
      ["javascript", "{name: 'Ada', tags: ['a', 'b'], active: true}"],
      ["python", "{'name': 'Ada', 'tags': ['a', 'b'], 'active': True}"],
    ];
    for (const [format, raw] of cases) {
      const expected = parseStructuredDocument(raw, format).value;
      const formatted = formatStructuredDocument(raw, { format });
      expect(formatted.ok).toBe(true);
      expect(formatted.text.split("\n").length).toBeGreaterThan(1);
      expect(parseStructuredDocument(formatted.text, format).value).toEqual(expected);

      const compact = minifyStructuredDocument(raw, { format });
      expect(compact.ok).toBe(true);
      expect(compact.text.includes("\n")).toBe(false);
      expect(parseStructuredDocument(compact.text, format).value).toEqual(expected);
    }
  });

  it("returns original text with diagnostics when formatting malformed input fails", () => {
    const raw = '{\n  "a": 1,\n  "b": \n}';
    for (const transformed of [
      formatStructuredDocument(raw, { format: "json" }),
      minifyStructuredDocument(raw, { format: "json" }),
      sortStructuredDocument(raw, { format: "json" }),
    ]) {
      expect(transformed.ok).toBe(false);
      expect(transformed.text).toBe(raw);
      expect(transformed.diagnostics.some((entry) => entry.severity === "error")).toBe(true);
    }
  });
});

describe("convertStructuredDocument", () => {
  it("converts JSON to YAML and TOML and back", () => {
    const doc = {
      name: "JSON4U",
      version: 2,
      features: ["json", "yaml", "toml"],
      server: { host: "localhost", ports: [80, 443] },
    };
    const json = JSON.stringify(doc);

    const yaml = convertStructuredDocument(json, "yaml");
    expect(yaml.ok).toBe(true);
    expect(parseStructuredDocument(yaml.text, "yaml").value).toEqual(doc);
    const yamlBack = convertStructuredDocument(yaml.text, "json", "yaml");
    expect(yamlBack.ok).toBe(true);
    expect(JSON.parse(yamlBack.text)).toEqual(doc);

    const toml = convertStructuredDocument(json, "toml");
    expect(toml.ok).toBe(true);
    expect(parseStructuredDocument(toml.text, "toml").value).toEqual(doc);
    const tomlBack = convertStructuredDocument(toml.text, "json", "toml");
    expect(tomlBack.ok).toBe(true);
    expect(JSON.parse(tomlBack.text)).toEqual(doc);
  });

  it("converts arrays of objects to CSV and CSV to JSON arrays of strings", () => {
    const records = [
      { name: "Ada", score: 10 },
      { name: "Bob", score: 20 },
    ];
    const csv = convertStructuredDocument(JSON.stringify(records), "csv");
    expect(csv.ok).toBe(true);
    expect(csv.text).toBe("name,score\nAda,10\nBob,20\n");
    const back = convertStructuredDocument(csv.text, "json");
    expect(back.ok).toBe(true);
    expect(JSON.parse(back.text)).toEqual([
      { name: "Ada", score: "10" },
      { name: "Bob", score: "20" },
    ]);

    const union = convertStructuredDocument(JSON.stringify([{ a: 1, b: 2 }, { b: 3, c: 4 }]), "csv");
    expect(union.ok).toBe(true);
    expect(union.text.split("\n")[0]).toBe("a,b,c");
    const autoDetected = convertStructuredDocument("name,age\nAda,30\n", "json");
    expect(autoDetected.ok).toBe(true);
    expect(JSON.parse(autoDetected.text)).toEqual([{ name: "Ada", age: "30" }]);
  });

  it("wraps non-object values under items when converting to TOML", () => {
    const arrayToml = convertStructuredDocument(
      JSON.stringify([
        { name: "one" },
        { name: "two" },
      ]),
      "toml"
    );
    expect(arrayToml.ok).toBe(true);
    expect(arrayToml.text).toContain("[[items]]");
    expect(parseStructuredDocument(arrayToml.text, "toml").value).toEqual({
      items: [{ name: "one" }, { name: "two" }],
    });

    const scalarToml = convertStructuredDocument('"hello"', "toml");
    expect(scalarToml.ok).toBe(true);
    expect(scalarToml.text.trim()).toBe('items = "hello"');
    expect(parseStructuredDocument(scalarToml.text, "toml").value).toEqual({ items: "hello" });
  });

  it("extracts mixed-log records when converting to JSON", () => {
    const log =
      '2026-12-16 10:00:00 INFO {"event":"start","id":1}\n' +
      '2026-12-16 10:00:01 WARN {"event":"stop","id":2}\n';
    const converted = convertStructuredDocument(log, "json");
    expect(converted.ok).toBe(true);
    expect(JSON.parse(converted.text)).toEqual([
      { event: "start", id: 1 },
      { event: "stop", id: 2 },
    ]);
  });

  it("reports clear diagnostics instead of throwing for invalid conversions", () => {
    const nullToml = convertStructuredDocument('{"a": null}', "toml");
    expect(nullToml.ok).toBe(false);
    expect(nullToml.text).toBe("");
    expect(
      nullToml.diagnostics.some((entry) => entry.severity === "error" && /null/i.test(entry.message))
    ).toBe(true);

    const plainText = convertStructuredDocument("just some words here", "json");
    expect(plainText.ok).toBe(false);
    expect(firstError(plainText)?.severity).toBe("error");

    const malformed = convertStructuredDocument('{"a": }', "yaml", "json");
    expect(malformed.ok).toBe(false);
    expect(malformed.text).toBe("");
    expect(malformed.diagnostics.some((entry) => entry.severity === "error" && entry.line === 1)).toBe(
      true
    );

    const unsupported = convertStructuredDocument("{}", "xml" as unknown as "json");
    expect(unsupported.ok).toBe(false);
    expect(unsupported.diagnostics.length).toBeGreaterThan(0);
  });
});

describe("serialization helpers and resilience", () => {
  it("serializes values consistently across formats and exposes editor hints", () => {
    const sample = { title: "Demo", count: 2, ok: true, tags: ["a", "b"], nested: { x: 1 } };
    for (const format of ["json", "yaml", "toml", "python", "javascript"] as const) {
      const serialized = serializeStructuredDocument(sample, format);
      const parsed = parseStructuredDocument(serialized, format);
      expect(parsed.ok).toBe(true);
      expect(parsed.value).toEqual(sample);
    }

    const records = [
      { a: 1, b: "x" },
      { a: 2, b: "y" },
    ];
    const jsonl = serializeStructuredDocument(records, "jsonl");
    expect(parseStructuredDocument(jsonl, "jsonl").value).toEqual(records);
    const csv = serializeStructuredDocument(records, "csv");
    expect(parseStructuredDocument(csv, "csv").value).toEqual([
      { a: "1", b: "x" },
      { a: "2", b: "y" },
    ]);
    expect(() => serializeStructuredDocument(records, "mixed-log")).toThrow(/Mixed log/i);

    expect(languageForFormat("json")).toBe("json");
    expect(languageForFormat("jsonl")).toBe("json");
    expect(languageForFormat("yaml")).toBe("yaml");
    expect(languageForFormat("toml")).toBe("toml");
    expect(languageForFormat("csv")).toBe("csv");
    expect(languageForFormat("python")).toBe("python");
    expect(languageForFormat("javascript")).toBe("javascript");
    expect(languageForFormat("mixed-log")).toBe("plaintext");
    expect(languageForFormat("text")).toBe("plaintext");
    expect(fileNameForFormat("yaml")).toBe("document.yaml");
    expect(fileNameForFormat("json", "data.txt")).toBe("data.json");
    expect(fileNameForFormat("python", "script")).toBe("script.py");
  });

  it("never throws for malformed user input across parse, transforms, and conversion", () => {
    const cases: Array<[StructuredFormat, string]> = [
      ["json", '{"a":'],
      ["jsonl", '{"a":1}\nnope\n{"b":2}\n'],
      ["yaml", "a:\n  b: [1, 2\n"],
      ["toml", "[server\nhost = 'x'\n"],
      ["csv", 'a,b\n"unterminated,2\n'],
      ["python", "{'a': (}"],
      ["javascript", "{a: function(})}"],
      ["mixed-log", "INFO nothing structured here\n"],
    ];

    for (const [format, malformed] of cases) {
      expect(() => parseStructuredDocument(malformed, format)).not.toThrow();
      const parsed = parseStructuredDocument(malformed, format);
      expect(Array.isArray(parsed.diagnostics)).toBe(true);
      for (const entry of parsed.diagnostics) {
        expect(entry.line).toBeGreaterThanOrEqual(1);
        expect(entry.column).toBeGreaterThanOrEqual(1);
      }
      expect(() => formatStructuredDocument(malformed, { format })).not.toThrow();
      expect(() => minifyStructuredDocument(malformed, { format })).not.toThrow();
      expect(() => sortStructuredDocument(malformed, { format })).not.toThrow();
      expect(() => convertStructuredDocument(malformed, "json", format)).not.toThrow();

      if (format === "mixed-log") {
        const unchanged = formatStructuredDocument(malformed, { format });
        expect(parsed.ok).toBe(false);
        expect(unchanged.ok).toBe(true);
        expect(unchanged.text).toBe(malformed);
        expect(unchanged.diagnostics.some((entry) => entry.severity === "info")).toBe(true);
        continue;
      }

      expect(parsed.ok).toBe(false);
      const formatted = formatStructuredDocument(malformed, { format });
      expect(formatted.ok).toBe(false);
      expect(formatted.text).toBe(malformed);
      expect(formatted.diagnostics.some((entry) => entry.severity === "error")).toBe(true);
      const converted = convertStructuredDocument(malformed, "json", format);
      expect(converted.ok).toBe(false);
      expect(converted.text).toBe("");
    }

    // Unknown runtime formats and non-string-ish inputs should not crash either.
    expect(() => parseStructuredDocument("{", { format: "unknown" as StructuredFormat })).not.toThrow();
    expect(() => detectStructuredFormat(undefined as unknown as string)).not.toThrow();
    expect(detectStructuredFormat(undefined as unknown as string)).toBe("text");
  });
});
