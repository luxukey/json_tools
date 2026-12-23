import {
  diagnostic,
  lineColAtOffset,
  splitLines,
  stripBom,
  type StructuredDiagnostic,
} from "./util";

// ---------------------------------------------------------------------------
// JSON helpers (shared by JSON / JSONL / mixed logs)
// ---------------------------------------------------------------------------

class JsonLocateFailure {
  offset: number;
  constructor(offset: number) {
    this.offset = offset;
  }
}

/**
 * Minimal JSON grammar walker used only to locate the first syntax error when
 * the runtime's JSON.parse message does not include a position.
 * Returns the offending 0-based offset, or null when the text is valid JSON.
 */
export function locateJsonSyntaxError(text: string): number | null {
  const length = text.length;
  let i = 0;

  const fail = (offset = i): never => {
    throw new JsonLocateFailure(offset);
  };

  const skipWhitespace = (): void => {
    while (i < length) {
      const ch = text[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") i++;
      else break;
    }
  };

  const parseString = (): void => {
    if (text[i] !== '"') fail();
    i++;
    while (i < length) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        return;
      }
      if (ch === "\\") {
        i++;
        if (i >= length) fail(length);
        const esc = text[i];
        if (esc === "u") {
          i++;
          for (let d = 0; d < 4; d++) {
            const hex = text[i];
            if (hex === undefined || !/[0-9a-fA-F]/.test(hex)) fail(i);
            i++;
          }
        } else if ('"\\/bfnrt'.includes(esc)) {
          i++;
        } else {
          fail(i - 1);
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) fail();
      i++;
    }
    fail(length);
  };

  const parseNumber = (): void => {
    const rest = text.slice(i);
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (!match) fail();
    i += match![0].length;
  };

  const parseLiteral = (word: string): void => {
    if (!text.startsWith(word, i)) fail();
    i += word.length;
  };

  const parseObject = (): void => {
    i++; // {
    skipWhitespace();
    if (text[i] === "}") {
      i++;
      return;
    }
    while (true) {
      skipWhitespace();
      if (i >= length) fail(length);
      if (text[i] !== '"') fail();
      parseString();
      skipWhitespace();
      if (text[i] !== ":") fail();
      i++;
      parseValue();
      skipWhitespace();
      const ch = text[i];
      if (ch === ",") {
        i++;
        continue;
      }
      if (ch === "}") {
        i++;
        return;
      }
      fail(i >= length ? length : i);
    }
  };

  const parseArray = (): void => {
    i++; // [
    skipWhitespace();
    if (text[i] === "]") {
      i++;
      return;
    }
    while (true) {
      parseValue();
      skipWhitespace();
      const ch = text[i];
      if (ch === ",") {
        i++;
        continue;
      }
      if (ch === "]") {
        i++;
        return;
      }
      fail(i >= length ? length : i);
    }
  };

  const parseValue = (): void => {
    skipWhitespace();
    if (i >= length) fail(length);
    const ch = text[i];
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    if (ch === '"') return parseString();
    if (ch === "t") return parseLiteral("true");
    if (ch === "f") return parseLiteral("false");
    if (ch === "n") return parseLiteral("null");
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    fail();
  };

  try {
    parseValue();
    skipWhitespace();
    if (i < length) fail();
    return null;
  } catch (err) {
    if (err instanceof JsonLocateFailure) return err.offset;
    return null;
  }
}

/** Extract a 1-based line/column from a JSON.parse error message or source. */
export function jsonErrorPosition(text: string, message: string): { line: number; column: number } {
  const lineColumn = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
  if (lineColumn) {
    return { line: Number(lineColumn[1]), column: Number(lineColumn[2]) };
  }
  const position = /position\s+(\d+)/i.exec(message);
  if (position) {
    return lineColAtOffset(text, Number(position[1]));
  }
  if (/end of (?:JSON )?(?:input|data)/i.test(message)) {
    return lineColAtOffset(text, text.length);
  }
  const located = locateJsonSyntaxError(text);
  if (located !== null) return lineColAtOffset(text, located);
  return { line: 1, column: 1 };
}

