import {
  diagnostic,
  errorMessage,
  hasErrors,
  isPlainObject,
  normalizeIndent,
  setOwnProperty,
  stripBom,
  type DiagnosticSeverity,
  type StructuredDiagnostic,
  type StructuredFormat,
} from "./formats/util";
import {
  parseJsonLinesText,
  parseJsonText,
  parseMixedLogText,
} from "./formats/logs";
import { parseYamlText, serializeYaml } from "./formats/yaml";
import { parseTomlText, serializeToml } from "./formats/toml";
import { parseCsvText, serializeCsv } from "./formats/csv";
import {
  parseLiteralText,
  serializeJavaScriptLiteral,
  serializePythonLiteral,
} from "./formats/literal";
import { detectStructuredFormat, type StructuredFormatHint } from "./formats/detect";

export type {
  DiagnosticSeverity,
  StructuredDiagnostic,
  StructuredFormat,
} from "./formats/util";
export type { StructuredFormatHint } from "./formats/detect";
export type { YamlSerializeOptions } from "./formats/yaml";
export type { TomlSerializeOptions } from "./formats/toml";
export type { CsvSerializeOptions, CsvParseOutcome } from "./formats/csv";
export type { LiteralLanguage, LiteralSerializeOptions } from "./formats/literal";
export { serializeYaml, parseYamlText } from "./formats/yaml";
export { serializeToml, parseTomlText } from "./formats/toml";
export { serializeCsv, parseCsvText } from "./formats/csv";
export { detectStructuredFormat };

export const STRUCTURED_FORMATS: readonly StructuredFormat[] = [
  "json",
  "yaml",
  "toml",
  "csv",
  "jsonl",
  "python",
  "javascript",
  "mixed-log",
  "text",
];

export type StructuredConversionTarget = "json" | "yaml" | "toml" | "csv";

export interface StructuredParseOptions extends StructuredFormatHint {
  format?: StructuredFormat;
}

export interface StructuredParseResult {
  format: StructuredFormat;
  ok: boolean;
  value?: unknown;
  json?: string;
  diagnostics: StructuredDiagnostic[];
}

export interface StructuredSerializeOptions {
  indent?: number;
  compact?: boolean;
}

export interface StructuredTransformOptions extends StructuredFormatHint {
  format?: StructuredFormat;
  indent?: number;
}

export interface StructuredTransformResult {
  ok: boolean;
  text: string;
  format: StructuredFormat;
  diagnostics: StructuredDiagnostic[];
}

export interface StructuredSortOptions extends StructuredFormatHint {
  format?: StructuredFormat;
  recursive?: boolean;
  indent?: number;
}

export interface StructuredConvertResult {
  ok: boolean;
  text: string;
  diagnostics: StructuredDiagnostic[];
}

export const MIXED_LOG_REWRITE_INFO =
  "Mixed log format cannot be rewritten faithfully; returning the original text unchanged. Convert to JSON to extract embedded JSON records.";

const KNOWN_FORMATS = new Set<string>(STRUCTURED_FORMATS);

function isKnownFormat(value: unknown): value is StructuredFormat {
  return typeof value === "string" && KNOWN_FORMATS.has(value);
}

function resolveFormat(
  text: string,
  options?: { format?: StructuredFormat; fileName?: string; language?: string }
): StructuredFormat {
  if (options?.format && isKnownFormat(options.format)) return options.format;
  return detectStructuredFormat(text, { fileName: options?.fileName, language: options?.language });
}

function inputToString(text: unknown): string {
  return typeof text === "string" ? text : String(text ?? "");
}

function makeJsonPreview(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === "string" ? json : undefined;
  } catch {
    return undefined;
  }
}

