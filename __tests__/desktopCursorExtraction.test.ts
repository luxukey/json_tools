import {
  CURSOR_CONTEXT_CHARS,
  extractStructuredAtCursor,
  formatOriginNote,
  toExtractionSession,
} from "../desktop/lib/cursorExtraction";

describe("extractStructuredAtCursor — whole document", () => {
  test("returns the whole trimmed document for valid pretty JSON", () => {
    const text = '\n{\n  "a": 1,\n  "nested": {"b": 2}\n}\n';
    const cursor = text.indexOf('"b"') + 1;
    const result = extractStructuredAtCursor(text, cursor);

    expect(result).not.toBeNull();
    const trimmedStart = text.indexOf("{");
    const trimmedEnd = text.lastIndexOf("}") + 1;
    expect(result!.start).toBe(trimmedStart);
    expect(result!.end).toBe(trimmedEnd);
    expect(result!.sourceKind).toBe("document");
    expect(result!.label).toBe("JSON document");
    expect(result!.text).toBe(text.slice(trimmedStart, trimmedEnd));
    expect(result!.jsonText).toBe(result!.text);
    expect(result!.line).toBe(2);
    expect(result!.column).toBe(1);
    expect(result!.endLine).toBe(5);

    expect(result!.origin.line).toBe(4);
    const cursorLineStart = text.lastIndexOf("\n", cursor) + 1;
    expect(result!.origin.column).toBe(cursor - cursorLineStart + 1);
    expect(result!.origin.lineText).toBe('  "nested": {"b": 2}');
    expect(result!.contextBefore).toBe("\n");
    expect(result!.contextAfter).toBe("\n");
  });

  test("returns the whole trimmed document even when cursor is in a nested object", () => {
    const text = '  [1, {"a": 2}]  ';
    const cursor = text.indexOf('"a"') + 1;
    const result = extractStructuredAtCursor(text, cursor)!;
    expect(result.sourceKind).toBe("document");
    expect(result.label).toBe("JSON document");
    expect(result.start).toBe(text.indexOf("["));
    expect(result.end).toBe(text.lastIndexOf("]") + 1);
    expect(result.jsonText).toBe('[1, {"a": 2}]');
    expect(result.line).toBe(1);
    expect(result.column).toBe(3);
    expect(result.endLine).toBe(1);
  });

  test("treats a single pure JSON line as a document", () => {
    const text = '  {"id": 1}  ';
    const result = extractStructuredAtCursor(text, 5)!;
    expect(result.sourceKind).toBe("document");
    expect(result.jsonText).toBe('{"id": 1}');
    expect(result.start).toBe(2);
    expect(result.end).toBe(text.lastIndexOf("}") + 1);
  });
});

