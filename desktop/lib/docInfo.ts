export type DocumentFormat = "json" | "jsonl" | "csv" | "yaml" | "toml" | "python" | "javascript" | "mixed-log" | "text";

export type DocumentRootType = "object" | "array" | "string" | "number" | "boolean" | "null" | "invalid" | "mixed";

export interface DocumentInfo {
  bytes: number;
  chars: number;
  lines: number;
  format: DocumentFormat;
  rootType: DocumentRootType;
  valid: boolean;
  nodes: number;
  maxDepth: number;
  objects: number;
  arrays: number;
  strings: number;
  numbers: number;
  booleans: number;
  nulls: number;
  /** Unique object keys across the whole document. */
  keys: number;
  /** Keys of the root object, or null when the root is not an object. */
  topLevelKeys: string[] | null;
  /** Length of the root array, when the root is an array. */
  arrayLength?: number;
  firstLine?: string;
}

export interface DocumentInfoOptions {
  fileName?: string;
  language?: string;
  formatHint?: string;
}

interface Stats {
  nodes: number;
  maxDepth: number;
  objects: number;
  arrays: number;
  strings: number;
  numbers: number;
  booleans: number;
  nulls: number;
  keys: Set<string>;
}

const STRONG_FORMAT_ALIASES: Record<string, DocumentFormat> = {
  json: "json",
  jsonc: "json",
  json5: "json",
  jsonl: "jsonl",
  ndjson: "jsonl",
  jsonlines: "jsonl",
  csv: "csv",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  python: "python",
  py: "python",
  "python-dict": "python",
  javascript: "javascript",
  js: "javascript",
  "js-object": "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
};

const EXTENSION_FORMATS: Record<string, DocumentFormat> = {
  json: "json",
  jsonc: "json",
  json5: "json",
  jsonl: "jsonl",
  ndjson: "jsonl",
  csv: "csv",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  py: "python",
  pyw: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
};

function normalizeHint(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim().toLowerCase().replace(/^\./, "");
  return value || undefined;
}

/** Map an explicit hint/language to a format. Plain text hints return undefined so detection can continue. */
function formatFromExplicitHint(raw: string | undefined): DocumentFormat | undefined {
  const hint = normalizeHint(raw);
  if (!hint) return undefined;
  if (hint === "text" || hint === "txt" || hint === "plaintext" || hint === "plain" || hint === "log") return undefined;
  return STRONG_FORMAT_ALIASES[hint];
}

function formatFromFileName(fileName: string | undefined): DocumentFormat | undefined {
  if (!fileName) return undefined;
  const base = fileName.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1);
  return EXTENSION_FORMATS[ext];
}

/** UTF-8 byte length with a manual fallback for runtimes without TextEncoder. */
export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      // BMP characters and lone surrogates (encoded as U+FFFD) take 3 bytes.
      bytes += 3;
    }
  }
  return bytes;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      lines++;
      if (text.charCodeAt(i + 1) === 10) i++;
    } else if (code === 10) {
      lines++;
    }
  }
  return lines;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  if (n < 1024) return `${Math.round(n)} B`;
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function findMatchingBracket(text: string, openIndex: number): number {
  const open = text[openIndex];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function hasEmbeddedJson(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch !== "{" && ch !== "[") continue;
    const end = findMatchingBracket(line, i);
    if (end === -1) continue;
    const candidate = line.slice(i, end + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") return true;
    } catch {
      // keep scanning for the next candidate
    }
  }
  return false;
}

