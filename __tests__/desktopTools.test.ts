import { convertText } from "../desktop/lib/converters";
import { extractJsonAtCursor, parseJsonLines, runYq } from "../desktop/lib/structured";
import { buildPageOutline } from "../desktop/lib/largeFileOutline";

describe("desktop conversion and tools", () => {
  test("round-trips JSON through YAML and TOML", () => {
    const source = JSON.stringify({ name: "demo", count: 2, nested: { ok: true }, tags: ["a", "b"] }, null, 2);
    const yaml = convertText(source, "json", "yaml");
    expect(yaml.error).toBeUndefined();
    expect(yaml.text).toContain("name: demo");
    const fromYaml = convertText(yaml.text, "yaml", "json");
    expect(fromYaml.error).toBeUndefined();
    expect(JSON.parse(fromYaml.text)).toEqual(JSON.parse(source));

    const toml = convertText(source, "json", "toml");
    expect(toml.error).toBeUndefined();
    expect(toml.text).toContain("name = \"demo\"");
    const fromToml = convertText(toml.text, "toml", "json");
    expect(fromToml.error).toBeUndefined();
    expect(JSON.parse(fromToml.text)).toEqual(JSON.parse(source));
  });

  test("imports and exports CSV with quoted commas and warns on irregular rows", () => {
    const csv = 'name,note\n"Ada, L","line ""quoted"""\n';
    const json = convertText(csv, "csv", "json");
    expect(json.error).toBeUndefined();
    expect(JSON.parse(json.text)).toEqual([{ name: "Ada, L", note: 'line "quoted"' }]);

    const irregular = convertText('[{"a":1,"b":{"c":2}},{"a":2}]', "json", "csv");
    expect(irregular.error).toBeUndefined();
    expect(irregular.warnings.length).toBeGreaterThan(0);
    expect(irregular.text.split("\n")[0]).toBe("a,b");

    const noHeader = convertText(csv, "csv", "json", { withHeader: false });
    expect(JSON.parse(noHeader.text)).toEqual([["name", "note"], ["Ada, L", 'line "quoted"']]);
  });

  test("keeps YAML comments as a warning while converting", () => {
    const yaml = convertText("# keep me\nname: demo\n", "yaml", "json");
    expect(yaml.error).toBeUndefined();
    expect(JSON.parse(yaml.text)).toEqual({ name: "demo" });
    expect(yaml.warnings.join(" ")).toMatch(/comment/i);
  });

  test("parses JSONL records and extracts embedded JSON near the cursor", () => {
    const parsed = parseJsonLines('{"id":1}\nnot json\n{"id":2}');
    expect(parsed.validCount).toBe(2);
    expect(parsed.invalidCount).toBe(1);
    expect(parsed.records[2].value).toEqual({ id: 2 });

    const log = 'prefix {"event":"a","n":1} suffix\nnext {"event":"b","n":2}';
    const cursorB = log.indexOf('"b"');
    const extracted = extractJsonAtCursor(log, cursorB);
    expect(extracted.ok).toBe(true);
    if (extracted.ok) expect(extracted.json.value).toEqual({ event: "b", n: 2 });
  });

  test("evaluates the local yq subset", () => {
    const yaml = "object:\n  int: 42\n  list:\n    - a\n    - b\nname: demo\n";
    expect(runYq(yaml, ".object.int")).toMatchObject({ text: "42" });
    expect(runYq(yaml, ".object.list[]")).toMatchObject({ text: "- a\n- b" });
    expect(runYq(yaml, ".object.list | length")).toMatchObject({ text: "2" });
    expect(runYq(yaml, "keys")).toMatchObject({ text: "- name\n- object" });
    expect(runYq(yaml, "").error).toBeTruthy();
    expect(runYq(yaml, ".missing.deep").text).toBe("null");
  });

  test("builds a bounded page outline without parsing the whole document", () => {
    const page =
      '{\n  "alpha": 1,\n  "beta": "hello",\n  "nested": {\n    "escaped\\"key": [1, 2, 3]\n  }\n}';
    const outline = buildPageOutline(page);
    expect(outline).toEqual([
      { line: 2, key: "alpha", kind: "number", preview: "1" },
      { line: 3, key: "beta", kind: "string", preview: "hello" },
      { line: 4, key: "nested", kind: "object", preview: "{" },
      { line: 5, key: 'escaped"key', kind: "array", preview: "[1, 2, 3]" },
    ]);
    expect(buildPageOutline(page, 2)).toHaveLength(2);
  });
});
