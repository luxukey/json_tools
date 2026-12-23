import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser";

export type CompactChangeKind =
  | "empty-object"
  | "empty-array"
  | "dropped-null"
  | "unwrapped-key"
  | "unwrapped-array";

export type CompactChange = {
  /** Path of the changed node in the ORIGINAL document, e.g. `$`, `$.a`, `$.items[0]`, `$["a.b"]`. */
  path: string;
  kind: CompactChangeKind;
  before: string;
  after: string;
};

export type CompactOptions = {
  /** Remove empty objects (`{}`) and empty arrays (`[]`) that appear as children. Default `true`. */
  removeEmpty?: boolean;
  /** Unwrap objects with exactly one remaining key, replacing the wrapper with its value. Default `true`. */
  unwrapSingleKey?: boolean;
  /** Unwrap arrays with exactly one remaining item, replacing the array with its item. Default `true`. */
  unwrapSingleItemArray?: boolean;
  /** Drop `null` values from objects/arrays. Default `false`. */
  dropNull?: boolean;
  /**
   * Keys that must never be removed (even if empty/null) and that block `unwrapSingleKey`
   * when they are the sole key of a wrapper object. Descendants are still compacted.
   * Default `[]`.
   */
  preserveKeys?: string[];
};

export type ResolvedCompactOptions = {
  removeEmpty: boolean;
  unwrapSingleKey: boolean;
  unwrapSingleItemArray: boolean;
  dropNull: boolean;
  preserveKeys: readonly string[];
};

/**
 * Deterministic defaults for the recursive compact operator.
 * removeEmpty / unwrapSingleKey / unwrapSingleItemArray enabled, dropNull disabled,
 * preserveKeys empty.
 */
export const DEFAULT_COMPACT_OPTIONS: Readonly<ResolvedCompactOptions> = Object.freeze({
  removeEmpty: true,
  unwrapSingleKey: true,
  unwrapSingleItemArray: true,
  dropNull: false,
  preserveKeys: Object.freeze([]),
});

/** Maximum recursion depth. Deeper structures raise a `RangeError`. */
export const MAX_COMPACT_DEPTH = 512;

export const COMPACT_ROOT_PATH = "$";

export type CompactDiagnostic = {
  severity: "error";
  message: string;
  line: number;
  column: number;
  offset: number;
};

export type CompactTextResult = {
  ok: boolean;
  /** On success: formatted compacted JSON. On failure: the original input, unchanged. */
  text: string;
  value?: unknown;
  changes: CompactChange[];
  changed: boolean;
  /** De-duplicated list of `changes[].path` in change order (for UI reveal/navigation). */
  changedPaths: string[];
  diagnostics: CompactDiagnostic[];
};

export type CompactResult = {
  value: unknown;
  changes: CompactChange[];
  changed: boolean;
};

const REMOVED = "(removed)";
const MAX_PREVIEW_LENGTH = 80;

type RemoveKind = "empty-object" | "empty-array" | "dropped-null";

type NodeOutcome = {
  value: unknown;
  remove: boolean;
  removeKind?: RemoveKind;
};

type ResolvedOptions = {
  removeEmpty: boolean;
  unwrapSingleKey: boolean;
  unwrapSingleItemArray: boolean;
  dropNull: boolean;
  preserveKeys: Set<string>;
};

