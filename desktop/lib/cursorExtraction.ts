export type CursorSourceKind = "jsonl" | "embedded" | "document";

export type CursorOrigin = {
  /** 1-based line of the cursor. */
  line: number;
  /** 1-based column (UTF-16 code units) of the cursor. */
  column: number;
  /** Raw source line containing the cursor, without its line terminator. */
  lineText: string;
};

export type CursorExtraction = {
  /** Exact raw source slice of the extracted JSON container (same as `jsonText`). */
  text: string;
  /** Exact raw source slice of the extracted JSON container (same as `text`). */
  jsonText: string;
  /** Start offset (inclusive) of the container in the original text. */
  start: number;
  /** End offset (exclusive) of the container in the original text. */
  end: number;
  /** 1-based line of `start`. */
  line: number;
  /** 1-based column of `start`. */
  column: number;
  /** 1-based line containing the last character of the container. */
  endLine: number;
  sourceKind: CursorSourceKind;
  /** English-neutral label; the UI may localize using `sourceKind` and line numbers. */
  label: string;
  origin: CursorOrigin;
  /** Up to 120 characters of source immediately before the container. */
  contextBefore: string;
  /** Up to 120 characters of source immediately after the container. */
  contextAfter: string;
};

export type ExtractionSession = {
  title: string;
  text: string;
  originLine: number;
  originColumn: number;
  sourceKind: CursorSourceKind;
};

export const CURSOR_CONTEXT_CHARS = 120;

type LineInfo = {
  start: number;
  end: number;
  text: string;
  lineNumber: number;
};

type ContainerSpan = {
  start: number;
  end: number;
};

function buildLines(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;
  let lineNumber = 1;
  for (let i = 0; i <= text.length; i++) {
    const atEnd = i === text.length;
    const ch = atEnd ? "" : text[i];
    if (atEnd || ch === "\n" || ch === "\r") {
      lines.push({ start, end: i, text: text.slice(start, i), lineNumber });
      if (atEnd) break;
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
      lineNumber++;
    }
  }
  return lines;
}

function findLineIndex(lines: LineInfo[], offset: number): number {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (offset >= line.start && offset <= line.end) return i;
  }
  // Fallback for offsets inside a CRLF pair or similar boundary gaps.
  let fallback = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start <= offset) fallback = i;
  }
  return fallback;
}

function lineColumnAt(
  lines: LineInfo[],
  offset: number
): { line: number; column: number } {
  const idx = findLineIndex(lines, offset);
  const line = lines[idx];
  const column = Math.max(1, offset - line.start + 1);
  return { line: line.lineNumber, column };
}

function isJsonObjectOrArray(slice: string): boolean {
  try {
    const value: unknown = JSON.parse(slice);
    return value !== null && typeof value === "object";
  } catch {
    return false;
  }
}

/**
 * Given the offset of an opening `{` or `[`, returns the exclusive end offset
 * of the balanced container respecting JSON strings and escape sequences, or
 * null when unbalanced. Does not validate JSON content.
 */
function findContainerEnd(text: string, start: number): number | null {
  const first = text[start];
  if (first !== "{" && first !== "[") return null;
  const stack: string[] = [first === "{" ? "}" : "]"];
  let inString = false;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      stack.push("}");
      continue;
    }
    if (ch === "[") {
      stack.push("]");
      continue;
    }
    if (ch === "}" || ch === "]") {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) return null;
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  return null;
}

function trimBoundsInLine(lineText: string): { start: number; end: number } {
  let start = 0;
  let end = lineText.length;
  while (start < end && /\s/.test(lineText[start])) start++;
  while (end > start && /\s/.test(lineText[end - 1])) end--;
  return { start, end };
}

