import { convertText } from "./converters";

// ---------------------------------------------------------------------------
// JSON Lines
// ---------------------------------------------------------------------------

export interface LineRecord {
  line: number;
  text: string;
  valid: boolean;
  error?: string;
  value?: unknown;
}

export interface ParsedJsonLines {
  records: LineRecord[];
  validCount: number;
  invalidCount: number;
  warnings: string[];
}

export function parseJsonLines(input: string): {
  records: LineRecord[];
  validCount: number;
  invalidCount: number;
  warnings: string[];
} {
  const records: LineRecord[] = [];
  const warnings: string[] = [];

  if (typeof input !== "string" || input.length === 0) {
    return { records, validCount: 0, invalidCount: 0, warnings };
  }

  const normalized = input.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r\n|\n|\r/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    const lineNo = i + 1;
    try {
      const value: unknown = JSON.parse(raw);
      records.push({ line: lineNo, text: raw, valid: true, value });
      if (Array.isArray(value)) {
        warnings.push(
          `Line ${lineNo}: parsed value is a JSON array; JSON Lines records are typically objects.`
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      records.push({
        line: lineNo,
        text: raw,
        valid: false,
        error: `Line ${lineNo}: ${message}`,
      });
    }
  }

  const validCount = records.filter((record) => record.valid).length;
  const invalidCount = records.length - validCount;
  return { records, validCount, invalidCount, warnings };
}

export function recordToJsonText(record: LineRecord): string {
  if (!record) {
    throw new Error("Cannot convert an empty record.");
  }
  if (!record.valid) {
    throw new Error(
      record.error
        ? `Cannot convert invalid record: ${record.error}`
        : `Cannot convert invalid JSON record on line ${record.line}.`
    );
  }

  if (record.value === undefined) {
    try {
      const parsed: unknown = JSON.parse(record.text);
      return JSON.stringify(parsed, null, 2);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Cannot convert record on line ${record.line}: ${record.error ?? message}`
      );
    }
  }

  const text = JSON.stringify(record.value, null, 2);
  if (text === undefined) {
    throw new Error(`Record on line ${record.line} has no JSON representation.`);
  }
  return text;
}

// ---------------------------------------------------------------------------
// JSON fragment extraction
// ---------------------------------------------------------------------------

export interface NestedJsonString {
  /** JSON Pointer to the string value (empty string means the root itself). */
  pointer: string;
  /** Human-readable path, e.g. $.payload.body */
  path: string;
  /** Original string content. */
  value: string;
  /** Pretty-printed parsed JSON. */
  text: string;
}

export interface NestedJsonSearchResult {
  entries: NestedJsonString[];
  error?: string;
  truncated: boolean;
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function formatPath(parent: string, segment: string | number, isRoot: boolean): string {
  if (typeof segment === "number") return `${parent}[${segment}]`;
  if (isRoot) return /^[A-Za-z_$][\w$]*$/.test(segment) ? `$.${segment}` : `$[${JSON.stringify(segment)}]`;
  return /^[A-Za-z_$][\w$]*$/.test(segment) ? `${parent}.${segment}` : `${parent}[${JSON.stringify(segment)}]`;
}

/**
 * Find string values in a JSON document that themselves contain a serialized
 * JSON object or array. Useful for inspecting nested JSON strings.
 */
export function findNestedJsonStrings(input: string, maxEntries = 200): NestedJsonSearchResult {
  const limit = Math.max(1, Math.floor(maxEntries));
  let root: unknown;
  try {
    root = JSON.parse(input);
  } catch (err) {
    return { entries: [], error: err instanceof Error ? err.message : String(err), truncated: false };
  }
  const entries: NestedJsonString[] = [];
  let truncated = false;

  const visit = (value: unknown, pointer: string, path: string, depth: number): void => {
    if (entries.length >= limit) {
      truncated = true;
      return;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (parsed !== null && typeof parsed === "object") {
            entries.push({ pointer, path: path || "$", value, text: JSON.stringify(parsed, null, 2) });
          }
        } catch {
          // Not valid JSON; ignore as a nested string candidate.
        }
      }
      return;
    }
    if (depth > 64 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        visit(value[index], `${pointer}/${index}`, formatPath(path || "$", index, false), depth + 1);
        if (entries.length >= limit) {
          truncated = true;
          break;
        }
      }
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      visit(
        child,
        `${pointer}/${escapePointer(key)}`,
        path === "" ? formatPath("$", key, true) : formatPath(path, key, false),
        depth + 1,
      );
      if (entries.length >= limit) {
        truncated = true;
        break;
      }
    }
  };

  visit(root, "", "$", 0);
  return { entries, truncated };
}

export interface ExtractedJson {
  start: number;
  end: number;
  text: string;
  value: unknown;
}

interface JsonSpan {
  start: number;
  end: number;
}

function findBalancedJsonSpans(input: string): JsonSpan[] {
  const spans: JsonSpan[] = [];
  const stack: { ch: "{" | "["; index: number }[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (stack.length === 0) {
      if (ch === "{" || ch === "[") stack.push({ ch, index: i });
      i++;
      continue;
    }

    if (ch === '"') {
      i++;
      let closed = false;
      while (i < input.length) {
        if (input[i] === "\\") {
          i += 2;
          continue;
        }
        if (input[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) break;
      continue;
    }

    if (ch === "{" || ch === "[") {
      stack.push({ ch, index: i });
      i++;
      continue;
    }

    if (ch === "}" || ch === "]") {
      const top = stack[stack.length - 1];
      const expected = top.ch === "{" ? "}" : "]";
      if (ch === expected) {
        stack.pop();
        spans.push({ start: top.index, end: i + 1 });
      } else {
        // Mismatched delimiter: abandon the invalid container and keep scanning
        // for later, independent fragments.
        stack.length = 0;
      }
    }
    i++;
  }

  return spans;
}

function collectValidFragments(input: string): ExtractedJson[] {
  const spans = findBalancedJsonSpans(input);
  const fragments: ExtractedJson[] = [];
  for (const span of spans) {
    const text = input.slice(span.start, span.end);
    try {
      const value: unknown = JSON.parse(text);
      fragments.push({ start: span.start, end: span.end, text, value });
    } catch {
      // Not valid JSON (for example `{not json}` in a log line); skip it.
    }
  }
  // Outermost fragments first for equal/containing positions.
  fragments.sort((a, b) => a.start - b.start || b.end - a.end);
  return fragments;
}

export function extractAllJsonFragments(input: string): ExtractedJson[] {
  if (typeof input !== "string" || input.length === 0) return [];
  const fragments = collectValidFragments(input);
  const selected: ExtractedJson[] = [];
  let lastEnd = -1;
  for (const fragment of fragments) {
    if (fragment.start < lastEnd) continue; // nested inside an already selected fragment
    selected.push(fragment);
    lastEnd = fragment.end;
  }
  return selected;
}

export function extractJsonAtCursor(
  input: string,
  cursor: number
):
  | { ok: true; json: ExtractedJson }
  | { ok: false; error: string } {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, error: "Input is empty." };
  }

  const fragments = collectValidFragments(input);
  if (fragments.length === 0) {
    return { ok: false, error: "No valid JSON object or array was found." };
  }

  const pos = Math.max(0, Math.min(Math.trunc(cursor), input.length));

  // Fragments are sorted by start ascending, end descending. The first
  // fragment whose span contains the cursor is the outermost one.
  const containing = fragments.filter(
    (fragment) => fragment.start <= pos && pos <= fragment.end
  );
  if (containing.length > 0) {
    return { ok: true, json: containing[0] };
  }

  let best: ExtractedJson | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const fragment of fragments) {
    let distance: number;
    if (pos < fragment.start) distance = fragment.start - pos;
    else if (pos > fragment.end) distance = pos - fragment.end;
    else distance = 0;
    if (distance < bestDistance) {
      best = fragment;
      bestDistance = distance;
    }
  }

  if (!best) {
    return { ok: false, error: "No valid JSON object or array was found." };
  }
  return { ok: true, json: best };
}

// ---------------------------------------------------------------------------
// Local yq-like query subset
// ---------------------------------------------------------------------------

export interface YqResult {
  text: string;
  error?: string;
}

type YqStep =
  | { type: "key"; key: string }
  | { type: "index"; index: number }
  | { type: "iterate" };

type YqStage =
  | { type: "identity" }
  | { type: "path"; steps: YqStep[] }
  | { type: "keys" }
  | { type: "length" };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeYqType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function splitYqExpression(expression: string): string[] {
  const parts: string[] = [];
  let depthBracket = 0;
  let depthParen = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;

  for (let i = 0; i < expression.length; i++) {
    const ch = expression[i];
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "\\") i++;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "|" && depthBracket === 0 && depthParen === 0) {
      parts.push(expression.slice(start, i));
      start = i + 1;
    }
    if (depthBracket < 0 || depthParen < 0) {
      throw new Error(`Unsupported yq expression: unbalanced delimiters in "${expression}".`);
    }
  }

  if (inSingle || inDouble) {
    throw new Error(`Unsupported yq expression: unterminated quote in "${expression}".`);
  }
  if (depthBracket !== 0 || depthParen !== 0) {
    throw new Error(`Unsupported yq expression: unbalanced delimiters in "${expression}".`);
  }

  parts.push(expression.slice(start));
  return parts;
}

function findYqBracketClose(text: string, start: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "]") {
      return i;
    }
  }
  return -1;
}

function parseYqBracketKey(inner: string, expression: string): string {
  if (inner.length >= 2 && inner.startsWith('"') && inner.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(inner);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall through to the error below.
    }
  }
  if (inner.length >= 2 && inner.startsWith("'") && inner.endsWith("'")) {
    return inner.slice(1, -1).replace(/''/g, "'");
  }
  throw new Error(
    `Unsupported yq expression "${expression}": unsupported bracket key ${inner}.`
  );
}

function parseYqPathSteps(pathExpr: string, expression: string): YqStep[] {
  const steps: YqStep[] = [];
  let i = 0;
  const n = pathExpr.length;
  const fail = (detail: string): never => {
    throw new Error(`Unsupported yq expression "${expression}": ${detail}.`);
  };

  while (i < n) {
    const ch = pathExpr[i];
    if (ch === ".") {
      if (i + 1 >= n) fail('trailing "."');
      if (pathExpr[i + 1] === ".") fail('unexpected ".."');
      i++;
      if (pathExpr[i] === "[") continue;
      continue;
    }
    if (ch === "[") {
      const close = findYqBracketClose(pathExpr, i);
      if (close < 0) fail('unterminated "["');
      const inner = pathExpr.slice(i + 1, close).trim();
      if (inner === "") {
        steps.push({ type: "iterate" });
      } else if (inner.startsWith('"') || inner.startsWith("'")) {
        steps.push({ type: "key", key: parseYqBracketKey(inner, expression) });
      } else if (/^-?\d+$/.test(inner)) {
        steps.push({ type: "index", index: Number(inner) });
      } else {
        fail(`unsupported bracket expression "[${inner}]"`);
      }
      i = close + 1;
      if (i < n && pathExpr[i] !== "." && pathExpr[i] !== "[") {
        fail(`unexpected "${pathExpr[i]}" after "]"`);
      }
      continue;
    }

    const start = i;
    while (i < n && pathExpr[i] !== "." && pathExpr[i] !== "[") i++;
    const key = pathExpr.slice(start, i).trim();
    if (key === "" || !/^[A-Za-z0-9_$-]+$/.test(key)) {
      fail(`unsupported path segment "${key || pathExpr.slice(start)}"`);
    }
    steps.push({ type: "key", key });
  }

  return steps;
}

function parseYqStage(rawStage: string, expression: string): YqStage {
  const stage = rawStage.trim();
  if (stage === "") {
    throw new Error(`Empty pipe stage in yq expression "${expression}".`);
  }
  if (stage === ".") return { type: "identity" };
  if (stage === "keys") return { type: "keys" };
  if (stage === "length") return { type: "length" };
  if (/^select\s*\(/.test(stage)) {
    throw new Error(
      `Unsupported yq expression "${stage}": select(...) is not supported by the local yq subset.`
    );
  }
  if (stage.startsWith("..")) {
    throw new Error(
      `Unsupported yq expression "${stage}": recursive descent is not supported.`
    );
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(stage)) {
    throw new Error(`Unsupported yq expression "${stage}".`);
  }

  let pathExpr = stage;
  if (pathExpr.startsWith(".")) pathExpr = pathExpr.slice(1);
  if (pathExpr === "") {
    throw new Error(`Unsupported yq expression "${stage}".`);
  }
  if (pathExpr.startsWith(".")) {
    throw new Error(`Unsupported yq expression "${stage}": unexpected "..".`);
  }
  const steps = parseYqPathSteps(pathExpr, expression);
  if (steps.length === 0) {
    throw new Error(`Unsupported yq expression "${stage}".`);
  }
  return { type: "path", steps };
}

function applyYqSteps(value: unknown, steps: YqStep[], expression: string): unknown[] {
  let results: unknown[] = [value];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const current of results) {
      if (step.type === "key") {
        if (current === null) {
          next.push(null);
          continue;
        }
        if (isPlainObject(current)) {
          next.push(
            Object.prototype.hasOwnProperty.call(current, step.key)
              ? current[step.key]
              : null
          );
          continue;
        }
        throw new Error(
          `Cannot access key "${step.key}" on ${describeYqType(current)} in expression "${expression}".`
        );
      }
      if (step.type === "index") {
        if (current === null) {
          next.push(null);
          continue;
        }
        if (Array.isArray(current)) {
          const idx = step.index < 0 ? current.length + step.index : step.index;
          next.push(idx >= 0 && idx < current.length ? current[idx] : null);
          continue;
        }
        throw new Error(
          `Cannot index ${describeYqType(current)} with [${step.index}] in expression "${expression}".`
        );
      }
      if (Array.isArray(current)) {
        for (const item of current) next.push(item);
      } else if (isPlainObject(current)) {
        for (const item of Object.values(current)) next.push(item);
      } else {
        throw new Error(
          `Cannot iterate over ${describeYqType(current)} in expression "${expression}".`
        );
      }
    }
    results = next;
  }
  return results;
}

function yqKeys(value: unknown, expression: string): unknown {
  if (value === null) return [];
  if (Array.isArray(value)) return value.map((_, index) => index);
  if (isPlainObject(value)) return Object.keys(value).sort();
  throw new Error(
    `keys cannot be applied to ${describeYqType(value)} in expression "${expression}".`
  );
}

function yqLength(value: unknown, expression: string): number {
  if (value === null) return 0;
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.length;
  if (isPlainObject(value)) return Object.keys(value).length;
  if (typeof value === "number") return Math.abs(value);
  throw new Error(
    `length cannot be applied to ${describeYqType(value)} in expression "${expression}".`
  );
}

export function runYq(yamlText: string, expression: string): YqResult {
  try {
    if (typeof yamlText !== "string" || yamlText.trim() === "") {
      return { text: "", error: "Input is empty." };
    }
    if (typeof expression !== "string" || expression.trim() === "") {
      return { text: "", error: "Empty yq expression." };
    }

    const converted = convertText(yamlText, "yaml", "json");
    if (converted.error) return { text: "", error: converted.error };

    let root: unknown;
    try {
      root = JSON.parse(converted.text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { text: "", error: `Failed to read YAML document: ${message}` };
    }

    const expr = expression.trim();
    const stages = splitYqExpression(expr).map((part) => parseYqStage(part, expr));

    let results: unknown[] = [root];
    for (const stage of stages) {
      if (stage.type === "identity") continue;
      if (stage.type === "keys") {
        results = results.map((value) => yqKeys(value, expr));
        continue;
      }
      if (stage.type === "length") {
        results = results.map((value) => yqLength(value, expr));
        continue;
      }
      const next: unknown[] = [];
      for (const current of results) {
        const produced = applyYqSteps(current, stage.steps, expr);
        for (const item of produced) next.push(item);
      }
      results = next;
    }

    if (results.length === 0) return { text: "" };
    const finalValue: unknown = results.length === 1 ? results[0] : results;
    const jsonText = JSON.stringify(finalValue);
    if (jsonText === undefined) return { text: "" };

    const output = convertText(jsonText, "json", "yaml");
    if (output.error) return { text: "", error: output.error };
    return { text: output.text };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { text: "", error: message };
  }
}
