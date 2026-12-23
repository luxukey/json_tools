import type {
  NativeCanonicalResult,
  NativeFormatAdapter,
  NativeFormatDiagnostic,
  NativeFormatOperation,
} from "@/lib/editor/formatAdapter";
import { detectStructuredFormat, type StructuredFormatHint } from "./formats/detect";
import { parseCsvText, serializeCsv } from "./formats/csv";
import { parseLiteralText, serializeJavaScriptLiteral, serializePythonLiteral } from "./formats/literal";
import { parseJsonLinesText, parseMixedLogText } from "./formats/logs";
import { parseTomlText, serializeToml } from "./formats/toml";
import type { StructuredDiagnostic, StructuredFormat } from "./formats/util";
import { parseYamlText, serializeYaml } from "./formats/yaml";

export type DesktopFormat = StructuredFormat;

interface ParseResult {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

interface SerializeStyle {
  indent: number;
  compact: boolean;
  eol: string;
}

const LANGUAGE_BY_FORMAT: Record<DesktopFormat, string> = {
  json: "json",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "jsonl",
  python: "python",
  javascript: "javascript",
  "mixed-log": "log",
  text: "plaintext",
};

const LABEL_BY_FORMAT: Record<DesktopFormat, string> = {
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  csv: "CSV",
  jsonl: "JSON Lines",
  python: "Python",
  javascript: "JavaScript",
  "mixed-log": "Mixed log",
  text: "Text",
};

export function desktopFormatLanguageId(format: DesktopFormat): string {
  return LANGUAGE_BY_FORMAT[format] ?? "plaintext";
}

export function desktopFormatLabel(format: DesktopFormat): string {
  return LABEL_BY_FORMAT[format] ?? format;
}

export function detectDesktopFormat(text: string, hint?: StructuredFormatHint): DesktopFormat {
  return detectStructuredFormat(text, hint);
}

export function isNativeStructuredFormat(format: DesktopFormat): boolean {
  return format !== "json" && format !== "text";
}

export function formatSupportsStructuralEdit(format: DesktopFormat): boolean {
  return format !== "mixed-log" && format !== "text";
}

function lineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\r") {
      if (source[i + 1] === "\n") i++;
      starts.push(i + 1);
    } else if (ch === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineEnd(source: string, start: number): number {
  let end = start;
  while (end < source.length && source[end] !== "\n" && source[end] !== "\r") end++;
  return end;
}

function diagnosticToNative(
  item: StructuredDiagnostic,
  source: string,
  starts: number[],
): NativeFormatDiagnostic {
  const lineIndex = Math.max(0, Math.min(starts.length - 1, (Math.floor(item.line) || 1) - 1));
  const start = starts[lineIndex] ?? 0;
  const end = lineEnd(source, start);
  const offset = Math.max(0, Math.min(source.length, start + Math.max(0, (Math.floor(item.column) || 1) - 1)));
  let length = 1;
  let cursor = Math.min(offset, end);
  while (cursor < end && cursor - offset < 80 && !/\s/.test(source[cursor])) cursor++;
  if (cursor > offset) length = cursor - offset;
  const excerpt = source.slice(start, end).trim().slice(0, 160);
  return { offset, length: Math.max(1, Math.min(length, Math.max(1, end - offset))), message: item.message, excerpt };
}

function normalizeDiagnostics(result: ParseResult, source: string): NativeFormatDiagnostic[] {
  const errors = result.diagnostics.filter((item) => item.severity === "error");
  const selected = result.ok ? [] : errors.length > 0 ? result.diagnostics : [
    {
      severity: "error" as const,
      message: "Unable to parse this document.",
      line: 1,
      column: 1,
    },
  ];
  const starts = lineStarts(source);
  return selected.map((item) => diagnosticToNative(item, source, starts));
}

function parseNative(format: DesktopFormat, source: string): ParseResult {
  switch (format) {
    case "yaml":
      return parseYamlText(source);
    case "toml":
      return parseTomlText(source);
    case "csv":
      return parseCsvText(source);
    case "jsonl": {
      const outcome = parseJsonLinesText(source);
      const ok = outcome.invalidCount === 0;
      return { ok, value: outcome.value, diagnostics: outcome.diagnostics };
    }
    case "python":
      return parseLiteralText(source, "python");
    case "javascript":
      return parseLiteralText(source, "javascript");
    case "mixed-log": {
      const outcome = parseMixedLogText(source);
      const ok = outcome.value !== undefined;
      return { ok, value: outcome.value, diagnostics: outcome.diagnostics };
    }
    case "json": {
      try {
        return { ok: true, value: JSON.parse(source), diagnostics: [] };
      } catch (error) {
        return {
          ok: false,
          diagnostics: [
            {
              severity: "error",
              message: error instanceof Error ? error.message : String(error),
              line: 1,
              column: 1,
            },
          ],
        };
      }
    }
    default:
      return { ok: true, value: source, diagnostics: [] };
  }
}

function normalizeValue(format: DesktopFormat, value: unknown): unknown {
  if (value !== undefined) return value;
  if (format === "csv" || format === "jsonl" || format === "mixed-log") return [];
  return null;
}

function normalizeEol(text: string, eol: string): string {
  if (eol === "\n") return text;
  return text.replace(/\r\n|\n/g, eol);
}

function detectIndent(source: string, fallback: number): number {
  const match = /\n([ \t]+)\S/.exec(source);
  if (!match) return fallback;
  if (match[1][0] === "\t") return fallback;
  const width = match[1].length;
  return width >= 1 && width <= 8 ? width : fallback;
}

function serializeValue(format: DesktopFormat, value: unknown, style: SerializeStyle): string | null {
  const normalized = normalizeValue(format, value);
  const eol = style.eol === "\r\n" ? "\r\n" : "\n";
  try {
    let output: string;
    switch (format) {
      case "yaml":
        output = serializeYaml(normalized, { indent: style.indent, compact: style.compact });
        break;
      case "toml":
        output = serializeToml(normalized, { indent: style.indent, compact: style.compact });
        break;
      case "csv":
        output = serializeCsv(normalized, { indent: style.indent, compact: style.compact, newline: eol });
        break;
      case "jsonl": {
        const rows = Array.isArray(normalized) ? normalized : [normalized];
        output = rows.map((row) => JSON.stringify(row === undefined ? null : row)).join(eol);
        break;
      }
      case "python":
        output = serializePythonLiteral(normalized, { indent: style.indent, compact: style.compact });
        break;
      case "javascript":
        output = serializeJavaScriptLiteral(normalized, { indent: style.indent, compact: style.compact });
        break;
      case "mixed-log":
        return null;
      default:
        output = JSON.stringify(normalized, null, style.compact ? 0 : style.indent);
    }
    if (format === "yaml" || format === "toml") output = normalizeEol(output, style.eol);
    if (format === "python" || format === "javascript") output = normalizeEol(output, style.eol);
    return output;
  } catch {
    return null;
  }
}

function sortKeys(value: unknown, descending: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => sortKeys(item, descending));
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    if (descending) keys.reverse();
    const result: Record<string, unknown> = {};
    for (const key of keys) result[key] = sortKeys((value as Record<string, unknown>)[key], descending);
    return result;
  }
  return value;
}

