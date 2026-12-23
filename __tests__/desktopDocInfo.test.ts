import { describe, expect, it } from "vitest";
import {
  computeDocumentInfo,
  detectFormat,
  formatBytes,
  utf8ByteLength,
} from "../desktop/lib/docInfo";

describe("computeDocumentInfo", () => {
  it("computes exact stats for a JSON object", () => {
    const text = `{
  "name": "Ada",
  "age": 36,
  "active": true,
  "score": 9.5,
  "meta": null,
  "tags": ["a", "b"],
  "nested": { "x": 1, "y": false }
}`;
    const info = computeDocumentInfo(text);
    expect(info.format).toBe("json");
    expect(info.valid).toBe(true);
    expect(info.rootType).toBe("object");
    expect(info.chars).toBe(text.length);
    expect(info.bytes).toBe(new TextEncoder().encode(text).length);
    expect(info.lines).toBe(9);
    expect(info.nodes).toBe(12);
    expect(info.maxDepth).toBe(3);
    expect(info.objects).toBe(2);
    expect(info.arrays).toBe(1);
    expect(info.strings).toBe(3);
    expect(info.numbers).toBe(3);
    expect(info.booleans).toBe(2);
    expect(info.nulls).toBe(1);
    expect(info.keys).toBe(9);
    expect(info.topLevelKeys).toEqual(["name", "age", "active", "score", "meta", "tags", "nested"]);
    expect(info.arrayLength).toBeUndefined();
    expect(info.firstLine).toBe("{");
  });

  it("computes exact stats for a JSON array root", () => {
    const info = computeDocumentInfo('[1, "two", [true, null], { "k": 3.5 }]');
    expect(info.format).toBe("json");
    expect(info.valid).toBe(true);
    expect(info.rootType).toBe("array");
    expect(info.nodes).toBe(8);
    expect(info.maxDepth).toBe(3);
    expect(info.objects).toBe(1);
    expect(info.arrays).toBe(2);
    expect(info.strings).toBe(1);
    expect(info.numbers).toBe(2);
    expect(info.booleans).toBe(1);
    expect(info.nulls).toBe(1);
    expect(info.keys).toBe(1);
    expect(info.topLevelKeys).toBeNull();
    expect(info.arrayLength).toBe(4);
  });

  it("handles scalar JSON roots", () => {
    const str = computeDocumentInfo('"hello"');
    expect(str.valid).toBe(true);
    expect(str.rootType).toBe("string");
    expect(str.nodes).toBe(1);
    expect(str.strings).toBe(1);
    expect(str.maxDepth).toBe(1);

    const num = computeDocumentInfo("42");
    expect(num.rootType).toBe("number");
    expect(num.numbers).toBe(1);

    const bool = computeDocumentInfo("true");
    expect(bool.rootType).toBe("boolean");
    expect(bool.booleans).toBe(1);

    const nil = computeDocumentInfo("null");
    expect(nil.rootType).toBe("null");
    expect(nil.nulls).toBe(1);
    expect(nil.nodes).toBe(1);
  });

  it("treats a JSON string containing braces as a string root", () => {
    const info = computeDocumentInfo('"{\\"a\\": 1}"');
    expect(info.valid).toBe(true);
    expect(info.rootType).toBe("string");
    expect(info.nodes).toBe(1);
    expect(info.objects).toBe(0);
    expect(info.strings).toBe(1);
    expect(info.keys).toBe(0);
    expect(info.topLevelKeys).toBeNull();
  });

  it("handles empty input", () => {
    const info = computeDocumentInfo("");
    expect(info.valid).toBe(false);
    expect(info.rootType).toBe("invalid");
    expect(info.format).toBe("text");
    expect(info.bytes).toBe(0);
    expect(info.chars).toBe(0);
    expect(info.lines).toBe(0);
    expect(info.nodes).toBe(0);
    expect(info.maxDepth).toBe(0);
    expect(info.keys).toBe(0);
    expect(info.topLevelKeys).toBeNull();
    expect(info.firstLine).toBeUndefined();
  });

  it("counts UTF-8 multibyte bytes separately from characters", () => {
    const text = '{"emoji":"😀","zh":"中文"}';
    const info = computeDocumentInfo(text);
    expect(info.chars).toBe(text.length);
    expect(info.bytes).toBe(utf8ByteLength(text));
    expect(info.bytes).toBeGreaterThan(info.chars);
    expect(utf8ByteLength("中文")).toBe(6);
    expect(utf8ByteLength("😀")).toBe(4);
  });

  it("counts lines with CRLF and trailing newlines", () => {
    const crlf = '{\r\n"a": 1\r\n}';
    const info = computeDocumentInfo(crlf);
    expect(info.lines).toBe(3);
    expect(info.valid).toBe(true);
    expect(info.chars).toBe(crlf.length);

    expect(computeDocumentInfo("").lines).toBe(0);
    expect(computeDocumentInfo("single").lines).toBe(1);
    expect(computeDocumentInfo("a\r\nb\r\n").lines).toBe(3);
    expect(computeDocumentInfo("a\nb").lines).toBe(2);
  });

  it("reports invalid JSON without throwing", () => {
    const info = computeDocumentInfo('{ "a": 1, }');
    expect(info.format).toBe("json");
    expect(info.valid).toBe(false);
    expect(info.rootType).toBe("invalid");
    expect(info.nodes).toBe(0);
    expect(info.maxDepth).toBe(0);
    expect(info.keys).toBe(0);

    const text = computeDocumentInfo("plain text\nsecond line");
    expect(text.valid).toBe(false);
    expect(text.rootType).toBe("invalid");
    expect(text.format).toBe("text");
    expect(text.lines).toBe(2);
    expect(text.chars).toBe("plain text\nsecond line".length);
  });

  it("computes JSONL stats and mixed root types", () => {
    const info = computeDocumentInfo('{"id":1,"ok":true}\n{"id":2,"ok":false,"note":null}');
    expect(info.format).toBe("jsonl");
    expect(info.valid).toBe(true);
    expect(info.rootType).toBe("object");
    expect(info.lines).toBe(2);
    expect(info.nodes).toBe(7);
    expect(info.objects).toBe(2);
    expect(info.numbers).toBe(2);
    expect(info.booleans).toBe(2);
    expect(info.nulls).toBe(1);
    expect(info.keys).toBe(3);
    expect(info.maxDepth).toBe(2);

    const mixed = computeDocumentInfo('{"a":1}\n[1,2]');
    expect(mixed.format).toBe("jsonl");
    expect(mixed.valid).toBe(true);
    expect(mixed.rootType).toBe("mixed");
  });

  it("detects formats from options, file names and content", () => {
    expect(computeDocumentInfo('{"a":1}', { formatHint: "json" }).format).toBe("json");
    expect(computeDocumentInfo("a: 1\nb: 2", { formatHint: "yaml" }).format).toBe("yaml");
    expect(computeDocumentInfo("a: 1", { fileName: "config.yml" }).format).toBe("yaml");
    expect(computeDocumentInfo('{"a":1}', { fileName: "data.json" }).format).toBe("json");
    expect(computeDocumentInfo("id,name\n1,Ada", { formatHint: "text" }).format).toBe("csv");

    expect(detectFormat("name: Ada\nitems:\n  - one")).toBe("yaml");
    expect(detectFormat('[package]\nname = "demo"')).toBe("toml");
    expect(detectFormat("id,name\n1,Ada")).toBe("csv");
    expect(detectFormat("config = {\n  'name': 'Ada',\n  'enabled': True,\n}")).toBe("python");
    expect(detectFormat("export default {\n  name: 'Ada',\n};")).toBe("javascript");
    expect(detectFormat('2026-01-01 INFO start\n2026-01-01 INFO payload {"ok":true}\nplain line')).toBe(
      "mixed-log",
    );
    expect(detectFormat('{"a":1}\n{"b":2}')).toBe("jsonl");
    expect(detectFormat("just some words")).toBe("text");
  });
});

describe("formatBytes", () => {
  it("formats bytes with binary units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-10)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KiB");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MiB");
    expect(formatBytes(1024 * 1024 * 3)).toBe("3.0 MiB");
    expect(formatBytes(Number.NaN)).toBe("0 B");
  });
});