describe("extractStructuredAtCursor — JSONL", () => {
  const line1 = '  {"id": 1, "nested": {"x": "y"}}  ';
  const line2 = '{"id": 2, "name": "beta"}';
  const line3 = "[1, 2, 3]";
  const text = `${line1}\n${line2}\n${line3}\n`;

  test("extracts the entire trimmed row for a pure JSONL line with spaces", () => {
    const cursor = text.indexOf('"x"') + 1;
    const result = extractStructuredAtCursor(text, cursor)!;

    expect(result.sourceKind).toBe("jsonl");
    expect(result.label).toBe("JSONL line 1");
    const start = line1.indexOf("{");
    const end = line1.lastIndexOf("}") + 1;
    expect(result.start).toBe(start);
    expect(result.end).toBe(end);
    expect(result.jsonText).toBe('{"id": 1, "nested": {"x": "y"}}');
    expect(result.text).toBe(result.jsonText);
    expect(result.line).toBe(1);
    expect(result.column).toBe(start + 1);
    expect(result.endLine).toBe(1);
    expect(result.origin.line).toBe(1);
    expect(result.origin.column).toBe(cursor + 1);
    expect(result.origin.lineText).toBe(line1);
    expect(result.contextBefore).toBe("  ");
    expect(result.contextAfter).toBe(`  \n${line2}\n${line3}\n`);
  });

  test("extracts later rows and array rows with correct line numbers", () => {
    const cursor2 = text.indexOf('"name"') + 2;
    const row2 = extractStructuredAtCursor(text, cursor2)!;
    const line2Start = text.indexOf(line2);
    expect(row2.sourceKind).toBe("jsonl");
    expect(row2.label).toBe("JSONL line 2");
    expect(row2.jsonText).toBe(line2);
    expect(row2.start).toBe(line2Start);
    expect(row2.end).toBe(line2Start + line2.length);
    expect(row2.line).toBe(2);
    expect(row2.column).toBe(1);
    expect(row2.endLine).toBe(2);
    expect(row2.origin.line).toBe(2);
    expect(row2.origin.lineText).toBe(line2);
    expect(row2.origin.column).toBe(cursor2 - line2Start + 1);
    expect(row2.contextAfter).toBe(`\n${line3}\n`);

    const cursor3 = line3 ? text.indexOf("[1, 2, 3]") + 2 : 0;
    const row3 = extractStructuredAtCursor(text, cursor3)!;
    const line3Start = text.indexOf("[1, 2, 3]");
    expect(row3.sourceKind).toBe("jsonl");
    expect(row3.label).toBe("JSONL line 3");
    expect(row3.jsonText).toBe("[1, 2, 3]");
    expect(row3.start).toBe(line3Start);
    expect(row3.line).toBe(3);
    expect(row3.endLine).toBe(3);
    expect(row3.contextAfter).toBe("\n");
  });

  test("returns the full JSONL row even when the cursor is inside a nested object", () => {
    const rows = '{"a": {"b": 1}}\n{"c": 2}';
    const cursor = rows.indexOf('"b"') + 1;
    const result = extractStructuredAtCursor(rows, cursor)!;
    expect(result.sourceKind).toBe("jsonl");
    expect(result.label).toBe("JSONL line 1");
    expect(result.jsonText).toBe('{"a": {"b": 1}}');
    expect(result.start).toBe(0);
    expect(result.end).toBe('{"a": {"b": 1}}'.length);
  });

  test("cursor in leading/trailing whitespace of a pure row still returns the row", () => {
    const leading = extractStructuredAtCursor(text, 0)!;
    expect(leading.sourceKind).toBe("jsonl");
    expect(leading.label).toBe("JSONL line 1");
    expect(leading.jsonText).toBe('{"id": 1, "nested": {"x": "y"}}');

    // Offset at the end of line 1 (the newline character index) belongs to line 1.
    const trailing = extractStructuredAtCursor(text, line1.length)!;
    expect(trailing.sourceKind).toBe("jsonl");
    expect(trailing.label).toBe("JSONL line 1");
    expect(trailing.jsonText).toBe('{"id": 1, "nested": {"x": "y"}}');
  });

  test("handles CRLF line endings and raw lineText without terminators", () => {
    const crlf = 'log line\r\n{"a": 1}\r\nend\r\n';
    const rowStart = crlf.indexOf('{"a": 1}');
    const cursor = crlf.indexOf('"a"') + 1;
    const result = extractStructuredAtCursor(crlf, cursor)!;
    expect(result.sourceKind).toBe("jsonl");
    expect(result.label).toBe("JSONL line 2");
    expect(result.jsonText).toBe('{"a": 1}');
    expect(result.start).toBe(rowStart);
    expect(result.end).toBe(rowStart + '{"a": 1}'.length);
    expect(result.line).toBe(2);
    expect(result.column).toBe(1);
    expect(result.endLine).toBe(2);
    expect(result.origin.line).toBe(2);
    expect(result.origin.lineText).toBe('{"a": 1}');
    expect(result.origin.column).toBe(cursor - rowStart + 1);
  });
});