function withValue(
  format: StructuredFormat,
  ok: boolean,
  value: unknown,
  diagnostics: StructuredDiagnostic[]
): StructuredParseResult {
  if (value === undefined) {
    return { format, ok, diagnostics };
  }
  const json = makeJsonPreview(value);
  return json === undefined
    ? { format, ok, value, diagnostics }
    : { format, ok, value, json, diagnostics };
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export function parseStructuredDocument(
  text: string,
  formatOrOptions?: StructuredFormat | StructuredParseOptions
): StructuredParseResult {
  const input = inputToString(text);
  const options: StructuredParseOptions =
    typeof formatOrOptions === "string" ? { format: formatOrOptions } : formatOrOptions ?? {};
  let format: StructuredFormat = "text";

  try {
    format = resolveFormat(input, options);
    const source = stripBom(input);

    switch (format) {
      case "text":
        return { format, ok: true, diagnostics: [] };

      case "json": {
        const outcome = parseJsonText(input);
        if (outcome.ok) return withValue(format, true, outcome.value, outcome.diagnostics);
        return { format, ok: false, diagnostics: outcome.diagnostics };
      }

      case "jsonl": {
        const outcome = parseJsonLinesText(input);
        const ok = outcome.invalidCount === 0 && !hasErrors(outcome.diagnostics);
        if (outcome.value !== undefined) {
          return withValue(format, ok, outcome.value, outcome.diagnostics);
        }
        return { format, ok, diagnostics: outcome.diagnostics };
      }

      case "mixed-log": {
        const outcome = parseMixedLogText(input);
        const ok = outcome.value !== undefined && !hasErrors(outcome.diagnostics);
        if (outcome.value !== undefined) {
          return withValue(format, ok, outcome.value, outcome.diagnostics);
        }
        return { format, ok: false, diagnostics: outcome.diagnostics };
      }

      case "csv": {
        const outcome = parseCsvText(source);
        return withValue(format, outcome.ok, outcome.value, outcome.diagnostics);
      }

      case "yaml": {
        const outcome = parseYamlText(source);
        if (outcome.ok && "value" in outcome) {
          return withValue(format, true, outcome.value, outcome.diagnostics);
        }
        return { format, ok: false, diagnostics: outcome.diagnostics };
      }

      case "toml": {
        const outcome = parseTomlText(source);
        if (outcome.ok && "value" in outcome) {
          return withValue(format, true, outcome.value, outcome.diagnostics);
        }
        return { format, ok: false, diagnostics: outcome.diagnostics };
      }

      case "python":
      case "javascript": {
        const outcome = parseLiteralText(source, format);
        if (outcome.ok) return withValue(format, true, outcome.value, outcome.diagnostics);
        return { format, ok: false, diagnostics: outcome.diagnostics };
      }

      default:
        return { format, ok: false, diagnostics: [diagnostic("error", `Unsupported format ${JSON.stringify(format)}.`, 1, 1)] };
    }
  } catch (err) {
    return {
      format,
      ok: false,
      diagnostics: [diagnostic("error", errorMessage(err), 1, 1)],
    };
  }
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function serializeJsonLinesValue(value: unknown, compact: boolean): string {
  const records = Array.isArray(value) ? value : [value];
  if (records.length === 0) return "";
  const lines = records.map((record) => {
    const serialized = JSON.stringify(record);
    if (serialized === undefined) {
      throw new Error("Cannot serialize undefined value as JSON Lines.");
    }
    return serialized;
  });
  return lines.join("\n") + (compact ? "" : "\n");
}

function ensureTrailingNewline(text: string): string {
  return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

export function serializeStructuredDocument(
  value: unknown,
  format: StructuredFormat,
  options: StructuredSerializeOptions = {}
): string {
  const indent = normalizeIndent(options.indent, 2);
  const compact = options.compact === true;

  switch (format) {
    case "json": {
      const serialized = compact
        ? JSON.stringify(value)
        : JSON.stringify(value, null, indent);
      if (serialized === undefined) {
        throw new Error("Cannot serialize undefined value as JSON.");
      }
      return compact ? serialized : `${serialized}\n`;
    }

    case "yaml": {
      const text = serializeYaml(value, { indent, compact });
      return compact ? text.replace(/\n+$/, "") : ensureTrailingNewline(text);
    }

    case "toml":
      return serializeToml(value, { indent, compact });

    case "csv":
      return serializeCsv(value, { indent, compact });

    case "jsonl":
      return serializeJsonLinesValue(value, compact);

    case "python":
    case "javascript": {
      const text =
        format === "python"
          ? serializePythonLiteral(value, { indent, compact })
          : serializeJavaScriptLiteral(value, { indent, compact });
      return compact ? text : `${text}\n`;
    }

    case "mixed-log":
      throw new Error(
        "Mixed log format is text-only and cannot be serialized from a value; extract records and convert to JSON, YAML, TOML, or CSV instead."
      );

    case "text":
      return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);

    default:
      throw new Error(`Unsupported serialization format ${JSON.stringify(format)}.`);
  }
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortValueKeys(value: unknown, recursive: boolean): unknown {
  if (Array.isArray(value)) {
    return recursive ? value.map((item) => sortValueKeys(item, true)) : value;
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value).sort(compareKeys);
    for (const key of keys) {
      const entryValue = value[key];
      setOwnProperty(sorted, key, recursive ? sortValueKeys(entryValue, true) : entryValue);
    }
    return sorted;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Format / minify / sort transforms
// ---------------------------------------------------------------------------

function applyTransform(
  text: string,
  options: StructuredTransformOptions,
  mode: "format" | "minify" | "sort"
): StructuredTransformResult {
  const input = inputToString(text);
  let format: StructuredFormat = "text";

  try {
    format = resolveFormat(input, options);

    if (format === "text") {
      return { ok: true, text: input, format, diagnostics: [] };
    }
    if (format === "mixed-log") {
      return {
        ok: true,
        text: input,
        format,
        diagnostics: [diagnostic("info", MIXED_LOG_REWRITE_INFO, 1, 1)],
      };
    }

    const parsed = parseStructuredDocument(input, format);
    if (!parsed.ok) {
      return { ok: false, text: input, format, diagnostics: parsed.diagnostics };
    }
    if (parsed.value === undefined) {
      return {
        ok: false,
        text: input,
        format,
        diagnostics: [
          ...parsed.diagnostics,
          diagnostic("error", `Format "${format}" does not contain a structured value.`, 1, 1),
        ],
      };
    }

    const recursive = (options as StructuredSortOptions).recursive !== false;
    const value = mode === "sort" ? sortValueKeys(parsed.value, recursive) : parsed.value;
    const serialized = serializeStructuredDocument(value, format, {
      indent: options.indent,
      compact: mode === "minify",
    });
    return { ok: true, text: serialized, format, diagnostics: parsed.diagnostics };
  } catch (err) {
    return {
      ok: false,
      text: input,
      format,
      diagnostics: [diagnostic("error", errorMessage(err), 1, 1)],
    };
  }
}

export function formatStructuredDocument(
  text: string,
  options: StructuredTransformOptions = {}
): StructuredTransformResult {
  return applyTransform(text, options, "format");
}

export function minifyStructuredDocument(
  text: string,
  options: StructuredTransformOptions = {}
): StructuredTransformResult {
  return applyTransform(text, options, "minify");
}

export function sortStructuredDocument(
  text: string,
  options: StructuredSortOptions = {}
): StructuredTransformResult {
  return applyTransform(text, options, "sort");
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

export function convertStructuredDocument(
  text: string,
  target: StructuredConversionTarget,
  sourceFormat?: StructuredFormat
): StructuredConvertResult {
  const input = inputToString(text);
  try {
    if (target !== "json" && target !== "yaml" && target !== "toml" && target !== "csv") {
      return {
        ok: false,
        text: "",
        diagnostics: [diagnostic("error", `Unsupported conversion target ${JSON.stringify(target)}.`, 1, 1)],
      };
    }

    const source: StructuredFormat =
      sourceFormat && isKnownFormat(sourceFormat)
        ? sourceFormat
        : detectStructuredFormat(input);

    if (source === "text") {
      return {
        ok: false,
        text: "",
        diagnostics: [
          diagnostic(
            "error",
            `Cannot convert plain text to ${target.toUpperCase()}: no structured format was detected.`,
            1,
            1
          ),
        ],
      };
    }

    const parsed = parseStructuredDocument(input, source);
    const nonErrorDiagnostics = parsed.diagnostics.filter((entry) => entry.severity !== "error");
    if (!parsed.ok) {
      return {
        ok: false,
        text: "",
        diagnostics: parsed.diagnostics.some((entry) => entry.severity === "error")
          ? parsed.diagnostics
          : [...parsed.diagnostics, diagnostic("error", `Failed to parse source as ${source}.`, 1, 1)],
      };
    }
    if (parsed.value === undefined) {
      return {
        ok: false,
        text: "",
        diagnostics: [
          ...nonErrorDiagnostics,
          diagnostic("error", `Format "${source}" has no structured value to convert to ${target}.`, 1, 1),
        ],
      };
    }

    const value = parsed.value;
    let output: string;

    switch (target) {
      case "json":
        output = serializeStructuredDocument(value, "json", { compact: false, indent: 2 });
        break;
      case "yaml":
        output = serializeStructuredDocument(value, "yaml", { compact: false, indent: 2 });
        break;
      case "toml": {
        // TOML requires a top-level table. Plain objects serialize directly;
        // arrays, scalars, and null are deterministically wrapped under "items".
        const tomlValue: unknown = isPlainObject(value) ? value : { items: value };
        output = serializeToml(tomlValue, { compact: false });
        break;
      }
      case "csv":
        output = serializeCsv(value, { compact: false });
        break;
      default:
        return {
          ok: false,
          text: "",
          diagnostics: [diagnostic("error", `Unsupported conversion target ${JSON.stringify(target)}.`, 1, 1)],
        };
    }

    return { ok: true, text: output, diagnostics: nonErrorDiagnostics };
  } catch (err) {
    return {
      ok: false,
      text: "",
      diagnostics: [
        diagnostic("error", `Conversion to ${String(target).toUpperCase()} failed: ${errorMessage(err)}`, 1, 1),
      ],
    };
  }
}

// ---------------------------------------------------------------------------
// Editor integration helpers (Monaco language ids / filename hints)
// ---------------------------------------------------------------------------

const FORMAT_LANGUAGE: Record<StructuredFormat, string> = {
  json: "json",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "json",
  python: "python",
  javascript: "javascript",
  "mixed-log": "plaintext",
  text: "plaintext",
};

const FORMAT_EXTENSION: Record<StructuredFormat, string> = {
  json: "json",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "jsonl",
  python: "py",
  javascript: "js",
  "mixed-log": "log",
  text: "txt",
};

export function languageForFormat(format: StructuredFormat): string {
  return FORMAT_LANGUAGE[format] ?? "plaintext";
}

export function extensionForFormat(format: StructuredFormat): string {
  return FORMAT_EXTENSION[format] ?? "txt";
}

/** Suggest a filename for a format, e.g. format "yaml" -> "document.yaml". */
export function fileNameForFormat(format: StructuredFormat, baseName = "document"): string {
  const cleaned = baseName.trim().replace(/[\\/]/g, "_") || "document";
  const withoutKnownExtension = cleaned.replace(
    /\.(?:json|yaml|yml|toml|csv|jsonl|ndjson|py|js|mjs|cjs|ts|tsx|jsx|log|txt)$/i,
    ""
  );
  return `${withoutKnownExtension}.${extensionForFormat(format)}`;
}
