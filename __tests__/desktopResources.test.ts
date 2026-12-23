import { parseJSON } from "@/lib/parser";
import { createGraph, createTable, getViewState } from "@/lib/worker/stores/viewStore";
import { maxDocumentText, permitsPaste, shouldPauseAnalysis } from "../desktop/workspaceResources";

test("large pastes respect both the active document and workspace budgets", () => {
  expect(permitsPaste(1000, 1100, 200, 120, 0)).toBe(false);
  expect(permitsPaste(1000, 1100, 200, 120, 30)).toBe(true);
  expect(permitsPaste(maxDocumentText, Infinity, maxDocumentText, 10, 0)).toBe(false);
  // Existing edits can still be replaced or reduced after the system lowers its budget.
  expect(permitsPaste(1000, 0, 1000, 120, 120)).toBe(true);
});

test("warning keeps structured features up to 10 MiB and critical pauses analysis", () => {
  const MiB = 1024 * 1024;
  expect(shouldPauseAnalysis("normal", 8 * MiB)).toBe(false);
  expect(shouldPauseAnalysis("warning", 100)).toBe(false);
  expect(shouldPauseAnalysis("warning", 1 * MiB)).toBe(false);
  expect(shouldPauseAnalysis("warning", 8 * MiB)).toBe(false);
  expect(shouldPauseAnalysis("warning", 10 * MiB)).toBe(false);
  expect(shouldPauseAnalysis("warning", 10 * MiB + 1)).toBe(true);
  expect(shouldPauseAnalysis("critical", 100)).toBe(true);
  expect(shouldPauseAnalysis("normal", 11 * MiB)).toBe(true);
});

test("view jobs skip stale document versions and send only the renderable graph", () => {
  const tree = parseJSON('{"a":{"b":1}}');
  getViewState().setTree(tree);
  const version = tree.version!;

  expect(createGraph(false, version - 1)).toBeUndefined();
  expect(createTable(version - 1)).toBeUndefined();
  expect(Object.keys(createGraph(false, version)!).sort()).toEqual(["levelMeta", "renderable", "viewport"]);
});