export interface JsonParseOutcome {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

export function parseJsonText(input: string): JsonParseOutcome {
  const text = stripBom(typeof input === "string" ? input : String(input ?? ""));
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value, diagnostics: [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const position = jsonErrorPosition(text, message);
    return {
      ok: false,
      diagnostics: [diagnostic("error", `Invalid JSON: ${message}`, position.line, position.column)],
    };
  }
}

// ---------------------------------------------------------------------------
// JSON Lines / NDJSON
// ---------------------------------------------------------------------------

export interface JsonLinesOutcome {
  value?: unknown[];
  validCount: number;
  invalidCount: number;
  diagnostics: StructuredDiagnostic[];
}

export function parseJsonLinesText(input: string): JsonLinesOutcome {
  const text = stripBom(typeof input === "string" ? input : String(input ?? ""));
  const lines = splitLines(text);
  const values: unknown[] = [];
  const diagnostics: StructuredDiagnostic[] = [];
  let validCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    try {
      values.push(JSON.parse(raw));
      validCount++;
    } catch (err) {
      invalidCount++;
      const message = err instanceof Error ? err.message : String(err);
      const position = jsonErrorPosition(raw, message);
      diagnostics.push(
        diagnostic(
          "error",
          `Line ${i + 1}: invalid JSON record: ${message}`,
          i + 1,
          position.column
        )
      );
    }
  }

  if (validCount === 0 && invalidCount === 0) {
    diagnostics.push(diagnostic("error", "No JSON Lines records found.", 1, 1));
  }

  return {
    value: values.length > 0 ? values : undefined,
    validCount,
    invalidCount,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Mixed logs: extract embedded JSON objects/arrays
// ---------------------------------------------------------------------------

export interface EmbeddedJsonMatch {
  start: number;
  end: number;
  value: unknown;
}

/**
 * Scan text once with a bracket stack and collect every balanced {...} / [...]
 * fragment that parses as JSON. Outer fragments win over nested ones so that
 * `{"a":{"b":1}}` yields one match, not two.
 */
export function findEmbeddedJsonMatches(input: string): {
  matches: EmbeddedJsonMatch[];
  firstFailedStart: number | null;
  firstFailedMessage: string | null;
} {
  const text = stripBom(typeof input === "string" ? input : String(input ?? ""));
  const stack: Array<{ open: number; close: string }> = [];
  const rawCandidates: EmbeddedJsonMatch[] = [];
  let inString = false;
  let escaped = false;
  let firstFailedStart: number | null = null;
  let firstFailedMessage: string | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (stack.length > 0) {
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        escaped = false;
        continue;
      }
    }

    if (ch === "{" || ch === "[") {
      stack.push({ open: i, close: ch === "{" ? "}" : "]" });
      continue;
    }

    if (ch === "}" || ch === "]") {
      if (stack.length === 0) continue;
      const top = stack[stack.length - 1];
      if (top.close !== ch) {
        // Malformed nesting in log noise: drop the mismatched opener and keep scanning.
        stack.pop();
        continue;
      }
      stack.pop();
      const start = top.open;
      const end = i + 1;
      const candidate = text.slice(start, end);
      try {
        const value: unknown = JSON.parse(candidate);
        rawCandidates.push({ start, end, value });
      } catch (err) {
        if (firstFailedStart === null || start < firstFailedStart) {
          firstFailedStart = start;
          firstFailedMessage = err instanceof Error ? err.message : String(err);
        }
      }
    }
  }

  // Choose outermost, non-overlapping matches in source order.
  rawCandidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const matches: EmbeddedJsonMatch[] = [];
  let cursor = 0;
  for (const candidate of rawCandidates) {
    if (candidate.start >= cursor) {
      matches.push(candidate);
      cursor = candidate.end;
    }
  }

  return { matches, firstFailedStart, firstFailedMessage };
}

export interface MixedLogOutcome {
  value?: unknown[];
  diagnostics: StructuredDiagnostic[];
}

export function parseMixedLogText(input: string): MixedLogOutcome {
  const text = stripBom(typeof input === "string" ? input : String(input ?? ""));
  const { matches, firstFailedStart, firstFailedMessage } = findEmbeddedJsonMatches(text);
  if (matches.length === 0) {
    if (firstFailedStart !== null) {
      const pos = lineColAtOffset(text, firstFailedStart);
      return {
        diagnostics: [
          diagnostic(
            "error",
            `No valid embedded JSON found; a JSON-like fragment could not be parsed${
              firstFailedMessage ? `: ${firstFailedMessage}` : "."
            }`,
            pos.line,
            pos.column
          ),
        ],
      };
    }
    return {
      diagnostics: [diagnostic("error", "No embedded JSON objects or arrays found in log text.", 1, 1)],
    };
  }
  return {
    value: matches.map((match) => match.value),
    diagnostics: [],
  };
}