describe("extractStructuredAtCursor — embedded JSON in logs", () => {
  test("picks the smallest container around the cursor and keeps log context", () => {
    const prefix = "2026-01-01 INFO request id=42 payload=";
    const outer = '{"user":{"id":7,"name":"Ada"},"ok":true}';
    const inner = '{"id":7,"name":"Ada"}';
    const suffix = " done\n";
    const text = `${prefix}${outer}${suffix}`;
    const outerStart = text.indexOf("{");
    const innerStart = text.indexOf('{"id":7');
    const innerEnd = innerStart + inner.length;

    const cursor = text.indexOf('"id":7') + 2;
    const result = extractStructuredAtCursor(text, cursor)!;

    expect(result.sourceKind).toBe("embedded");
    expect(result.label).toBe("Embedded JSON on line 1");
    expect(result.start).toBe(innerStart);
    expect(result.end).toBe(innerEnd);
    expect(result.jsonText).toBe(inner);
    expect(result.text).toBe(inner);
    expect(result.line).toBe(1);
    expect(result.column).toBe(innerStart + 1);
    expect(result.endLine).toBe(1);
    expect(result.origin.line).toBe(1);
    expect(result.origin.column).toBe(cursor + 1);
    expect(result.origin.lineText).toBe(`${prefix}${outer}${suffix.trimEnd()}`);
    expect(result.contextBefore).toBe(text.slice(Math.max(0, innerStart - 120), innerStart));
    expect(result.contextBefore).toContain(prefix);
    expect(result.contextAfter).toBe(text.slice(
      innerEnd,
      Math.min(text.length, innerEnd + CURSOR_CONTEXT_CHARS)
    ));
    expect(result.contextAfter).toBe(',"ok":true} done\n');

    // Cursor inside the outer object but outside the nested object selects the outer object.
    const outerCursor = text.indexOf('"ok"') + 1;
    const outerResult = extractStructuredAtCursor(text, outerCursor)!;
    expect(outerResult.sourceKind).toBe("embedded");
    expect(outerResult.jsonText).toBe(outer);
    expect(outerResult.start).toBe(outerStart);
    expect(outerResult.end).toBe(outerStart + outer.length);
  });

  test("handles cursor in log prefix/suffix on the same line via nearest container", () => {
    const text = 'INFO payload={"a":1,"b":{"c":2}} done\n';
    const outer = '{"a":1,"b":{"c":2}}';
    const outerStart = text.indexOf("{");

    const beforeCursor = 3;
    const before = extractStructuredAtCursor(text, beforeCursor)!;
    expect(before.sourceKind).toBe("embedded");
    expect(before.jsonText).toBe(outer);
    expect(before.start).toBe(outerStart);
    expect(before.end).toBe(outerStart + outer.length);

    const afterCursor = text.indexOf("done") + 2;
    const after = extractStructuredAtCursor(text, afterCursor)!;
    expect(after.sourceKind).toBe("embedded");
    expect(after.jsonText).toBe(outer);
    expect(after.start).toBe(outerStart);
  });

  test("respects braces and escaped quotes inside JSON strings", () => {
    const json = '{"msg":"a } b \\"quoted\\" {","n":1}';
    const text = `INFO body=${json} tail\n`;
    const start = text.indexOf("{");
    const cursor = text.indexOf("quoted");
    const result = extractStructuredAtCursor(text, cursor)!;
    expect(result.sourceKind).toBe("embedded");
    expect(result.start).toBe(start);
    expect(result.end).toBe(start + json.length);
    expect(result.jsonText).toBe(json);
    expect(() => JSON.parse(result.jsonText)).not.toThrow();
  });

  test("extracts multiline embedded JSON with range and origin lines", () => {
    const text = [
      "INFO start",
      "payload: {",
      '  "a": 1,',
      '  "b": [2, 3]',
      "}",
      "end",
      "",
    ].join("\n");
    const cursor = text.indexOf('"a"') + 1;
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}") + 1;
    const expected = '{\n  "a": 1,\n  "b": [2, 3]\n}';

    const result = extractStructuredAtCursor(text, cursor)!;
    expect(result.sourceKind).toBe("embedded");
    expect(result.label).toBe("Embedded JSON on line 2");
    expect(result.start).toBe(start);
    expect(result.end).toBe(end);
    expect(result.jsonText).toBe(expected);
    expect(result.line).toBe(2);
    expect(result.column).toBe("payload: ".length + 1);
    expect(result.endLine).toBe(5);
    expect(result.origin.line).toBe(3);
    const line3Start = text.indexOf('  "a": 1,');
    expect(result.origin.column).toBe(cursor - line3Start + 1);
    expect(result.origin.lineText).toBe('  "a": 1,');
    expect(result.contextBefore).toBe("INFO start\npayload: ");
    expect(result.contextAfter).toBe("\nend\n");
  });

  test("picks the smallest nested container in multiline embedded JSON", () => {
    const text = 'INFO start\npayload: {\n  "a": 1,\n  "b": [2, 3]\n}\nend\n';
    const arrayStart = text.indexOf("[2, 3]");
    const cursor = text.indexOf("2, 3") + 2;
    const result = extractStructuredAtCursor(text, cursor)!;
    expect(result.sourceKind).toBe("embedded");
    expect(result.jsonText).toBe("[2, 3]");
    expect(result.start).toBe(arrayStart);
    expect(result.end).toBe(arrayStart + "[2, 3]".length);
    expect(result.line).toBe(4);
    expect(result.column).toBe(arrayStart - text.indexOf('  "b":') + 1);
    expect(result.endLine).toBe(4);
  });

  test("truncates contextBefore/contextAfter to 120 characters", () => {
    const json = '{"a":1}';
    const text = `${"x".repeat(200)} ${json} ${"y".repeat(200)}`;
    const start = text.indexOf("{");
    const end = start + json.length;
    const result = extractStructuredAtCursor(text, start + 2)!;
    expect(CURSOR_CONTEXT_CHARS).toBe(120);
    expect(result.sourceKind).toBe("embedded");
    expect(result.contextBefore).toBe(text.slice(start - 120, start));
    expect(result.contextBefore).toHaveLength(120);
    expect(result.contextAfter).toBe(text.slice(end, end + 120));
    expect(result.contextAfter).toHaveLength(120);
    expect(result.contextBefore.startsWith("x")).toBe(true);
    expect(result.contextAfter).toBe(` ${"y".repeat(119)}`);
    expect(result.contextAfter.startsWith(" y")).toBe(true);
  });
});