function buildExtraction(
  input: string,
  lines: LineInfo[],
  cursor: number,
  start: number,
  end: number,
  sourceKind: CursorSourceKind,
  label: string
): CursorExtraction {
  const startLocation = lineColumnAt(lines, start);
  const endLine = lineColumnAt(lines, Math.max(start, end - 1)).line;
  const originIndex = findLineIndex(lines, cursor);
  const originLine = lines[originIndex];
  const slice = input.slice(start, end);
  return {
    text: slice,
    jsonText: slice,
    start,
    end,
    line: startLocation.line,
    column: startLocation.column,
    endLine,
    sourceKind,
    label,
    origin: {
      line: originLine.lineNumber,
      column: Math.max(1, cursor - originLine.start + 1),
      lineText: originLine.text,
    },
    contextBefore: input.slice(Math.max(0, start - CURSOR_CONTEXT_CHARS), start),
    contextAfter: input.slice(end, Math.min(input.length, end + CURSOR_CONTEXT_CHARS)),
  };
}

/**
 * Extracts the JSON structured value at a cursor position.
 *
 * Semantics:
 * 1. If the whole trimmed input is valid JSON, returns the whole document
 *    (`sourceKind: "document"`, trimmed offsets).
 * 2. If the cursor's line is a pure JSON object/array (JSONL row, possibly with
 *    leading/trailing whitespace), returns that entire trimmed line
 *    (`sourceKind: "jsonl"`), even when the cursor is inside a nested field.
 * 3. Otherwise finds the smallest valid balanced JSON object/array containing
 *    the cursor (inclusive of container edges) anywhere in the text, which
 *    supports multiline embedded JSON (`sourceKind: "embedded"`).
 * 4. If none contains the cursor, falls back to the nearest valid container on
 *    the cursor's line; otherwise returns `null`.
 *
 * Offsets are JS UTF-16 indices; out-of-range offsets are clamped. Never throws.
 */
