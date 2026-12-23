import { compareDocuments } from "@/lib/worker/command/compareDocuments";

test("compares decimal numbers exactly and ignores key order and whitespace", () => {
  const same = compareDocuments(
    '{"items":[9007199254740993,1.00e0,-0],"a/b":true}',
    '{"a/b": true, "items": [9007199254740993, 1, 0.0]}',
    "structure",
  );
  expect(same).toMatchObject({ mode: "structure", total: 0 });
  const changed = compareDocuments(
    '{"items":[9007199254740993,1],"a/b":true}',
    '{"items":[9007199254740992,1],"a/b":false}',
    "structure",
  );
  expect(changed.differences.map((entry) => entry.path)).toEqual(["/items/0", "/a~1b"]);
});

test("keeps array order and reports invalid or ambiguous structure as text", () => {
  expect(compareDocuments("[2,1]", "[1,2]", "structure").total).toBe(2);
  expect(compareDocuments("", "null", "structure")).toMatchObject({ mode: "text", fallback: "invalid" });
  expect(compareDocuments('{"x":1,"x":2}', '{"x":2}', "structure")).toMatchObject({
    mode: "text",
    fallback: "duplicate",
  });
});

test("reports RFC 6901 paths with whitespace, percent signs, slashes and tildes", () => {
  const left = JSON.stringify({ "键　%/~": 1 });
  const right = JSON.stringify({ "键　%/~": 2 });
  expect(compareDocuments(left, right, "structure").differences[0].path).toBe("/键　%~1~0");
});
