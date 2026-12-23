import { isPlainObject, splitLines, stripBom, type StructuredFormat } from "./util";
import { findEmbeddedJsonMatches, parseJsonText } from "./logs";
import { parseTomlText } from "./toml";
import { parseYamlText } from "./yaml";
import { parseCsvText } from "./csv";

export interface StructuredFormatHint {
  fileName?: string;
  language?: string;
}

const EXTENSION_FORMAT: Record<string, StructuredFormat> = {
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "jsonl",
  ndjson: "jsonl",
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "javascript",
  jsx: "javascript",
  tsx: "javascript",
};

function formatFromFileName(fileName: string | undefined): StructuredFormat | undefined {
  if (!fileName) return undefined;
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const extension = base.slice(dot + 1).toLowerCase();
  return EXTENSION_FORMAT[extension];
}

function formatFromLanguage(language: string | undefined): StructuredFormat | undefined {
  if (!language) return undefined;
  const normalized = language.trim().toLowerCase();
  switch (normalized) {
    case "json":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "toml":
      return "toml";
    case "csv":
      return "csv";
    case "jsonl":
    case "ndjson":
    case "json-lines":
    case "jsonlines":
      return "jsonl";
    case "python":
    case "py":
      return "python";
    case "javascript":
    case "js":
    case "typescript":
    case "ts":
    case "jsx":
    case "tsx":
      return "javascript";
    case "mixed-log":
    case "mixedlog":
    case "log":
      return "mixed-log";
    case "text":
    case "plaintext":
    case "plain":
      // Generic editor language hints should not block content sniffing.
      return undefined;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// Content heuristics
// ---------------------------------------------------------------------------

/** Remove quoted string contents so markers inside strings do not confuse detection. */
function stripQuotedContent(text: string): string {
  let out = "";
  let i = 0;
  const length = text.length;
  while (i < length) {
    const ch = text[i];
    if (ch === "#") {
      out += "#";
      while (i < length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      out += "//";
      i += 2;
      while (i < length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      out += "/*";
      i += 2;
      const closing = text.indexOf("*/", i);
      i = closing === -1 ? length : closing + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      if (text.startsWith(ch.repeat(3), i)) {
        const closing = text.indexOf(ch.repeat(3), i + 3);
        if (closing === -1) break;
        i = closing + 3;
        out += " ";
        continue;
      }
      i++;
      while (i < length) {
        const c = text[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === ch) {
          i++;
          break;
        }
        if (c === "\n" && ch !== "`") break;
        i++;
      }
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function isStrongCodeLine(line: string): boolean {
  return (
    /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*/.test(line) ||
    /^\s*(?:function|class|def|import|export|return)\b/.test(line) ||
    /^\s*[A-Za-z_$][\w$]*\s*=\s*[\[{(]/.test(line) ||
    /=>/.test(line)
  );
}

function detectCodeLiteral(text: string): "python" | "javascript" | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  let expr = trimmed;
  const assignment = /^[A-Za-z_$][\w$]*\s*=\s*([\s\S]+)$/.exec(trimmed);
  if (assignment) expr = assignment[1].trim();
  const first = expr[0];
  const isContainer = first === "{" || first === "[" || first === "(";

  if (isContainer) {
    const skeleton = stripQuotedContent(expr);
    const pythonToken = /\b(?:True|False|None)\b/.test(skeleton);
    const jsToken = /\b(?:true|false|null|undefined|NaN|Infinity)\b/.test(skeleton);
    const unquotedKey = /(?:^|[{,(]|\n)\s*[A-Za-z_$][\w$]*\s*:/.test(skeleton);
    const singleQuoted = /'(?:[^'\\\r\n]|\\.)*'/.test(expr);
    const tripleQuoted = /'''|"""/.test(expr);
    const hashComment = skeleton.includes("#");
    const jsComment = skeleton.includes("//") || skeleton.includes("/*");
    const trailingComma = /,\s*[}\])]/.test(skeleton);
    const arrow = skeleton.includes("=>");

    if (jsToken) {
      // Mixed Python-looking identifier keys plus JS truthy/null tokens are JS.
      return "javascript";
    }
    if (pythonToken) {
      if (unquotedKey && jsComment) return "javascript";
      return "python";
    }
    if (tripleQuoted || (hashComment && !jsComment)) {
      if (unquotedKey || jsComment) return "javascript";
      return "python";
    }
    if (jsComment || unquotedKey || singleQuoted || trailingComma || arrow) return "javascript";
    // A container with no JavaScript/Python markers that JSON.parse rejected
    // is usually malformed data or JSON-lines-with-noise, not a JS literal.
    // Leave it unclassified so logs/JSONL heuristics can handle it.
    return null;
  }

  // Small program-level hints (not full literal parsers; parsing will report
  // a clear diagnostic for non-literal code such as calls or declarations).
  const jsProgram =
    /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/m.test(trimmed) ||
    /^\s*(?:function|class)\s+[A-Za-z_$][\w$]*/m.test(trimmed) ||
    /^\s*(?:import|export)\s/m.test(trimmed) ||
    skeletonHasArrow(trimmed);
  const pyProgram =
    /^\s*def\s+[A-Za-z_]\w*\s*\(/m.test(trimmed) ||
    /^\s*(?:import|from)\s+[A-Za-z_]/m.test(trimmed) ||
    /^\s*class\s+[A-Za-z_]\w*\s*[:(]/m.test(trimmed);
  if (jsProgram && !pyProgram) return "javascript";
  if (pyProgram && !jsProgram) return "python";
  return null;
}

function skeletonHasArrow(text: string): boolean {
  return stripQuotedContent(text).includes("=>");
}

function looksLikeToml(text: string): boolean {
  const hasTableHeader = /^\s*\[\[?[^\]\r\n]+\]\]?\s*(?:#.*)?$/m.test(text);
  const hasAssignment =
    /^\s*(?:[A-Za-z0-9_-]+|"[^"\r\n]*"|'[^'\r\n]*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"\r\n]*"|'[^'\r\n]*'))*\s*=\s*\S/m.test(
      text
    );
  if (!hasTableHeader && !hasAssignment) return false;
  const parsed = parseTomlText(text);
  return parsed.ok === true && (hasTableHeader || hasAssignment);
}

/** True when embedded JSON values are surrounded by non-JSON text on their line. */
function hasEmbeddedJsonNoise(text: string): boolean {
  const { matches } = findEmbeddedJsonMatches(text);
  for (const match of matches) {
    const newlineBefore = text.lastIndexOf("\n", Math.max(0, match.start - 1));
    const lineStart = newlineBefore === -1 ? 0 : newlineBefore + 1;
    const newlineAfter = text.indexOf("\n", match.end - 1);
    const lineEnd = newlineAfter === -1 ? text.length : newlineAfter;
    const before = text.slice(lineStart, match.start).trim();
    const after = text.slice(match.end, lineEnd).trim();
    if (before !== "" || after !== "") return true;
  }
  return false;
}

function looksLikeCsv(text: string): boolean {
  const lines = splitLines(text).filter((line) => line.trim() !== "");
  if (lines.length < 2) return false;
  const firstChar = text.trimStart()[0];
  if (firstChar === "{" || firstChar === "[" || firstChar === "<") return false;
  if (/^\s*(?:const|let|var|function|class|def|import|export)\s/m.test(text)) return false;
  if (!lines[0].includes(",")) return false;
  const parsed = parseCsvText(text);
  if (!parsed.ok || parsed.value === undefined) return false;
  const value = parsed.value;
  if (!Array.isArray(value)) return false;
  if (value.length === 0) return false;
  if (isPlainObject(value[0])) {
    // Header-object mode: reject ragged rows (Papaparse-style overflow bucket).
    return value.every(
      (row) => isPlainObject(row) && !Object.prototype.hasOwnProperty.call(row, "__parsed_extra")
    );
  }
  // Un-headered row arrays that merely contain embedded JSON are log noise, not CSV.
  if (hasEmbeddedJsonNoise(text)) return false;
  if (value.every((row) => Array.isArray(row))) {
    const width = (value[0] as unknown[]).length;
    if (width < 2) return false;
    return value.every((row) => Array.isArray(row) && row.length === width);
  }
  return false;
}

function looksLikeYaml(text: string): boolean {
  const lines = splitLines(text);
  const meaningful = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !trimmed.startsWith("#");
  });
  if (meaningful.length === 0) return false;
  const hasDocumentMarker = meaningful.some((line) => line.trim() === "---");
  const hasSequenceItem = meaningful.some((line) => /^\s*-(?:\s|$)/.test(line));
  const mappingPattern =
    /^(?:"[^"\r\n]*"|'[^'\r\n]*'|[A-Za-z0-9_.$\/-][A-Za-z0-9_.$\/ -]*):(?:\s|$)/;
  const hasMapping = meaningful.some((line) => mappingPattern.test(line.trimStart()));
  if (!hasDocumentMarker && !hasSequenceItem && !hasMapping) return false;
  // YAML parser must accept the document; this rejects comma-broken JS/Python
  // object literals that happen to contain "key: value" lines.
  const parsed = parseYamlText(text);
  return parsed.ok === true;
}

function hasLogPrefixedNoise(text: string): boolean {
  const lines = splitLines(text);
  const logPrefix = /^\s*(?:\[?\s*(?:\d{4}[-/]\d{2}[-/]\d{2}[T ]?\d{0,2}:?\d{0,2}|(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL))\b|\[(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\])/i;
  return lines.some((line) => {
    if (line.trim() === "") return false;
    let isPureJson = false;
    try {
      JSON.parse(line.trim());
      isPureJson = true;
    } catch {
      isPureJson = false;
    }
    return !isPureJson && logPrefix.test(line);
  });
}

function looksLikeMixedLog(text: string, logPrefixedOnly = false): boolean {
  if (stripBom(text).trim() === "") return false;
  const lines = splitLines(text);
  if (lines.some(isStrongCodeLine)) return false;
  const { matches } = findEmbeddedJsonMatches(text);
  if (matches.length === 0) return false;

  const logPrefixed = hasLogPrefixedNoise(text);
  if (logPrefixedOnly) return logPrefixed;
  if (hasEmbeddedJsonNoise(text) || logPrefixed) return true;

  // JSON lines mixed with plain noise lines (e.g. one pure JSON line, one
  // prose/noise line, another JSON line) are mixed logs, not a JS literal.
  let hasPureJsonLine = false;
  let hasNoiseLine = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    try {
      JSON.parse(trimmed);
      hasPureJsonLine = true;
    } catch {
      hasNoiseLine = true;
    }
  }
  return hasPureJsonLine && hasNoiseLine;
}

function looksLikeJsonLines(text: string): boolean {
  const lines = splitLines(text)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length < 2) return false;
  let validCount = 0;
  let jsonLookingCount = 0;
  for (const line of lines) {
    try {
      JSON.parse(line);
      validCount++;
      jsonLookingCount++;
    } catch {
      // Malformed lines that still start like a JSON value are tolerated so
      // JSONL with a few broken rows is still recognized as JSONL.
      if (/^(?:\{|\[|"|[\d\-tfn])/.test(line)) jsonLookingCount++;
    }
  }
  if (validCount === lines.length) return true;
  return validCount >= 1 && validCount >= Math.ceil(lines.length / 2) && jsonLookingCount === lines.length;
}

export function detectStructuredFormat(text: string, hint?: StructuredFormatHint): StructuredFormat {
  try {
    const fromFileName = formatFromFileName(hint?.fileName);
    if (fromFileName) return fromFileName;
    const fromLanguage = formatFromLanguage(hint?.language);
    if (fromLanguage) return fromLanguage;

    const source = stripBom(typeof text === "string" ? text : String(text ?? ""));
    const trimmed = source.trim();
    if (trimmed === "") return "text";

    // 1. Strict JSON (a single value wins over every heuristic).
    if (parseJsonText(source).ok) return "json";

    // 2. JSON Lines: every non-empty line is a complete JSON value.
    if (looksLikeJsonLines(source)) return "jsonl";

    // 3. TOML: table headers and/or key = value assignments that parse cleanly.
    if (looksLikeToml(source)) return "toml";

    // 4. Python / JavaScript literals and small code programs.
    const codeLiteral = detectCodeLiteral(source);
    if (codeLiteral) return codeLiteral;

    // 5. Log-prefixed mixed logs (must beat YAML mapping / CSV heuristics for
    // lines like `INFO: {"event":"start"}` or timestamp-prefixed JSON).
    if (looksLikeMixedLog(source, true)) return "mixed-log";

    // 6. YAML: block mappings / sequences / document markers accepted by parser.
    // Checked before CSV so sequence items containing commas stay YAML.
    if (looksLikeYaml(source)) return "yaml";

    // 7. CSV: consistent comma-separated rows with a header-like or uniform shape.
    // Embedded JSON noise is rejected by looksLikeCsv, so real log lines with
    // comma-separated payloads fall through to mixed-log below.
    if (looksLikeCsv(source)) return "csv";

    // 8. Mixed logs without log-level prefixes: embedded JSON plus noise lines.
    if (looksLikeMixedLog(source)) return "mixed-log";

    return "text";
  } catch {
    return "text";
  }
}