function sortTabular(value: unknown, descending: boolean): unknown {
  const rows = Array.isArray(value) ? [...value] : value;
  if (!Array.isArray(rows)) return value;
  const keyOf = (row: unknown): string => {
    if (Array.isArray(row)) return String(row[0] ?? "");
    if (row && typeof row === "object") {
      const first = Object.values(row as Record<string, unknown>)[0];
      return String(first ?? "");
    }
    return String(row ?? "");
  };
  return rows.sort((a, b) => {
    const result = keyOf(a).localeCompare(keyOf(b));
    return descending ? -result : result;
  });
}

function transformText(
  format: DesktopFormat,
  source: string,
  operation: NativeFormatOperation,
  options: { tabWidth: number; eol: string },
): string | null {
  if (format === "mixed-log" || format === "text" || format === "json") return null;
  const parsed = parseNative(format, source);
  if (!parsed.ok) return null;
  const value = normalizeValue(format, parsed.value);
  const style: SerializeStyle = {
    indent: Math.max(1, Math.min(8, options.tabWidth || 2)),
    compact: operation === "minify",
    eol: options.eol === "\r\n" ? "\r\n" : "\n",
  };
  if (operation === "sortAsc" || operation === "sortDesc") {
    const descending = operation === "sortDesc";
    const sorted = format === "csv" ? sortTabular(value, descending) : sortKeys(value, descending);
    return serializeValue(format, sorted, style);
  }
  return serializeValue(format, value, style);
}

