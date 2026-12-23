export type StructuredFormat =
  | "json"
  | "yaml"
  | "toml"
  | "csv"
  | "jsonl"
  | "python"
  | "javascript"
  | "mixed-log"
  | "text";

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface StructuredDiagnostic {
  severity: DiagnosticSeverity;
  message: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column number. */
  column: number;
}

export interface SourcePosition {
  line: number;
  column: number;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function splitLines(text: string): string[] {
  return stripBom(text).split(/\r\n|\n|\r/);
}

/** Convert a 0-based character offset to a 1-based line/column. */
export function lineColAtOffset(text: string, offset: number): SourcePosition {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lineStart = 0;
  let i = 0;
  while (i < clamped) {
    const ch = text[i];
    if (ch === "\r") {
      if (text[i + 1] === "\n" && i + 1 < clamped) i += 2;
      else i += 1;
      line++;
      lineStart = i;
    } else if (ch === "\n") {
      i++;
      line++;
      lineStart = i;
    } else {
      i++;
    }
  }
  return { line, column: clamped - lineStart + 1 };
}

export function diagnostic(
  severity: DiagnosticSeverity,
  message: string,
  line = 1,
  column = 1
): StructuredDiagnostic {
  return {
    severity,
    message,
    line: Math.max(1, Math.floor(line) || 1),
    column: Math.max(1, Math.floor(column) || 1),
  };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/**
 * Define an own enumerable data property. Used instead of `obj[key] = value`
 * so untrusted keys such as "__proto__" or "constructor" cannot touch the
 * prototype chain.
 */
export function setOwnProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Build a fast offset -> 1-based line/column resolver for a fixed text. */
export function createPositionResolver(text: string): (offset: number) => SourcePosition {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      starts.push(i + 1);
    } else if (ch === "\n") {
      starts.push(i + 1);
    }
  }
  return (offset: number): SourcePosition => {
    const clamped = Math.max(0, Math.min(offset, text.length));
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= clamped) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: clamped - starts[low] + 1 };
  };
}

export function hasErrors(diagnostics: StructuredDiagnostic[]): boolean {
  return diagnostics.some((entry) => entry.severity === "error");
}

export function normalizeIndent(indent: number | undefined, fallback = 2): number {
  if (indent === undefined || !Number.isFinite(indent)) return fallback;
  const rounded = Math.floor(indent);
  if (rounded < 1) return fallback;
  return Math.min(rounded, 8);
}

export function describeValueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