function resolveOptions(options?: CompactOptions): ResolvedOptions {
  return {
    removeEmpty: options?.removeEmpty ?? DEFAULT_COMPACT_OPTIONS.removeEmpty,
    unwrapSingleKey: options?.unwrapSingleKey ?? DEFAULT_COMPACT_OPTIONS.unwrapSingleKey,
    unwrapSingleItemArray:
      options?.unwrapSingleItemArray ?? DEFAULT_COMPACT_OPTIONS.unwrapSingleItemArray,
    dropNull: options?.dropNull ?? DEFAULT_COMPACT_OPTIONS.dropNull,
    preserveKeys: new Set(
      (options?.preserveKeys ?? DEFAULT_COMPACT_OPTIONS.preserveKeys).filter(
        (key): key is string => typeof key === "string"
      )
    ),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function childPath(parentPath: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return `${parentPath}.${key}`;
  return `${parentPath}[${JSON.stringify(key)}]`;
}

function indexPath(parentPath: string, index: number): string {
  return `${parentPath}[${index}]`;
}

function previewValue(value: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    text = undefined;
  }
  if (text === undefined) {
    try {
      text = String(value);
    } catch {
      text = "[unserializable]";
    }
  }
  if (text.length > MAX_PREVIEW_LENGTH) {
    return `${text.slice(0, MAX_PREVIEW_LENGTH - 1)}…`;
  }
  return text;
}

function compactNode(
  node: unknown,
  path: string,
  depth: number,
  isRoot: boolean,
  options: ResolvedOptions,
  ancestors: WeakSet<object>,
  changes: CompactChange[]
): NodeOutcome {
  if (depth > MAX_COMPACT_DEPTH) {
    throw new RangeError(
      `Maximum compact depth of ${MAX_COMPACT_DEPTH} exceeded at ${path}.`
    );
  }

  if (node === null) {
    if (options.dropNull && !isRoot) {
      return { value: null, remove: true, removeKind: "dropped-null" };
    }
    return { value: null, remove: false };
  }

  if (Array.isArray(node)) {
    if (ancestors.has(node)) {
      throw new TypeError(`Cannot compact circular structure at ${path}.`);
    }
    ancestors.add(node);
    const output: unknown[] = [];
    try {
      for (let i = 0; i < node.length; i++) {
        const p = indexPath(path, i);
        const outcome = compactNode(
          node[i],
          p,
          depth + 1,
          false,
          options,
          ancestors,
          changes
        );
        if (outcome.remove) {
          const before =
            outcome.removeKind === "empty-object"
              ? "{}"
              : outcome.removeKind === "empty-array"
                ? "[]"
                : "null";
          changes.push({
            path: p,
            kind: outcome.removeKind ?? "dropped-null",
            before,
            after: REMOVED,
          });
          continue;
        }
        output.push(outcome.value);
      }

      if (output.length === 0) {
        if (options.removeEmpty && !isRoot) {
          return { value: output, remove: true, removeKind: "empty-array" };
        }
        return { value: output, remove: false };
      }

      if (output.length === 1 && options.unwrapSingleItemArray) {
        const only = output[0];
        changes.push({
          path,
          kind: "unwrapped-array",
          before: previewValue(output),
          after: previewValue(only),
        });
        return { value: only, remove: false };
      }

      return { value: output, remove: false };
    } finally {
      ancestors.delete(node);
    }
  }

  if (isPlainObject(node)) {
    if (ancestors.has(node)) {
      throw new TypeError(`Cannot compact circular structure at ${path}.`);
    }
    ancestors.add(node);
    const output: Record<string, unknown> = {};
    try {
      for (const key of Object.keys(node)) {
        const rawValue = node[key];
        const p = childPath(path, key);
        const outcome = compactNode(
          rawValue,
          p,
          depth + 1,
          false,
          options,
          ancestors,
          changes
        );
        if (outcome.remove) {
          const preserved = options.preserveKeys.has(key);
          if (preserved) {
            // Keep the key with a deterministic empty fallback value.
            if (outcome.removeKind === "empty-object") output[key] = {};
            else if (outcome.removeKind === "empty-array") output[key] = [];
            else output[key] = null;
            continue;
          }
          const before =
            outcome.removeKind === "empty-object"
              ? "{}"
              : outcome.removeKind === "empty-array"
                ? "[]"
                : "null";
          changes.push({
            path: p,
            kind: outcome.removeKind ?? "dropped-null",
            before,
            after: REMOVED,
          });
          continue;
        }
        output[key] = outcome.value;
      }

      const keys = Object.keys(output);
      if (keys.length === 0) {
        if (options.removeEmpty && !isRoot) {
          return { value: output, remove: true, removeKind: "empty-object" };
        }
        return { value: output, remove: false };
      }

      if (
        keys.length === 1 &&
        options.unwrapSingleKey &&
        !options.preserveKeys.has(keys[0])
      ) {
        const key = keys[0];
        const only = output[key];
        changes.push({
          path,
          kind: "unwrapped-key",
          before: previewValue(output),
          after: previewValue(only),
        });
        return { value: only, remove: false };
      }

      return { value: output, remove: false };
    } finally {
      ancestors.delete(node);
    }
  }

  // Primitives (and non-plain values) are returned unchanged; input is never mutated.
  return { value: node, remove: false };
}

/**
 * Recursively compacts a plain JSON value without mutating the input.
 *
 * Order of operations (bottom-up, post-order changes):
 * 1. Recurse into children, removing empty containers / nulls when enabled.
 * 2. Unwrap single-key wrappers and single-item arrays when enabled.
 * 3. The root itself is never "removed": an empty root stays `{}` or `[]`
 *    (and root `null` stays `null`), but it may be unwrapped when it is a
 *    single-key object / single-item array. A root that becomes empty after
 *    child removals keeps its container and reports the child changes.
 *
 * Throws `TypeError` on circular references and `RangeError` beyond
 * `MAX_COMPACT_DEPTH`.
 */
export function compactRecursive(
  value: unknown,
  options?: CompactOptions
): CompactResult {
  const resolved = resolveOptions(options);
  const changes: CompactChange[] = [];
  const outcome = compactNode(
    value,
    COMPACT_ROOT_PATH,
    0,
    true,
    resolved,
    new WeakSet<object>(),
    changes
  );
  return { value: outcome.value, changes, changed: changes.length > 0 };
}

function locateOffset(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let column = 1;
  for (let i = 0; i < clamped; i++) {
    const ch = text[i];
    if (ch === "\n") {
      line++;
      column = 1;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") {
        // The \n will increment the line; skip counting it as a column.
        continue;
      }
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return { line, column };
}

/**
 * Parses JSON text, recursively compacts it and re-serializes it.
 * Never throws: invalid JSON yields `ok: false` with a diagnostic (1-based
 * line/column) and the original `text` unchanged.
 */
export function compactStructuredText(
  text: string,
  options?: CompactOptions & { indent?: number }
): CompactTextResult {
  const original = typeof text === "string" ? text : "";
  const failures = (
    message: string,
    line: number,
    column: number,
    offset: number
  ): CompactTextResult => ({
    ok: false,
    text: original,
    changes: [],
    changed: false,
    changedPaths: [],
    diagnostics: [{ severity: "error", message, line, column, offset }],
  });

  const hasBom = original.charCodeAt(0) === 0xfeff;
  const body = hasBom ? original.slice(1) : original;
  const baseOffset = hasBom ? 1 : 0;

  let parsed: unknown;
  let parseFailure: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    parseFailure = error;
  }

  if (parseFailure !== null) {
    const errors: ParseError[] = [];
    try {
      parseJsonc(body, errors, {
        disallowComments: true,
        allowTrailingComma: false,
        allowEmptyContent: false,
      });
    } catch {
      // ignore: fall back to offset 0 below
    }
    const first = errors[0];
    const rawOffset = first ? first.offset : 0;
    const offset = baseOffset + rawOffset;
    const { line, column } = locateOffset(original, offset);
    const code = first ? printParseErrorCode(first.error) : "SyntaxError";
    const detail = parseFailure instanceof Error ? parseFailure.message : String(parseFailure);
    const message = `Invalid JSON at line ${line}, column ${column}: ${code}. ${detail}`;
    return failures(message, line, column, offset);
  }

  try {
    const compacted = compactRecursive(parsed, options);
    const rawIndent = options?.indent;
    const indent =
      typeof rawIndent === "number" && Number.isFinite(rawIndent)
        ? Math.max(0, Math.min(10, Math.floor(rawIndent)))
        : 2;
    const serialized = JSON.stringify(compacted.value, null, indent);
    if (serialized === undefined) {
      return failures("Compacted value cannot be serialized as JSON.", 1, 1, 0);
    }
    const changedPaths: string[] = [];
    const seen = new Set<string>();
    for (const change of compacted.changes) {
      if (!seen.has(change.path)) {
        seen.add(change.path);
        changedPaths.push(change.path);
      }
    }
    return {
      ok: true,
      text: serialized,
      value: compacted.value,
      changes: compacted.changes,
      changed: compacted.changed,
      changedPaths,
      diagnostics: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failures(message, 1, 1, 0);
  }
}
