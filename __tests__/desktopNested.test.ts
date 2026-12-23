import { describe, expect, it } from "vitest";
import { findNestedJsonStrings } from "../desktop/lib/structured";

describe("findNestedJsonStrings", () => {
  it("finds nested JSON objects and arrays with pointer and path", () => {
    const input = JSON.stringify({
      plain: "hello",
      payload: JSON.stringify({ a: 1, nested: JSON.stringify([1, 2]) }),
      weird: { "a/b~c": "[\"x\"]" },
    });
    const result = findNestedJsonStrings(input);
    expect(result.error).toBeUndefined();
    expect(result.truncated).toBe(false);
    expect(result.entries.map((entry) => entry.path)).toEqual([
      "$.payload",
      '$.weird["a/b~c"]',
    ]);
    expect(result.entries[0].pointer).toBe("/payload");
    expect(result.entries[1].pointer).toBe("/weird/a~1b~0c");
    expect(JSON.parse(result.entries[0].text)).toEqual({ a: 1, nested: "[1,2]" });
  });

  it("handles root strings and ignores non-object JSON strings", () => {
    expect(findNestedJsonStrings(JSON.stringify("[1,2]")).entries[0].pointer).toBe("");
    expect(findNestedJsonStrings(JSON.stringify({ n: "42", bad: "{oops" })).entries).toEqual([]);
  });

  it("reports parse errors and enforces the result limit", () => {
    expect(findNestedJsonStrings("{oops").error).toBeTruthy();
    const input = JSON.stringify(Array.from({ length: 6 }, (_, i) => JSON.stringify({ i })));
    const result = findNestedJsonStrings(input, 3);
    expect(result.entries).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });
});