export function extractStructuredAtCursor(
  text: string,
  cursorOffset: number
): CursorExtraction | null {
  if (typeof text !== "string" || text.length === 0) return null;
  const rawOffset =
    typeof cursorOffset === "number" && Number.isFinite(cursorOffset)
      ? Math.trunc(cursorOffset)
      : 0;
  const cursor = Math.max(0, Math.min(text.length, rawOffset));
  const lines = buildLines(text);

  // 1. Whole trimmed document is valid JSON.
  let trimStart = 0;
  let trimEnd = text.length;
  while (trimStart < trimEnd && /\s/.test(text[trimStart])) trimStart++;
  while (trimEnd > trimStart && /\s/.test(text[trimEnd - 1])) trimEnd--;
  if (trimStart < trimEnd) {
    const trimmed = text.slice(trimStart, trimEnd);
    try {
      JSON.parse(trimmed);
      return buildExtraction(
        text,
        lines,
        cursor,
        trimStart,
        trimEnd,
        "document",
        "JSON document"
      );
    } catch {
      // Not a whole JSON document; continue with JSONL/embedded extraction.
    }
  }

  // 2. Cursor's line is a pure JSONL record (complete JSON object/array).
  const cursorLineIndex = findLineIndex(lines, cursor);
  const cursorLine = lines[cursorLineIndex];
  const lineBounds = trimBoundsInLine(cursorLine.text);
  const lineJsonStart = cursorLine.start + lineBounds.start;
  const lineJsonEnd = cursorLine.start + lineBounds.end;
  if (
    lineJsonStart < lineJsonEnd &&
    (cursorLine.text[lineBounds.start] === "{" || cursorLine.text[lineBounds.start] === "[")
  ) {
    const trimmedLine = text.slice(lineJsonStart, lineJsonEnd);
    if (isJsonObjectOrArray(trimmedLine)) {
      return buildExtraction(
        text,
        lines,
        cursor,
        lineJsonStart,
        lineJsonEnd,
        "jsonl",
        `JSONL line ${cursorLine.lineNumber}`
      );
    }
  }

  // 3. Smallest valid balanced container containing the cursor anywhere in text.
  let smallest: ContainerSpan | null = null;
  const scanLimit = Math.min(cursor, text.length - 1);
  for (let i = 0; i <= scanLimit; i++) {
    const ch = text[i];
    if (ch !== "{" && ch !== "[") continue;
    const end = findContainerEnd(text, i);
    if (end === null) continue;
    // Inclusive edges: cursor may sit at the opening char or just after the close.
    if (!(i <= cursor && cursor <= end)) continue;
    const slice = text.slice(i, end);
    if (!isJsonObjectOrArray(slice)) continue;
    if (smallest === null) {
      smallest = { start: i, end };
      continue;
    }
    const length = end - i;
    const bestLength = smallest.end - smallest.start;
    if (length < bestLength || (length === bestLength && i > smallest.start)) {
      smallest = { start: i, end };
    }
  }

  if (smallest !== null) {
    const startLocation = lineColumnAt(lines, smallest.start);
    return buildExtraction(
      text,
      lines,
      cursor,
      smallest.start,
      smallest.end,
      "embedded",
      `Embedded JSON on line ${startLocation.line}`
    );
  }

  // 4. Fallback: nearest valid container on the cursor's line.
  const lineCandidates: ContainerSpan[] = [];
  for (let i = cursorLine.start; i < cursorLine.end; i++) {
    const ch = text[i];
    if (ch !== "{" && ch !== "[") continue;
    const end = findContainerEnd(text, i);
    if (end === null || end > cursorLine.end) continue;
    if (!isJsonObjectOrArray(text.slice(i, end))) continue;
    lineCandidates.push({ start: i, end });
  }
  if (lineCandidates.length === 0) return null;

  const distanceTo = (span: ContainerSpan): number => {
    if (cursor >= span.start && cursor <= span.end) return 0;
    if (cursor < span.start) return span.start - cursor;
    return cursor - span.end;
  };

  let chosen: ContainerSpan | null = null;
  for (const span of lineCandidates) {
    if (chosen === null) {
      chosen = span;
      continue;
    }
    const d = distanceTo(span);
    const bestD = distanceTo(chosen);
    if (d < bestD) {
      chosen = span;
    } else if (d === bestD) {
      const length = span.end - span.start;
      const bestLength = chosen.end - chosen.start;
      if (length < bestLength || (length === bestLength && span.start < chosen.start)) {
        chosen = span;
      }
    }
  }
  if (chosen === null) return null;
  const startLocation = lineColumnAt(lines, chosen.start);
  return buildExtraction(
    text,
    lines,
    cursor,
    chosen.start,
    chosen.end,
    "embedded",
    `Embedded JSON on line ${startLocation.line}`
  );
}

/**
 * Builds the session payload used to open an extracted container in a new tab,
 * retaining the origin line/column for an origin note.
 */
export function toExtractionSession(
  extraction: CursorExtraction,
  documentName?: string
): ExtractionSession {
  const name = typeof documentName === "string" ? documentName.trim() : "";
  return {
    title: name ? `${name} · ${extraction.label}` : extraction.label,
    text: extraction.jsonText,
    originLine: extraction.origin.line,
    originColumn: extraction.origin.column,
    sourceKind: extraction.sourceKind,
  };
}

/**
 * Formats a human-readable origin note for an extracted container.
 * Chinese: `来自 app.log 第 12 行，第 34 列`; English: `From app.log line 12, column 34`.
 * Without a document name, uses `来自文档...` / `From document...`.
 */
export function formatOriginNote(
  extraction: CursorExtraction,
  isChinese: boolean,
  documentName?: string
): string {
  const name = typeof documentName === "string" ? documentName.trim() : "";
  const line = extraction.origin.line;
  const column = extraction.origin.column;
  if (isChinese) {
    return name
      ? `来自 ${name} 第 ${line} 行，第 ${column} 列`
      : `来自文档第 ${line} 行，第 ${column} 列`;
  }
  return name
    ? `From ${name} line ${line}, column ${column}`
    : `From document line ${line}, column ${column}`;
}
