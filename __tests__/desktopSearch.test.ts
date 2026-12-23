import { toJsonPointer } from "@/lib/idgen";
import { parseJSON } from "@/lib/parser";
import { getViewState, searchInView } from "@/lib/worker/stores/viewStore";

test("desktop search accepts RFC 6901 paths along with keys and values", () => {
  getViewState().setTree(parseJSON('{"a/b":{"x.y":{"~":{"中文":"needle"}}},"other":{"中文":"other"}}'));

  const path = "/a~1b/x.y/~0/中文";
  const [match] = searchInView(path, true);
  expect(toJsonPointer(match.id)).toBe(path);
  expect(searchInView("x.y", true).map((entry) => toJsonPointer(entry.id))).toContain("/a~1b/x.y");
  expect(searchInView("needle", true)[0]).toMatchObject({ id: match.id, revealTarget: "value" });
});
