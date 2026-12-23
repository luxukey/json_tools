import { compareText } from "@/lib/compare";
import { toJsonPointer } from "@/lib/idgen/pointer";
import { getChildrenKeys, getRawValue, parseJSON, type Node, type Tree } from "@/lib/parser";
import { createScanner } from "jsonc-parser";

export type CompareMode = "structure" | "text";

interface Span {
  offset: number;
  length: number;
}

export interface DocumentDifference {
  path?: string;
  left?: Span;
  right?: Span;
}

interface CompareResult {
  mode: CompareMode;
  fallback?: "invalid" | "duplicate" | "complex";
  total: number;
  differences: DocumentDifference[];
}

export const comparisonTextLimit = 2 * 1024 * 1024;
const maxDisplayedDifferences = 500;

function structureFits(text: string) {
  const scanner = createScanner(text, true);
  let depth = 0;
  let tokens = 0;
  scanner.scan();
  while (scanner.getTokenLength() > 0) {
    const character = text[scanner.getTokenOffset()];
    if (character === "[" || character === "{") depth++;
    if (character === "]" || character === "}") depth--;
    if (++tokens > 100_000 || depth > 128) return false;
    scanner.scan();
  }
  return true;
}

// Preserve exact decimal semantics even when a value does not fit in a JS number.
function decimal(token: string): string {
  const [, sign, integer, fractional = "", exponent = "0"] = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(token)!;
  const digits = (integer + fractional).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const power = BigInt(exponent) + BigInt(digits.length - significant.length - fractional.length);
  return `${sign}${significant}e${power}`;
}

function sameScalar(a: Node, b: Node) {
  if (a.type !== b.type) return false;
  if (a.type === "number") {
    const left = getRawValue(a)!;
    const right = getRawValue(b)!;
    return left === right || decimal(left) === decimal(right);
  }
  return a.value === b.value;
}

function compareStructures(left: Tree, right: Tree): CompareResult {
  const differences: DocumentDifference[] = [];
  const queue: { left?: Node; right?: Node }[] = [{ left: left.root(), right: right.root() }];
  let total = 0;

  const span = (node: Node | undefined) => node && { offset: node.offset, length: node.length };

  while (queue.length) {
    const { left: a, right: b } = queue.pop()!;
    if (a && b && a.type === b.type && (a.type === "array" || a.type === "object")) {
      const keys = [...new Set([...getChildrenKeys(a), ...getChildrenKeys(b)])];
      for (let i = keys.length - 1; i >= 0; i--) {
        queue.push({ left: left.getChild(a, keys[i]), right: right.getChild(b, keys[i]) });
      }
    } else if (!a || !b || !sameScalar(a, b)) {
      total++;
      if (differences.length < maxDisplayedDifferences) {
        differences.push({ path: toJsonPointer((a ?? b)!.id), left: span(a), right: span(b) });
      }
    }
  }
  return { mode: "structure", total, differences };
}

export function compareDocuments(left: string, right: string, mode: CompareMode): CompareResult {
  if (left.length > comparisonTextLimit || right.length > comparisonTextLimit) {
    throw new Error("The inputs exceed the comparison limit.");
  }
  let fallback: CompareResult["fallback"];
  if (mode === "structure") {
    if (!structureFits(left) || !structureFits(right)) {
      fallback = "complex";
    } else {
      const a = parseJSON(left);
      const b = parseJSON(right);
      if (!a.valid() || !b.valid()) fallback = "invalid";
      else if (a.duplicateKeys?.length || b.duplicateKeys?.length) fallback = "duplicate";
      else return compareStructures(a, b);
    }
  }
  const differences = compareText(left, right);
  return {
    mode: "text",
    fallback,
    total: differences.length,
    differences: differences.slice(0, maxDisplayedDifferences),
  };
}