describe("extractStructuredAtCursor — boundaries, unicode, errors", () => {
  test("respects inclusive container boundaries and nearest whitespace fallback", () => {
    const text = 'log {"a":1} end';
    const start = text.indexOf("{");
    const end = start + '{"a":1}'.length;

    for (const cursor of [start, end, start - 1, end + 1]) {
      const result = extractStructuredAtCursor(text, cursor);
      expect(result).not.toBeNull();
      expect(result!.sourceKind).toBe("embedded");
      expect(result!.jsonText).toBe('{"a":1}');
      expect(result!.start).toBe(start);
      expect(result!.end).toBe(end);
    }
  });

  test("handles Unicode and emoji using JS UTF-16 offsets/columns", () => {
    const text = '日志: {"名称":"测试😀","n":1}';
    const json = '{"名称":"测试😀","n":1}';
    const cursor = text.indexOf("测试") + 1;
    const result = extractStructuredAtCursor(text, cursor)!;
    expect(result.sourceKind).toBe("embedded");
    expect(result.jsonText).toBe(json);
    expect(result.start).toBe(text.indexOf("{"));
    expect(result.end).toBe(text.length);
    expect(result.line).toBe(1);
    expect(result.column).toBe(text.indexOf("{") + 1);
    expect(result.origin.line).toBe(1);
    expect(result.origin.column).toBe(cursor + 1);
    expect(result.origin.lineText).toBe(text);
    // Emoji occupies two UTF-16 code units.
    expect(json.length).toBeGreaterThan([...json].length);
  });

  test("clamps out-of-range cursor offsets and never throws", () => {
    const text = '{"a":1}\n{"b":2}';
    const high = extractStructuredAtCursor(text, 9999)!;
    expect(high.sourceKind).toBe("jsonl");
    expect(high.label).toBe("JSONL line 2");
    expect(high.jsonText).toBe('{"b":2}');

    const negative = extractStructuredAtCursor(text, -50)!;
    expect(negative.sourceKind).toBe("jsonl");
    expect(negative.label).toBe("JSONL line 1");
    expect(negative.jsonText).toBe('{"a":1}');

    const nan = extractStructuredAtCursor(text, Number.NaN)!;
    expect(nan.label).toBe("JSONL line 1");
    expect(nan.origin.column).toBe(1);
  });

  test("returns null for non-JSON text, malformed containers and unrelated lines", () => {
    expect(extractStructuredAtCursor("just some log line\nno json here", 5)).toBeNull();
    expect(extractStructuredAtCursor("", 0)).toBeNull();
    expect(extractStructuredAtCursor("   \n  ", 1)).toBeNull();
    expect(extractStructuredAtCursor("prefix {bad json} suffix", 10)).toBeNull();
    const otherLine = 'oops\n{"a":1}\nplain';
    expect(
      extractStructuredAtCursor(otherLine, otherLine.indexOf("plain") + 1)
    ).toBeNull();
  });
});

describe("extraction session and origin note helpers", () => {
  const text = '  {"id":1}  \n{"id":2}';
  const cursor = text.indexOf('"id":1') + 1;
  const extraction = extractStructuredAtCursor(text, cursor)!;

  test("builds a session payload for opening a new tab", () => {
    expect(toExtractionSession(extraction, "app.log")).toEqual({
      title: "app.log · JSONL line 1",
      text: '{"id":1}',
      originLine: 1,
      originColumn: cursor + 1,
      sourceKind: "jsonl",
    });
    expect(toExtractionSession(extraction)).toEqual({
      title: "JSONL line 1",
      text: '{"id":1}',
      originLine: 1,
      originColumn: cursor + 1,
      sourceKind: "jsonl",
    });
  });

  test("formats origin notes in Chinese and English with optional document name", () => {
    const column = cursor + 1;
    expect(formatOriginNote(extraction, true, "app.log")).toBe(
      `来自 app.log 第 1 行，第 ${column} 列`
    );
    expect(formatOriginNote(extraction, true)).toBe(
      `来自文档第 1 行，第 ${column} 列`
    );
    expect(formatOriginNote(extraction, false, "app.log")).toBe(
      `From app.log line 1, column ${column}`
    );
    expect(formatOriginNote(extraction, false)).toBe(
      `From document line 1, column ${column}`
    );
  });
});