function toCanonicalText(format: DesktopFormat, source: string): NativeCanonicalResult {
  const parsed = parseNative(format, source);
  const diagnostics = normalizeDiagnostics(parsed, source);
  if (!parsed.ok) return { diagnostics };
  const value = normalizeValue(format, parsed.value);
  let canonical: string;
  try {
    canonical = JSON.stringify(value, null, 2);
  } catch (error) {
    return {
      diagnostics: [
        {
          offset: 0,
          length: 1,
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  return { canonical, diagnostics };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mapScalarOffset(
  source: string,
  canonical: string,
  offset: number,
  length: number,
): { offset: number; length: number } | null {
  const raw = canonical.slice(offset, offset + length).trim();
  if (!raw) return null;
  if (/^[[{]/.test(raw)) return null;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    let value: string;
    try {
      value = JSON.parse(raw) as string;
    } catch {
      return null;
    }
    if (!value) return null;
    const quotedDouble = JSON.stringify(value);
    const candidates = [quotedDouble, `'${value.replace(/'/g, "''")}'`, value];
    for (const candidate of candidates) {
      const index = source.indexOf(candidate);
      if (index >= 0) return { offset: index, length: candidate.length };
    }
    return null;
  }
  if (/^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(raw)) {
    const match = new RegExp(`(^|[^A-Za-z0-9_])(${escapeRegExp(raw)})(?=$|[^A-Za-z0-9_])`).exec(source);
    if (match) return { offset: match.index + match[1].length, length: raw.length };
  }
  return null;
}

function createAdapter(format: DesktopFormat): NativeFormatAdapter {
  const label = desktopFormatLabel(format);
  return {
    id: format,
    languageId: desktopFormatLanguageId(format),
    label,
    toCanonical(source: string): NativeCanonicalResult {
      return toCanonicalText(format, source);
    },
    fromCanonical(canonical: string, originalSource: string): string | null {
      if (format === "mixed-log" || format === "text" || format === "json") return null;
      let value: unknown;
      try {
        value = JSON.parse(canonical);
      } catch {
        return null;
      }
      const style: SerializeStyle = {
        indent: detectIndent(originalSource, 2),
        compact: false,
        eol: originalSource.includes("\r\n") ? "\r\n" : "\n",
      };
      return serializeValue(format, value, style);
    },
    transform(source, operation, options) {
      return transformText(format, source, operation, options);
    },
    mapCanonicalOffset(source, canonical, offset, length) {
      return mapScalarOffset(source, canonical, offset, length);
    },
  };
}

const adapterCache = new Map<DesktopFormat, NativeFormatAdapter>();

/** Returns the native-format adapter used by the JSON pipeline, or null for JSON/text. */
export function desktopFormatAdapter(format: DesktopFormat): NativeFormatAdapter | null {
  if (!isNativeStructuredFormat(format)) return null;
  let adapter = adapterCache.get(format);
  if (!adapter) {
    adapter = createAdapter(format);
    adapterCache.set(format, adapter);
  }
  return adapter;
}

export function detectDesktopDocumentFormat(
  text: string,
  options?: { fileName?: string; language?: string },
): DesktopFormat {
  return detectDesktopFormat(text, { fileName: options?.fileName, language: options?.language });
}