function isJsonLine(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

function looksLikePython(text: string): boolean {
  if (/(?:^|[\s,{[(])(?:None|True|False)(?=$|[\s,}\])])/.test(text)) return true;
  if (/^[ \t]*(?:def|class|import|from)\s+[A-Za-z_]\w*/m.test(text)) return true;
  // Assignment of a dict-like literal with single-quoted keys.
  return /(?:^|\n)[A-Za-z_]\w*\s*=\s*\{[\s\S]*['"][^'"\n]+['"]\s*:/.test(text);
}

function looksLikeJavascript(text: string): boolean {
  if (/^[ \t]*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/m.test(text)) return true;
  if (/^[ \t]*(?:module\.exports|exports\.|export\s+default|export\s+const|export\s+function)/m.test(text)) return true;
  if (/=>/.test(text)) return true;
  if (/^[ \t]*function\s+[A-Za-z_$]*\s*\(/m.test(text)) return true;
  return false;
}

function looksLikeJsObjectLiteral(trimmed: string): boolean {
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
  // Single-quoted strings or unquoted identifier keys are JavaScript-only.
  if (/(?:^|[{,\s])'[^'\n]*'/.test(trimmed)) return true;
  return /(?:^|\n)[ \t]*(?:[A-Za-z_$][\w$]*)\s*:/.test(trimmed);
}

function looksLikeToml(text: string): boolean {
  if (/^[ \t]*\[[A-Za-z0-9_.\-"']+\][ \t]*(?:#.*)?$/m.test(text)) return true;
  return /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=[ \t]*\S/m.test(text);
}

function looksLikeYaml(text: string): boolean {
  if (/^[ \t]*(?:---|\.\.\.)[ \t]*$/m.test(text)) return true;
  if (/^[ \t]*(?:-[ \t]+\S|-[ \t]*$)/m.test(text)) return true;
  return /^[ \t]*[A-Za-z0-9_.-]+[ \t]*:(?:[ \t]|$)/m.test(text);
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function looksLikeCsv(lines: string[]): boolean {
  if (lines.length < 2) return false;
  const first = splitCsvLine(lines[0]);
  if (first.length < 2) return false;
  return lines.every((line) => splitCsvLine(line).length === first.length);
}

/** Heuristic content-only format detection. */
export function detectDocumentFormat(text: string): DocumentFormat {
  const trimmed = text.trim();
  if (!trimmed) return "text";

  if (/^[\[{]/.test(trimmed) && looksLikeJsObjectLiteral(trimmed)) {
    // Single-quoted strings or unquoted identifier keys are JavaScript-only.
    return "javascript";
  }

  try {
    JSON.parse(trimmed);
    return "json";
  } catch {
    // not a single JSON value; inspect line-oriented formats
  }

  const lines = trimmed.split(/\r\n|\n|\r/).filter((line) => line.trim().length > 0);
  if (lines.length >= 2 && lines.every(isJsonLine)) return "jsonl";

  if (lines.some((line) => !isJsonLine(line) && hasEmbeddedJson(line))) return "mixed-log";
  if (looksLikePython(trimmed)) return "python";
  if (looksLikeJavascript(trimmed)) return "javascript";
  if (looksLikeToml(trimmed)) return "toml";
  if (looksLikeYaml(trimmed)) return "yaml";
  if (looksLikeCsv(lines)) return "csv";
  // Brace/bracket-rooted content that failed parsing is still shown as (invalid) JSON.
  if (/^[\[{]/.test(trimmed)) return "json";
  return "text";
}

export function detectFormat(text: string, options?: DocumentInfoOptions): DocumentFormat {
  return (
    formatFromExplicitHint(options?.formatHint) ??
    formatFromExplicitHint(options?.language) ??
    formatFromFileName(options?.fileName) ??
    detectDocumentFormat(text)
  );
}

function emptyStats(): Stats {
  return {
    nodes: 0,
    maxDepth: 0,
    objects: 0,
    arrays: 0,
    strings: 0,
    numbers: 0,
    booleans: 0,
    nulls: 0,
    keys: new Set<string>(),
  };
}

function rootTypeOf(value: unknown): DocumentRootType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const type = typeof value;
  if (type === "object") return "object";
  if (type === "string") return "string";
  if (type === "number") return "number";
  if (type === "boolean") return "boolean";
  return "invalid";
}

/** Count JSON value nodes. The root value is at depth 1. */
function visitValue(value: unknown, depth: number, stats: Stats): void {
  stats.nodes++;
  if (depth > stats.maxDepth) stats.maxDepth = depth;
  if (value === null) {
    stats.nulls++;
    return;
  }
  if (Array.isArray(value)) {
    stats.arrays++;
    for (const item of value) visitValue(item, depth + 1, stats);
    return;
  }
  if (typeof value === "object") {
    stats.objects++;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      stats.keys.add(key);
      visitValue(child, depth + 1, stats);
    }
    return;
  }
  if (typeof value === "string") stats.strings++;
  else if (typeof value === "number") stats.numbers++;
  else if (typeof value === "boolean") stats.booleans++;
}

export function computeDocumentInfo(text: string, options?: DocumentInfoOptions): DocumentInfo {
  const source = typeof text === "string" ? text : "";
  const format = detectFormat(source, options);
  const lines = countLines(source);
  const base: DocumentInfo = {
    bytes: utf8ByteLength(source),
    chars: source.length,
    lines,
    format,
    rootType: "invalid",
    valid: false,
    nodes: 0,
    maxDepth: 0,
    objects: 0,
    arrays: 0,
    strings: 0,
    numbers: 0,
    booleans: 0,
    nulls: 0,
    keys: 0,
    topLevelKeys: null,
  };
  if (source.length > 0) base.firstLine = source.split(/\r\n|\n|\r/)[0];

  if (format === "json") {
    const trimmed = source.trim();
    if (!trimmed) return base;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return base;
    }
    const stats = emptyStats();
    visitValue(parsed, 1, stats);
    return {
      ...base,
      rootType: rootTypeOf(parsed),
      valid: true,
      nodes: stats.nodes,
      maxDepth: stats.maxDepth,
      objects: stats.objects,
      arrays: stats.arrays,
      strings: stats.strings,
      numbers: stats.numbers,
      booleans: stats.booleans,
      nulls: stats.nulls,
      keys: stats.keys.size,
      topLevelKeys: parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : null,
      arrayLength: Array.isArray(parsed) ? parsed.length : undefined,
    };
  }

  if (format === "jsonl") {
    const records = source
      .split(/\r\n|\n|\r/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (records.length === 0) return base;
    const parsedRecords: unknown[] = [];
    for (const line of records) {
      try {
        parsedRecords.push(JSON.parse(line));
      } catch {
        return base;
      }
    }
    const stats = emptyStats();
    const rootTypes = new Set<DocumentRootType>();
    for (const record of parsedRecords) {
      rootTypes.add(rootTypeOf(record));
      visitValue(record, 1, stats);
    }
    const rootType: DocumentRootType = rootTypes.size === 1 ? Array.from(rootTypes)[0] : "mixed";
    return {
      ...base,
      rootType,
      valid: true,
      nodes: stats.nodes,
      maxDepth: stats.maxDepth,
      objects: stats.objects,
      arrays: stats.arrays,
      strings: stats.strings,
      numbers: stats.numbers,
      booleans: stats.booleans,
      nulls: stats.nulls,
      keys: stats.keys.size,
    };
  }

  return base;
}
