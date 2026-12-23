import Papa from "papaparse";
import {
  diagnostic,
  isPlainObject,
  setOwnProperty,
  type StructuredDiagnostic,
} from "./util";

export interface CsvParseOutcome {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

/**
 * A CSV cell is considered "header-like" when it is non-empty, not purely
 * numeric, and not a boolean/null-looking token.
 */
function isHeaderLikeCell(cell: string): boolean {
  const trimmed = cell.trim();
  if (trimmed === "") return false;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
  if (/^(?:true|false|null|none|nan|inf|-inf|undefined)$/i.test(trimmed)) return false;
  if (/^[\d\s.:/+-]+$/.test(trimmed)) return false;
  return true;
}

/**
 * Deterministic header detection: the first row is treated as headers only
 * when there are at least two columns, every cell is header-like, and the
 * trimmed header names are unique.
 */
export function csvFirstRowIsHeader(row: string[]): boolean {
  if (row.length < 2) return false;
  if (!row.every(isHeaderLikeCell)) return false;
  const names = row.map((cell) => cell.trim());
  return new Set(names).size === names.length;
}

function rowsToValue(rows: string[][]): unknown {
  if (rows.length === 0) return [];
  const header = rows[0];
  if (!csvFirstRowIsHeader(header)) return rows;
  const headers = header.map((cell) => cell.trim());
  const objects: Record<string, unknown>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const record: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      setOwnProperty(record, headers[c], row[c] ?? "");
    }
    if (row.length > headers.length) {
      setOwnProperty(record, "__parsed_extra", row.slice(headers.length));
    }
    objects.push(record);
  }
  return objects;
}

export function parseCsvText(input: string): CsvParseOutcome {
  const source = typeof input === "string" ? input : String(input ?? "");
  if (source.trim() === "") return { ok: true, value: [], diagnostics: [] };
  try {
    const parsed = Papa.parse<string[]>(source, {
      delimiter: ",",
      header: false,
      dynamicTyping: false,
      skipEmptyLines: "greedy",
    });
    const rows = Array.isArray(parsed.data)
      ? parsed.data.map((row) => (Array.isArray(row) ? row.map((cell) => (typeof cell === "string" ? cell : String(cell ?? ""))) : []))
      : [];
    const diagnostics: StructuredDiagnostic[] = [];
    for (const error of parsed.errors ?? []) {
      const code = error.code ?? "";
      const isError = code === "MissingQuotes" || code === "InvalidQuotes";
      const severity = isError ? "error" : "warning";
      const line = typeof error.row === "number" && Number.isFinite(error.row) ? error.row + 1 : 1;
      diagnostics.push(diagnostic(severity, error.message || code || "CSV parse error", line, 1));
    }
    const ok = !diagnostics.some((entry) => entry.severity === "error");
    return { ok, value: rowsToValue(rows), diagnostics };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, diagnostics: [diagnostic("error", message, 1, 1)] };
  }
}

// ---------------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------------

export interface CsvSerializeOptions {
  indent?: number;
  compact?: boolean;
  delimiter?: string;
  newline?: "\n" | "\r\n";
}

function csvCellToString(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell;
  if (typeof cell === "number" || typeof cell === "boolean" || typeof cell === "bigint") return String(cell);
  if (cell instanceof Date) return cell.toISOString();
  try {
    return JSON.stringify(cell) ?? "";
  } catch {
    return String(cell);
  }
}

function quoteCsvCell(text: string, delimiter: string, compact: boolean): string {
  const needsQuotes =
    text.includes(delimiter) ||
    text.includes('"') ||
    text.includes("\n") ||
    text.includes("\r") ||
    (!compact && (/^\s/.test(text) || /\s$/.test(text)));
  if (!needsQuotes) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

function normalizeRows(value: unknown): string[][] {
  if (isPlainObject(value)) {
    const headers = Object.keys(value);
    return [headers, headers.map((key) => csvCellToString(value[key]))];
  }
  if (!Array.isArray(value)) {
    throw new Error("CSV serialization requires an array of objects, an array of arrays, or an object");
  }
  if (value.length === 0) return [];

  if (value.every((item) => Array.isArray(item))) {
    return value.map((row) => (row as unknown[]).map(csvCellToString));
  }

  if (value.every((item) => isPlainObject(item))) {
    const headers: string[] = [];
    const seen = new Set<string>();
    for (const item of value as Record<string, unknown>[]) {
      for (const key of Object.keys(item)) {
        if (!seen.has(key)) {
          seen.add(key);
          headers.push(key);
        }
      }
    }
    const rows: string[][] = [headers];
    for (const item of value as Record<string, unknown>[]) {
      rows.push(headers.map((key) => csvCellToString(item[key])));
    }
    return rows;
  }

  if (value.every((item) => item === null || typeof item !== "object")) {
    return value.map((item) => [csvCellToString(item)]);
  }

  throw new Error("CSV serialization requires uniform rows: an array of objects, an array of arrays, or primitives");
}

export function serializeCsv(value: unknown, options: CsvSerializeOptions = {}): string {
  const delimiter = options.delimiter ?? ",";
  const newline = options.newline ?? "\n";
  const compact = options.compact === true;
  const rows = normalizeRows(value);
  if (rows.length === 0) return "";
  const text = rows.map((row) => row.map((cell) => quoteCsvCell(cell, delimiter, compact)).join(delimiter)).join(newline);
  return compact ? text : `${text}${newline}`;
}
