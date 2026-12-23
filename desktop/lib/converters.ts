export type ConvertFormat = "json" | "csv" | "yaml" | "toml";

export interface ConvertResult {
  text: string;
  error?: string;
  warnings: string[];
}

export interface ConvertOptions {
  /** CSV -> JSON: interpret the first row as a header row (default: true). */
  withHeader?: boolean;
  /** JSON -> CSV: emit a header row (default: true). */
  csvHeader?: boolean;
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function parseJsonValue(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch (err) {
    throw new Error(`Invalid JSON: ${errorMessage(err)}`);
  }
}

// ---------------------------------------------------------------------------
// CSV parsing / stringifying
// ---------------------------------------------------------------------------

interface CsvRow {
  fields: string[];
  line: number;
}

interface CsvParseOptions {
  // Reserved for future strictness flags.
  strict?: boolean;
}

function parseCsvRows(input: string, _options: CsvParseOptions = {}): CsvRow[] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;
  let fieldWasQuoted = false;
  let atFieldStart = true;
  let line = 1;
  let rowStartLine = 1;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        afterQuote = true;
        i++;
        continue;
      }
      if (ch === "\r") {
        if (text[i + 1] === "\n") {
          field += "\r\n";
          i += 2;
        } else {
          field += "\r";
          i++;
        }
        line++;
        continue;
      }
      if (ch === "\n") {
        field += "\n";
        i++;
        line++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (afterQuote) {
      if (ch === ",") {
        fields.push(field);
        field = "";
        afterQuote = false;
        fieldWasQuoted = false;
        atFieldStart = true;
        i++;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i += 2;
        else i++;
        fields.push(field);
        rows.push({ fields, line: rowStartLine });
        fields = [];
        field = "";
        afterQuote = false;
        fieldWasQuoted = false;
        atFieldStart = true;
        line++;
        rowStartLine = line;
        continue;
      }
      throw new Error(
        `CSV parse error on line ${line}: unexpected character ${JSON.stringify(ch)} after closing quote`
      );
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      fieldWasQuoted = true;
      i++;
      continue;
    }

    if (ch === ",") {
      fields.push(field);
      field = "";
      atFieldStart = true;
      fieldWasQuoted = false;
      i++;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 2;
      else i++;
      const isBlankRow = fields.length === 0 && field === "" && !fieldWasQuoted;
      if (!isBlankRow) {
        fields.push(field);
        rows.push({ fields, line: rowStartLine });
      }
      fields = [];
      field = "";
      atFieldStart = true;
      fieldWasQuoted = false;
      line++;
      rowStartLine = line;
      continue;
    }

    field += ch;
    atFieldStart = false;
    i++;
  }

  if (inQuotes) {
    throw new Error(`CSV parse error: unterminated quoted field starting on line ${rowStartLine}`);
  }

  const hasPending = fields.length > 0 || field !== "" || fieldWasQuoted;
  if (hasPending) {
    fields.push(field);
    rows.push({ fields, line: rowStartLine });
  }

  return rows;
}

function stringifyCsvField(field: string): string {
  if (
    field.includes(",") ||
    field.includes('"') ||
    field.includes("\n") ||
    field.includes("\r") ||
    /^\s|\s$/.test(field)
  ) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}

function stringifyCsvRow(fields: string[]): string {
  return fields.map(stringifyCsvField).join(",");
}

function csvToJsonValue(
  input: string,
  withHeader: boolean,
  warnings: string[]
): unknown {
  const rows = parseCsvRows(input);
  if (rows.length === 0) {
    throw new Error("CSV input contains no rows");
  }

  if (withHeader) {
    const header = rows[0].fields;
    const seenHeaders = new Set<string>();
    const duplicateHeaders = new Set<string>();
    for (const name of header) {
      if (seenHeaders.has(name)) duplicateHeaders.add(name);
      seenHeaders.add(name);
    }
    for (const name of duplicateHeaders) {
      warnings.push(
        `Duplicate CSV header ${JSON.stringify(name)}; later columns overwrite earlier ones.`
      );
    }
    const width = header.length;
    const result: Record<string, string>[] = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (row.fields.length !== width) {
        warnings.push(
          `Row ${row.line}: expected ${width} column(s), found ${row.fields.length}.`
        );
      }
      const obj: Record<string, string> = {};
      for (let c = 0; c < width; c++) {
        obj[header[c]] = row.fields[c] ?? "";
      }
      result.push(obj);
    }
    return result;
  }

  const width = rows[0].fields.length;
  const result: string[][] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row.fields.length !== width) {
      warnings.push(
        `Row ${row.line}: expected ${width} column(s), found ${row.fields.length}.`
      );
    }
    result.push([...row.fields]);
  }
  return result;
}

function scalarToCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function isScalarJsonValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function jsonValueToCsvCell(
  value: unknown,
  rowLabel: string,
  columnLabel: string,
  warnings: string[]
): string {
  if (isScalarJsonValue(value)) {
    return scalarToCsvCell(value);
  }
  warnings.push(
    `${rowLabel}, ${columnLabel}: non-scalar value was serialized with JSON.stringify.`
  );
  return JSON.stringify(value);
}

function jsonToCsvText(
  value: unknown,
  includeHeader: boolean,
  warnings: string[]
): string {
  if (!Array.isArray(value)) {
    throw new Error(
      `JSON to CSV requires the root value to be an array, received ${describeType(value)}.`
    );
  }
  if (value.length === 0) {
    warnings.push("Root array is empty; produced empty CSV.");
    return "";
  }

  const allObjects = value.every((item) => isPlainObject(item));
  const allArrays = value.every((item) => Array.isArray(item));

  if (allObjects) {
    const objects = value as Record<string, unknown>[];
    const header: string[] = [];
    const headerSet = new Set<string>();
    for (const obj of objects) {
      for (const key of Object.keys(obj)) {
        if (!headerSet.has(key)) {
          headerSet.add(key);
          header.push(key);
        }
      }
    }
    const firstRowKeys = new Set(Object.keys(objects[0]));
    const lines: string[] = [];
    if (includeHeader) {
      lines.push(stringifyCsvRow(header));
    }
    for (let r = 0; r < objects.length; r++) {
      const obj = objects[r];
      const rowNumber = r + 1;
      const rowKeys = new Set(Object.keys(obj));
      const missing = header.filter((key) => !rowKeys.has(key));
      if (missing.length > 0) {
        warnings.push(
          `Row ${rowNumber}: missing key(s) ${missing.map((k) => JSON.stringify(k)).join(", ")}; filled with empty values.`
        );
      }
      const extra = Object.keys(obj).filter((key) => !firstRowKeys.has(key));
      if (extra.length > 0) {
        warnings.push(
          `Row ${rowNumber}: extra key(s) ${extra.map((k) => JSON.stringify(k)).join(", ")} not present in the first row; added as column(s).`
        );
      }
      const cells = header.map((key) =>
        jsonValueToCsvCell(
          obj[key],
          `Row ${rowNumber}`,
          `column ${JSON.stringify(key)}`,
          warnings
        )
      );
      lines.push(stringifyCsvRow(cells));
    }
    return lines.join("\n");
  }

  if (allArrays) {
    const arrays = value as unknown[][];
    const width = arrays[0].length;
    const lines: string[] = [];
    for (let r = 0; r < arrays.length; r++) {
      const row = arrays[r];
      const rowNumber = r + 1;
      if (row.length !== width) {
        warnings.push(
          `Row ${rowNumber}: expected ${width} column(s), found ${row.length}.`
        );
      }
      const cells = row.map((cell, c) =>
        jsonValueToCsvCell(
          cell,
          `Row ${rowNumber}`,
          `column ${c + 1}`,
          warnings
        )
      );
      lines.push(stringifyCsvRow(cells));
    }
    return lines.join("\n");
  }

  const badIndex = value.findIndex(
    (item) => !isPlainObject(item) && !Array.isArray(item)
  );
  throw new Error(
    `JSON to CSV requires all root array elements to be objects or all to be arrays; element at index ${badIndex} is ${describeType(value[badIndex])}.`
  );
}

// ---------------------------------------------------------------------------
// YAML serialization
// ---------------------------------------------------------------------------

const YAML_RESERVED_PLAIN = /^(?:null|Null|NULL|~|true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|y|Y|n|N)$/;
const YAML_NUMBER_LIKE = /^(?:[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?|0x[0-9A-Fa-f]+|0o[0-7]+)$/;

function canUseYamlPlainString(s: string): boolean {
  if (s === "") return false;
  if (/^\s|\s$/.test(s)) return false;
  if (/[\n\r\t"\\#]/.test(s)) return false;
  if (s.includes(":")) return false;
  if (/^[-?:,[\]{}&*!|>'"%@`]/.test(s)) return false;
  if (YAML_RESERVED_PLAIN.test(s)) return false;
  if (YAML_NUMBER_LIKE.test(s)) return false;
  if (/[,[\]{}]/.test(s)) return false;
  return true;
}

function formatYamlString(s: string): string {
  return canUseYamlPlainString(s) ? s : JSON.stringify(s);
}

function formatYamlKey(key: string): string {
  if (
    key !== "" &&
    !key.includes(" ") &&
    !key.includes("\t") &&
    canUseYamlPlainString(key)
  ) {
    return key;
  }
  return JSON.stringify(key);
}

function formatYamlInlineValue(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  if (typeof value === "string") return formatYamlString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.map(formatYamlInlineValue).join(", ")}]`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return `{ ${entries
      .map(([k, v]) => `${formatYamlKey(k)}: ${formatYamlInlineValue(v)}`)
      .join(", ")} }`;
  }
  return JSON.stringify(value) ?? "null";
}

function isYamlInlineable(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== "object") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return true;
}

function serializeYamlBlockLines(value: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);

  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}[]`];
    const lines: string[] = [];
    for (const item of value) {
      if (isYamlInlineable(item)) {
        lines.push(`${pad}- ${formatYamlInlineValue(item)}`);
      } else if (isPlainObject(item)) {
        const child = serializeYamlBlockLines(item, indent + 2);
        child[0] = `${pad}- ${child[0].slice(indent + 2)}`;
        lines.push(...child);
      } else if (Array.isArray(item)) {
        lines.push(`${pad}-`);
        lines.push(...serializeYamlBlockLines(item, indent + 2));
      } else {
        lines.push(`${pad}- ${formatYamlInlineValue(item)}`);
      }
    }
    return lines;
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${pad}{}`];
    const lines: string[] = [];
    for (const [key, val] of entries) {
      const k = formatYamlKey(key);
      if (isYamlInlineable(val)) {
        lines.push(`${pad}${k}: ${formatYamlInlineValue(val)}`);
      } else {
        lines.push(`${pad}${k}:`);
        lines.push(...serializeYamlBlockLines(val, indent + 2));
      }
    }
    return lines;
  }

  return [`${pad}${formatYamlInlineValue(value)}`];
}

function jsonToYamlText(value: unknown): string {
  return serializeYamlBlockLines(value, 0).join("\n");
}

// ---------------------------------------------------------------------------
// YAML parsing
// ---------------------------------------------------------------------------

interface YamlLine {
  indent: number;
  content: string;
  line: number;
}

interface YamlParseContext {
  addWarning: (message: string) => void;
  anchors: Map<string, unknown>;
}

function stripYamlComment(line: string): { content: string; hasComment: boolean } {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i++;
          continue;
        }
        inSingle = false;
      }
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        return {
          content: line.slice(0, i).replace(/[ \t]+$/, ""),
          hasComment: true,
        };
      }
    }
  }
  return { content: line.replace(/[ \t]+$/, ""), hasComment: false };
}

function isYamlSequenceLine(content: string): boolean {
  return content === "-" || content.startsWith("- ") || content.startsWith("-\t");
}

function findYamlMappingColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth++;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && ch === ":") {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) return i;
    }
  }
  return -1;
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = cloneJsonValue(val);
    }
    return out;
  }
  return value;
}

function extractYamlDecorators(
  raw: string,
  line: number,
  ctx: YamlParseContext
): { rest: string; anchor?: string } {
  let rest = raw.trim();
  let anchor: string | undefined;
  while (rest.startsWith("&") || rest.startsWith("!")) {
    if (rest.startsWith("&")) {
      const m = rest.match(/^&([A-Za-z0-9_-]+)(?:\s+|$)/);
      if (!m) throw new Error(`Line ${line}: invalid YAML anchor syntax`);
      anchor = m[1];
      ctx.addWarning(
        `YAML anchor "&${anchor}" was detected; anchors/aliases have limited support.`
      );
      rest = rest.slice(m[0].length).trimStart();
    } else {
      const m = rest.match(/^(!<[^>]*>|!+[^\s]*)(?:\s+|$)/);
      if (!m) throw new Error(`Line ${line}: invalid YAML tag syntax`);
      const tag = m[1];
      ctx.addWarning(`YAML tag "${tag}" is not supported and was ignored.`);
      rest = rest.slice(m[0].length).trimStart();
    }
  }
  return { rest, anchor };
}

function parseYamlDoubleQuoted(
  raw: string,
  line: number
): { value: string; rest: string } {
  let out = "";
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"') {
      return { value: out, rest: raw.slice(i + 1) };
    }
    if (ch === "\\") {
      i++;
      if (i >= raw.length) {
        throw new Error(
          `Line ${line}: unterminated escape sequence in double-quoted string`
        );
      }
      const esc = raw[i];
      switch (esc) {
        case '"':
          out += '"';
          i++;
          break;
        case "\\":
          out += "\\";
          i++;
          break;
        case "/":
          out += "/";
          i++;
          break;
        case "b":
          out += "\b";
          i++;
          break;
        case "f":
          out += "\f";
          i++;
          break;
        case "n":
          out += "\n";
          i++;
          break;
        case "r":
          out += "\r";
          i++;
          break;
        case "t":
          out += "\t";
          i++;
          break;
        case "0":
          out += "\0";
          i++;
          break;
        case "a":
          out += "\x07";
          i++;
          break;
        case "v":
          out += "\v";
          i++;
          break;
        case "e":
          out += "\x1b";
          i++;
          break;
        case " ":
          out += " ";
          i++;
          break;
        case "x": {
          const hex = raw.slice(i + 1, i + 3);
          if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
            throw new Error(`Line ${line}: invalid \\x escape in double-quoted string`);
          }
          out += String.fromCharCode(parseInt(hex, 16));
          i += 3;
          break;
        }
        case "u": {
          const hex = raw.slice(i + 1, i + 5);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
            throw new Error(`Line ${line}: invalid \\u escape in double-quoted string`);
          }
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
          break;
        }
        case "U": {
          const hex = raw.slice(i + 1, i + 9);
          if (!/^[0-9A-Fa-f]{8}$/.test(hex)) {
            throw new Error(`Line ${line}: invalid \\U escape in double-quoted string`);
          }
          const code = parseInt(hex, 16);
          if (code > 0x10ffff) {
            throw new Error(`Line ${line}: invalid unicode code point in double-quoted string`);
          }
          out += String.fromCodePoint(code);
          i += 9;
          break;
        }
        default:
          throw new Error(
            `Line ${line}: invalid escape sequence "\\${esc}" in double-quoted string`
          );
      }
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error(`Line ${line}: unterminated double-quoted string`);
}

function parseYamlSingleQuoted(
  raw: string,
  line: number
): { value: string; rest: string } {
  let out = "";
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "'") {
      if (raw[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return { value: out, rest: raw.slice(i + 1) };
    }
    out += ch;
    i++;
  }
  throw new Error(`Line ${line}: unterminated single-quoted string`);
}

function parseYamlPlainScalar(raw: string, line: number): unknown {
  const s = raw.trim();
  if (s === "") return null;
  if (s === "null" || s === "Null" || s === "NULL" || s === "~") return null;
  if (s === "true" || s === "True" || s === "TRUE") return true;
  if (s === "false" || s === "False" || s === "FALSE") return false;
  if (/^0x[0-9A-Fa-f]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) {
      throw new Error(`Line ${line}: numeric value out of range "${s}"`);
    }
    return n;
  }
  return s;
}

function findYamlFlowClosingIndex(text: string, start: number, line: number): number {
  const stack: string[] = [];
  let inSingle = false;
  let inDouble = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      stack.push(ch === "[" ? "]" : "}");
      continue;
    }
    if (ch === "]" || ch === "}") {
      const expected = stack.pop();
      if (expected !== ch) {
        throw new Error(`Line ${line}: mismatched "${ch}" in inline value`);
      }
      if (stack.length === 0) return i;
    }
  }
  throw new Error(`Line ${line}: unterminated inline collection`);
}

function splitYamlFlowItems(inner: string, line: number): string[] {
  const items: string[] = [];
  let depthBracket = 0;
  let depthBrace = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (inner[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "[") depthBracket++;
    else if (ch === "]") {
      depthBracket--;
      if (depthBracket < 0) {
        throw new Error(`Line ${line}: unexpected "]" in inline value`);
      }
    } else if (ch === "{") depthBrace++;
    else if (ch === "}") {
      depthBrace--;
      if (depthBrace < 0) {
        throw new Error(`Line ${line}: unexpected "}" in inline value`);
      }
    } else if (ch === "," && depthBracket === 0 && depthBrace === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (depthBracket !== 0 || depthBrace !== 0) {
    throw new Error(`Line ${line}: unbalanced inline collection`);
  }
  items.push(inner.slice(start));
  return items;
}

function findYamlFlowColon(text: string): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") depth--;
    else if (ch === ":" && depth === 0) return i;
  }
  return -1;
}

function parseYamlKey(raw: string, line: number): string {
  const t = raw.trim();
  if (t === "") throw new Error(`Line ${line}: empty mapping key`);
  if (t.startsWith("?")) {
    throw new Error(`Line ${line}: complex mapping keys are not supported`);
  }
  if (t.startsWith('"')) {
    const q = parseYamlDoubleQuoted(t, line);
    if (q.rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after quoted key`);
    }
    return q.value;
  }
  if (t.startsWith("'")) {
    const q = parseYamlSingleQuoted(t, line);
    if (q.rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after quoted key`);
    }
    return q.value;
  }
  if (/^[*&!]/.test(t)) {
    throw new Error(`Line ${line}: unsupported syntax in mapping key "${t}"`);
  }
  return t;
}

function parseYamlInline(raw: string, line: number, ctx: YamlParseContext): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const dec = extractYamlDecorators(trimmed, line, ctx);
  const text = dec.rest;
  let value: unknown;

  if (text === "") {
    value = null;
  } else if (text.startsWith("*")) {
    const m = text.match(/^\*([A-Za-z0-9_-]+)$/);
    if (!m) throw new Error(`Line ${line}: invalid YAML alias "${text}"`);
    const name = m[1];
    ctx.addWarning(
      `YAML alias "*${name}" was detected; anchors/aliases have limited support.`
    );
    if (!ctx.anchors.has(name)) {
      throw new Error(`Line ${line}: unknown or unsupported YAML alias "*${name}"`);
    }
    value = cloneJsonValue(ctx.anchors.get(name));
  } else if (text.startsWith('"')) {
    const q = parseYamlDoubleQuoted(text, line);
    if (q.rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after double-quoted string`);
    }
    value = q.value;
  } else if (text.startsWith("'")) {
    const q = parseYamlSingleQuoted(text, line);
    if (q.rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after single-quoted string`);
    }
    value = q.value;
  } else if (text.startsWith("[")) {
    const close = findYamlFlowClosingIndex(text, 0, line);
    const rest = text.slice(close + 1);
    if (rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after inline sequence`);
    }
    const inner = text.slice(1, close);
    if (inner.trim() === "") {
      value = [];
    } else {
      const items = splitYamlFlowItems(inner, line);
      if (items.length > 0 && items[items.length - 1].trim() === "") items.pop();
      value = items.map((item) => {
        if (item.trim() === "") {
          throw new Error(`Line ${line}: empty entry in inline sequence`);
        }
        return parseYamlInline(item, line, ctx);
      });
    }
  } else if (text.startsWith("{")) {
    const close = findYamlFlowClosingIndex(text, 0, line);
    const rest = text.slice(close + 1);
    if (rest.trim() !== "") {
      throw new Error(`Line ${line}: unexpected characters after inline mapping`);
    }
    const inner = text.slice(1, close);
    const obj: Record<string, unknown> = {};
    if (inner.trim() !== "") {
      const entries = splitYamlFlowItems(inner, line);
      if (entries.length > 0 && entries[entries.length - 1].trim() === "") entries.pop();
      for (const entry of entries) {
        const entryTrimmed = entry.trim();
        if (entryTrimmed === "") {
          throw new Error(`Line ${line}: empty entry in inline mapping`);
        }
        const colon = findYamlFlowColon(entryTrimmed);
        if (colon < 0) {
          throw new Error(`Line ${line}: expected "key: value" in inline mapping`);
        }
        const rawKey = entryTrimmed.slice(0, colon).trim();
        const rawVal = entryTrimmed.slice(colon + 1).trim();
        if (rawKey === "") {
          throw new Error(`Line ${line}: empty key in inline mapping`);
        }
        const key = parseYamlKey(rawKey, line);
        const val = rawVal === "" ? null : parseYamlInline(rawVal, line, ctx);
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          ctx.addWarning(
            `Line ${line}: duplicate mapping key ${JSON.stringify(key)} overwrote the previous value.`
          );
        }
        obj[key] = val;
      }
    }
    value = obj;
  } else if (text.startsWith("]") || text.startsWith("}")) {
    throw new Error(`Line ${line}: unexpected "${text[0]}"`);
  } else if (text.startsWith("|") || text.startsWith(">")) {
    throw new Error(`Line ${line}: block scalars are not supported`);
  } else {
    if (findYamlMappingColon(text) >= 0) {
      throw new Error(`Line ${line}: mapping values are not allowed here`);
    }
    value = parseYamlPlainScalar(text, line);
  }

  if (dec.anchor) ctx.anchors.set(dec.anchor, value);
  return value;
}

function parseYamlBlock(
  lines: YamlLine[],
  start: number,
  indent: number,
  ctx: YamlParseContext
): { value: unknown; next: number } {
  const first = lines[start];
  if (!first) throw new Error("Unexpected end of YAML input");
  if (first.indent !== indent) {
    throw new Error(`Line ${first.line}: invalid indentation`);
  }
  if (isYamlSequenceLine(first.content)) {
    return parseYamlSequence(lines, start, indent, ctx);
  }
  if (findYamlMappingColon(first.content) >= 0) {
    return parseYamlMapping(lines, start, indent, ctx);
  }
  const value = parseYamlInline(first.content, first.line, ctx);
  return { value, next: start + 1 };
}

function parseYamlSequence(
  lines: YamlLine[],
  start: number,
  indent: number,
  ctx: YamlParseContext
): { value: unknown; next: number } {
  const arr: unknown[] = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;
    if (line.indent > indent) {
      throw new Error(`Line ${line.line}: unexpected indentation`);
    }
    if (!isYamlSequenceLine(line.content)) break;

    let rest = line.content.slice(1).trimStart();
    const dec = extractYamlDecorators(rest, line.line, ctx);
    rest = dec.rest;

    if (rest === "") {
      i++;
      let value: unknown = null;
      if (i < lines.length && lines[i].indent > indent) {
        const child = parseYamlBlock(lines, i, lines[i].indent, ctx);
        value = child.value;
        i = child.next;
      }
      if (dec.anchor) ctx.anchors.set(dec.anchor, value);
      arr.push(value);
      continue;
    }

    const colon = findYamlMappingColon(rest);
    const nestedSeq = isYamlSequenceLine(rest);
    if (colon >= 0 || nestedSeq) {
      const itemIndent = indent + 2;
      const subLines: YamlLine[] = [
        { indent: itemIndent, content: rest, line: line.line },
      ];
      let j = i + 1;
      while (j < lines.length && lines[j].indent > indent) {
        if (lines[j].indent < itemIndent) {
          throw new Error(`Line ${lines[j].line}: invalid indentation`);
        }
        subLines.push(lines[j]);
        j++;
      }
      const parsed = parseYamlBlock(subLines, 0, itemIndent, ctx);
      if (parsed.next < subLines.length) {
        throw new Error(
          `Line ${subLines[parsed.next].line}: unexpected indentation`
        );
      }
      if (dec.anchor) ctx.anchors.set(dec.anchor, parsed.value);
      arr.push(parsed.value);
      i = j;
      continue;
    }

    const value = parseYamlInline(rest, line.line, ctx);
    i++;
    if (i < lines.length && lines[i].indent > indent) {
      throw new Error(`Line ${lines[i].line}: unexpected indentation`);
    }
    if (dec.anchor) ctx.anchors.set(dec.anchor, value);
    arr.push(value);
  }

  return { value: arr, next: i };
}

function parseYamlMapping(
  lines: YamlLine[],
  start: number,
  indent: number,
  ctx: YamlParseContext
): { value: unknown; next: number } {
  const obj: Record<string, unknown> = {};
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;
    if (line.indent > indent) {
      throw new Error(`Line ${line.line}: unexpected indentation`);
    }
    if (isYamlSequenceLine(line.content)) {
      throw new Error(`Line ${line.line}: unexpected sequence item in mapping`);
    }
    const colon = findYamlMappingColon(line.content);
    if (colon < 0) {
      throw new Error(`Line ${line.line}: expected "key: value" mapping entry`);
    }
    const rawKey = line.content.slice(0, colon).trim();
    const key = parseYamlKey(rawKey, line.line);
    const rawValRaw = line.content.slice(colon + 1).trim();
    i++;

    let value: unknown;
    let anchor: string | undefined;

    if (rawValRaw === "") {
      if (i < lines.length && lines[i].indent > indent) {
        const child = parseYamlBlock(lines, i, lines[i].indent, ctx);
        value = child.value;
        i = child.next;
      } else {
        value = null;
      }
    } else {
      const dec = extractYamlDecorators(rawValRaw, line.line, ctx);
      anchor = dec.anchor;
      if (dec.rest === "") {
        if (i < lines.length && lines[i].indent > indent) {
          const child = parseYamlBlock(lines, i, lines[i].indent, ctx);
          value = child.value;
          i = child.next;
        } else {
          value = null;
        }
      } else {
        if (findYamlMappingColon(dec.rest) >= 0) {
          throw new Error(`Line ${line.line}: mapping values are not allowed here`);
        }
        if (isYamlSequenceLine(dec.rest)) {
          throw new Error(
            `Line ${line.line}: block sequence entries are not allowed on the same line as a mapping key`
          );
        }
        value = parseYamlInline(dec.rest, line.line, ctx);
        if (i < lines.length && lines[i].indent > indent) {
          throw new Error(`Line ${lines[i].line}: unexpected indentation`);
        }
      }
    }

    if (anchor) ctx.anchors.set(anchor, value);
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      ctx.addWarning(
        `Line ${line.line}: duplicate mapping key ${JSON.stringify(key)} overwrote the previous value.`
      );
    }
    obj[key] = value;
  }

  return { value: obj, next: i };
}

function parseYaml(input: string): { value: unknown; warnings: string[] } {
  const warnings: string[] = [];
  const addWarning = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  const lines: YamlLine[] = [];
  let commentCount = 0;
  let seenContent = false;

  for (let idx = 0; idx < rawLines.length; idx++) {
    const lineNo = idx + 1;
    const raw = rawLines[idx];
    const { content: withoutComment, hasComment } = stripYamlComment(raw);
    if (hasComment) commentCount++;
    if (withoutComment.trim() === "") continue;
    const leading = withoutComment.match(/^[ \t]*/)?.[0] ?? "";
    if (leading.includes("\t")) {
      throw new Error(
        `Line ${lineNo}: tab characters are not allowed for YAML indentation`
      );
    }
    const content = withoutComment.slice(leading.length);
    const indent = leading.length;
    if (indent === 0 && content === "---") {
      if (seenContent) {
        throw new Error(`Line ${lineNo}: multiple YAML documents are not supported`);
      }
      continue;
    }
    if (indent === 0 && content === "...") {
      continue;
    }
    seenContent = true;
    lines.push({ indent, content, line: lineNo });
  }

  if (commentCount > 0) {
    addWarning(
      `YAML comments were dropped during parsing (${commentCount} line(s) with comments).`
    );
  }

  if (lines.length === 0) {
    return { value: null, warnings };
  }

  const ctx: YamlParseContext = { addWarning, anchors: new Map() };
  const parsed = parseYamlBlock(lines, 0, lines[0].indent, ctx);
  if (parsed.next < lines.length) {
    const leftover = lines[parsed.next];
    throw new Error(
      `Line ${leftover.line}: unexpected content or invalid indentation`
    );
  }
  return { value: parsed.value, warnings };
}

// ---------------------------------------------------------------------------
// TOML serialization
// ---------------------------------------------------------------------------

const TOML_BARE_KEY = /^[A-Za-z0-9_-]+$/;

function formatTomlKey(key: string): string {
  return TOML_BARE_KEY.test(key) ? key : JSON.stringify(key);
}

function formatTomlPath(path: (string | number)[]): string {
  const parts: string[] = [];
  for (const seg of path) {
    if (typeof seg === "number") {
      const last = parts.length - 1;
      if (last >= 0) parts[last] = `${parts[last]}[${seg}]`;
      else parts.push(`[${seg}]`);
    } else {
      parts.push(formatTomlKey(seg));
    }
  }
  return parts.join(".");
}

function tomlValueKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (isPlainObject(value)) return "object";
  return typeof value;
}

function serializeTomlInlineValue(
  value: unknown,
  path: (string | number)[],
  warnings: string[]
): string {
  void warnings;
  const location = path.length > 0 ? ` at "${formatTomlPath(path)}"` : "";
  if (value === null) {
    throw new Error(`TOML does not support null values${location}.`);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`TOML does not support non-finite numbers${location}.`);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const kinds = value.map(tomlValueKind);
    if (kinds.includes("null")) {
      throw new Error(`TOML does not support null values in arrays${location}.`);
    }
    if (kinds.includes("object")) {
      if (kinds.every((k) => k === "object")) {
        throw new Error(
          `Arrays of objects must be emitted as array-of-tables${location}; nested arrays of objects are not supported.`
        );
      }
      throw new Error(
        `Mixed arrays are not supported in TOML${location}: array mixes ${Array.from(
          new Set(kinds)
        ).join(", ")}.`
      );
    }
    const firstKind = kinds[0];
    if (!kinds.every((k) => k === firstKind)) {
      throw new Error(
        `Mixed arrays are not supported in TOML${location}: array mixes ${Array.from(
          new Set(kinds)
        ).join(", ")}.`
      );
    }
    const items = value.map((item, index) =>
      serializeTomlInlineValue(item, [...path, index], warnings)
    );
    return `[${items.join(", ")}]`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    const inner = entries
      .map(
        ([key, val]) =>
          `${formatTomlKey(key)} = ${serializeTomlInlineValue(val, [...path, key], warnings)}`
      )
      .join(", ");
    return `{ ${inner} }`;
  }
  throw new Error(
    `TOML does not support values of type ${typeof value}${location}.`
  );
}

function emitTomlTable(
  obj: Record<string, unknown>,
  path: string[],
  out: string[],
  warnings: string[]
): void {
  for (const [key, val] of Object.entries(obj)) {
    if (isPlainObject(val)) continue;
    if (Array.isArray(val) && val.length > 0 && val.every((item) => isPlainObject(item))) {
      continue;
    }
    const serialized = serializeTomlInlineValue(val, [...path, key], warnings);
    out.push(`${formatTomlKey(key)} = ${serialized}`);
  }

  for (const [key, val] of Object.entries(obj)) {
    const childPath = [...path, key];
    if (isPlainObject(val)) {
      if (out.length > 0) out.push("");
      out.push(`[${childPath.map(formatTomlKey).join(".")}]`);
      emitTomlTable(val, childPath, out, warnings);
    } else if (
      Array.isArray(val) &&
      val.length > 0 &&
      val.every((item) => isPlainObject(item))
    ) {
      for (const item of val as Record<string, unknown>[]) {
        if (out.length > 0) out.push("");
        out.push(`[[${childPath.map(formatTomlKey).join(".")}]]`);
        emitTomlTable(item, childPath, out, warnings);
      }
    }
  }
}

function jsonToTomlText(value: unknown, warnings: string[]): string {
  if (!isPlainObject(value)) {
    throw new Error(
      `TOML output requires the root JSON value to be an object, received ${describeType(value)}.`
    );
  }
  const out: string[] = [];
  emitTomlTable(value, [], out, warnings);
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// TOML parsing
// ---------------------------------------------------------------------------

const TOML_DATETIME_RE =
  /^(?:\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/;

function stripTomlComment(line: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inBasic) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inBasic = false;
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else {
      if (ch === '"') inBasic = true;
      else if (ch === "'") inLiteral = true;
      else if (ch === "#") return line.slice(0, i);
    }
  }
  return line;
}

function findTomlTopLevelEquals(line: string): number {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inBasic) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inBasic = false;
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else {
      if (ch === '"') inBasic = true;
      else if (ch === "'") inLiteral = true;
      else if (ch === "=") return i;
    }
  }
  return -1;
}

function decodeTomlBasicStringAt(
  text: string,
  start: number,
  line: number
): { value: string; next: number } {
  let i = start + 1;
  let out = "";
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') return { value: out, next: i + 1 };
    if (ch === "\n" || ch === "\r") {
      throw new Error(`Line ${line}: unterminated string`);
    }
    if (ch === "\\") {
      if (i + 1 >= text.length) {
        throw new Error(`Line ${line}: unterminated escape sequence in string`);
      }
      const esc = text[i + 1];
      switch (esc) {
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "b":
          out += "\b";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case "u":
        case "U": {
          const len = esc === "u" ? 4 : 8;
          const hex = text.slice(i + 2, i + 2 + len);
          if (hex.length !== len || !/^[0-9A-Fa-f]+$/.test(hex)) {
            throw new Error(
              `Line ${line}: invalid unicode escape "\\${esc}${hex}" in string`
            );
          }
          const code = parseInt(hex, 16);
          if (code > 0x10ffff) {
            throw new Error(`Line ${line}: invalid unicode code point in string`);
          }
          out += String.fromCodePoint(code);
          i += 2 + len;
          break;
        }
        default:
          throw new Error(
            `Line ${line}: invalid escape sequence "\\${esc}" in string`
          );
      }
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error(`Line ${line}: unterminated string`);
}

function parseTomlKeyPath(text: string, line: number): string[] {
  const path: string[] = [];
  let i = 0;
  const n = text.length;
  const skipWs = () => {
    while (i < n && /[ \t]/.test(text[i])) i++;
  };
  skipWs();
  if (i >= n) throw new Error(`Line ${line}: empty key`);

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = text[i];
    let seg: string;
    if (ch === '"') {
      const decoded = decodeTomlBasicStringAt(text, i, line);
      seg = decoded.value;
      i = decoded.next;
    } else if (ch === "'") {
      let j = i + 1;
      let closed = false;
      let value = "";
      while (j < n) {
        if (text[j] === "'") {
          closed = true;
          j++;
          break;
        }
        if (text[j] === "\n" || text[j] === "\r") {
          throw new Error(`Line ${line}: unterminated quoted key`);
        }
        value += text[j];
        j++;
      }
      if (!closed) throw new Error(`Line ${line}: unterminated quoted key`);
      seg = value;
      i = j;
    } else {
      let j = i;
      while (j < n && !/[.\s]/.test(text[j])) j++;
      const bare = text.slice(i, j);
      if (bare === "" || !TOML_BARE_KEY.test(bare)) {
        throw new Error(`Line ${line}: invalid bare key "${bare}"`);
      }
      seg = bare;
      i = j;
    }
    path.push(seg);
    skipWs();
    if (i < n) {
      if (text[i] === ".") {
        i++;
        skipWs();
        if (i >= n) {
          throw new Error(`Line ${line}: trailing dot in key "${text.trim()}"`);
        }
        continue;
      }
      throw new Error(
        `Line ${line}: invalid key syntax near "${text.slice(i).trim()}"`
      );
    }
  }
  return path;
}

function lineNumberAtOffset(src: string, startLine: number, pos: number): number {
  let line = startLine;
  const end = Math.min(pos, src.length);
  for (let i = 0; i < end; i++) {
    if (src[i] === "\n") line++;
  }
  return line;
}

function parseTomlNumber(raw: string): number | undefined {
  let value: number;
  if (/^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/.test(raw)) {
    value = parseInt(raw.slice(2).replace(/_/g, ""), 16);
  } else if (/^0o[0-7](?:_?[0-7])*$/.test(raw)) {
    value = parseInt(raw.slice(2).replace(/_/g, ""), 8);
  } else if (/^0b[01](?:_?[01])*$/.test(raw)) {
    value = parseInt(raw.slice(2).replace(/_/g, ""), 2);
  } else if (/^[+-]?(?:0|[1-9](?:_?[0-9])*)$/.test(raw)) {
    value = Number(raw.replace(/_/g, ""));
  } else if (
    /^[+-]?(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][+-]?[0-9](?:_?[0-9])*)?$/.test(
      raw
    ) &&
    /[.eE]/.test(raw)
  ) {
    value = Number(raw.replace(/_/g, ""));
  } else {
    return undefined;
  }
  return Number.isFinite(value) ? value : undefined;
}

class TomlValueParser {
  private pos = 0;

  constructor(
    private readonly src: string,
    private readonly startLine: number,
    private readonly warnings: string[]
  ) {}

  private lineAt(pos: number): number {
    return lineNumberAtOffset(this.src, this.startLine, pos);
  }

  private currentLine(): number {
    return this.lineAt(this.pos);
  }

  private fail(message: string): never {
    throw new Error(`Line ${this.currentLine()}: ${message}`);
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  parseDocumentValue(): unknown {
    this.skipWs();
    if (this.pos >= this.src.length) this.fail("missing value");
    const value = this.parseValue();
    this.skipWs();
    if (this.pos < this.src.length) {
      const rest = this.src.slice(this.pos).trim();
      this.fail(`unexpected content ${JSON.stringify(rest.slice(0, 24))} after value`);
    }
    return value;
  }

  private parseValue(): unknown {
    this.skipWs();
    if (this.pos >= this.src.length) this.fail("expected value");
    const ch = this.src[this.pos];
    if (ch === '"') {
      if (this.src.startsWith('"""', this.pos)) {
        this.fail("multi-line strings are not supported");
      }
      return this.parseBasicString();
    }
    if (ch === "'") {
      if (this.src.startsWith("'''", this.pos)) {
        this.fail("multi-line strings are not supported");
      }
      return this.parseLiteralString();
    }
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();
    return this.parseBareValue();
  }

  private parseBasicString(): string {
    const startLine = this.currentLine();
    const decoded = decodeTomlBasicStringAt(this.src, this.pos, startLine);
    this.pos = decoded.next;
    return decoded.value;
  }

  private parseLiteralString(): string {
    const startLine = this.currentLine();
    let i = this.pos + 1;
    let out = "";
    while (i < this.src.length) {
      const ch = this.src[i];
      if (ch === "'") {
        this.pos = i + 1;
        return out;
      }
      if (ch === "\n" || ch === "\r") {
        throw new Error(`Line ${startLine}: unterminated string`);
      }
      out += ch;
      i++;
    }
    throw new Error(`Line ${startLine}: unterminated string`);
  }

  private parseArray(): unknown[] {
    const openLine = this.currentLine();
    this.pos++;
    const arr: unknown[] = [];
    this.skipWs();
    if (this.src[this.pos] === "]") {
      this.pos++;
      return arr;
    }
    while (true) {
      this.skipWs();
      if (this.pos >= this.src.length) {
        throw new Error(`Line ${openLine}: unterminated array`);
      }
      arr.push(this.parseValue());
      this.skipWs();
      const ch = this.src[this.pos];
      if (ch === ",") {
        this.pos++;
        this.skipWs();
        if (this.src[this.pos] === "]") {
          this.pos++;
          return arr;
        }
        continue;
      }
      if (ch === "]") {
        this.pos++;
        return arr;
      }
      if (ch === undefined) {
        throw new Error(`Line ${openLine}: unterminated array`);
      }
      this.fail('expected "," or "]" in array');
    }
  }

  private findInlineEquals(): number {
    let i = this.pos;
    let quote: '"' | "'" | null = null;
    while (i < this.src.length) {
      const ch = this.src[i];
      if (quote === '"') {
        if (ch === "\\") i++;
        else if (ch === '"') quote = null;
      } else if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "=") {
        return i;
      } else if (ch === "}") {
        return -1;
      }
      i++;
    }
    return -1;
  }

  private parseInlineTable(): Record<string, unknown> {
    const openLine = this.currentLine();
    this.pos++;
    const obj: Record<string, unknown> = {};
    this.skipWs();
    if (this.src[this.pos] === "}") {
      this.pos++;
      return obj;
    }
    while (true) {
      this.skipWs();
      if (this.pos >= this.src.length) {
        throw new Error(`Line ${openLine}: unterminated inline table`);
      }
      const keyStart = this.pos;
      const keyLine = this.currentLine();
      const eq = this.findInlineEquals();
      if (eq < 0) this.fail('expected "=" in inline table');
      const keyText = this.src.slice(keyStart, eq);
      const keyPath = parseTomlKeyPath(keyText, keyLine);
      this.pos = eq + 1;
      this.skipWs();
      if (this.pos >= this.src.length) {
        throw new Error(`Line ${openLine}: unterminated inline table`);
      }
      const value = this.parseValue();
      assignTomlValue(obj, keyPath, value, keyLine);
      this.skipWs();
      const ch = this.src[this.pos];
      if (ch === ",") {
        this.pos++;
        this.skipWs();
        if (this.src[this.pos] === "}") {
          this.fail("trailing comma is not allowed in inline tables");
        }
        continue;
      }
      if (ch === "}") {
        this.pos++;
        return obj;
      }
      if (ch === undefined) {
        throw new Error(`Line ${openLine}: unterminated inline table`);
      }
      this.fail('expected "," or "}" in inline table');
    }
  }

  private parseBareValue(): unknown {
    const start = this.pos;
    const line = this.currentLine();
    let j = start;
    while (
      j < this.src.length &&
      this.src[j] !== "," &&
      this.src[j] !== "]" &&
      this.src[j] !== "}" &&
      this.src[j] !== "\n" &&
      this.src[j] !== "\r"
    ) {
      j++;
    }
    const raw = this.src.slice(start, j).trim();
    if (raw === "") this.fail("expected value");
    this.pos = j;
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (TOML_DATETIME_RE.test(raw)) {
      this.warnings.push(
        `Line ${line}: TOML date/time literal "${raw}" was kept as a string.`
      );
      return raw;
    }
    const num = parseTomlNumber(raw);
    if (num !== undefined) return num;
    throw new Error(`Line ${line}: invalid TOML value "${raw}"`);
  }
}

function tomlValueBalance(text: string): number {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return 0;
  let balance = 0;
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inBasic) {
      if (ch === "\\") i++;
      else if (ch === '"') inBasic = false;
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else if (ch === '"') {
      inBasic = true;
    } else if (ch === "'") {
      inLiteral = true;
    } else if (ch === "[" || ch === "{") {
      balance++;
    } else if (ch === "]" || ch === "}") {
      balance--;
    }
  }
  return balance;
}

function resolveTomlTable(
  root: Record<string, unknown>,
  path: string[],
  line: number
): Record<string, unknown> {
  let current: unknown = root;
  for (let idx = 0; idx < path.length; idx++) {
    if (Array.isArray(current)) {
      const last = current[current.length - 1];
      if (!isPlainObject(last)) {
        throw new Error(
          `Line ${line}: cannot resolve table "${path.slice(0, idx + 1).join(".")}": parent is not a table`
        );
      }
      current = last;
    }
    if (!isPlainObject(current)) {
      throw new Error(
        `Line ${line}: cannot resolve table "${path.slice(0, idx + 1).join(".")}": parent is not a table`
      );
    }
    const seg = path[idx];
    let next = current[seg];
    if (next === undefined) {
      const created: Record<string, unknown> = {};
      current[seg] = created;
      next = created;
    }
    current = next;
  }
  if (Array.isArray(current)) {
    const last = current[current.length - 1];
    if (!isPlainObject(last)) {
      throw new Error(
        `Line ${line}: cannot resolve table "${path.join(".")}": last array element is not a table`
      );
    }
    current = last;
  }
  if (!isPlainObject(current)) {
    throw new Error(
      `Line ${line}: cannot define table "${path.join(".")}": key already has a non-table value`
    );
  }
  return current;
}

function assignTomlValue(
  target: Record<string, unknown>,
  keyPath: string[],
  value: unknown,
  line: number
): void {
  let current = target;
  for (let i = 0; i < keyPath.length - 1; i++) {
    const seg = keyPath[i];
    const existing = current[seg];
    if (existing === undefined) {
      const created: Record<string, unknown> = {};
      current[seg] = created;
      current = created;
    } else if (isPlainObject(existing)) {
      current = existing;
    } else {
      throw new Error(
        `Line ${line}: cannot define dotted key "${keyPath.join(".")}": "${keyPath
          .slice(0, i + 1)
          .join(".")}" is not a table`
      );
    }
  }
  const last = keyPath[keyPath.length - 1];
  if (Object.prototype.hasOwnProperty.call(current, last)) {
    throw new Error(`Line ${line}: duplicate key "${keyPath.join(".")}"`);
  }
  current[last] = value;
}

function parseToml(input: string): { value: Record<string, unknown>; warnings: string[] } {
  const warnings: string[] = [];
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  const lines: { line: number; content: string }[] = rawLines.map((raw, idx) => ({
    line: idx + 1,
    content: stripTomlComment(raw).replace(/[ \t]+$/, ""),
  }));

  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  const explicitTables = new Set<Record<string, unknown>>();
  let i = 0;

  while (i < lines.length) {
    const { line, content } = lines[i];
    const trimmed = content.trim();
    if (trimmed === "") {
      i++;
      continue;
    }

    if (trimmed.startsWith("[")) {
      const isArrayTable = trimmed.startsWith("[[");
      const closing = isArrayTable ? "]]" : "]";
      if (!trimmed.endsWith(closing)) {
        throw new Error(
          `Line ${line}: invalid ${isArrayTable ? "array-of-tables" : "table"} header "${trimmed}"`
        );
      }
      const inner = isArrayTable
        ? trimmed.slice(2, -2).trim()
        : trimmed.slice(1, -1).trim();
      if (inner === "") throw new Error(`Line ${line}: empty table name`);
      const path = parseTomlKeyPath(inner, line);
      if (isArrayTable) {
        const parent = resolveTomlTable(root, path.slice(0, -1), line);
        const key = path[path.length - 1];
        let arr = parent[key];
        if (arr === undefined) {
          arr = [];
          parent[key] = arr;
        }
        if (!Array.isArray(arr)) {
          throw new Error(
            `Line ${line}: cannot define array of tables "${path.join(".")}": key already exists and is not an array of tables`
          );
        }
        const entry: Record<string, unknown> = {};
        arr.push(entry);
        current = entry;
      } else {
        const table = resolveTomlTable(root, path, line);
        if (explicitTables.has(table)) {
          throw new Error(`Line ${line}: table "${inner}" is already defined`);
        }
        explicitTables.add(table);
        current = table;
      }
      i++;
      continue;
    }

    const eq = findTomlTopLevelEquals(content);
    if (eq < 0) {
      throw new Error(`Line ${line}: expected "key = value" assignment`);
    }
    const keyPart = content.slice(0, eq);
    let valueText = content.slice(eq + 1).trim();
    if (valueText === "") {
      throw new Error(`Line ${line}: missing value for key "${keyPart.trim()}"`);
    }
    const keyPath = parseTomlKeyPath(keyPart, line);

    const startLine = line;
    let balance = tomlValueBalance(valueText);
    let consumed = i;
    while (balance > 0) {
      consumed++;
      if (consumed >= lines.length) {
        throw new Error(`Line ${startLine}: unterminated array or inline table`);
      }
      valueText += `\n${lines[consumed].content}`;
      balance = tomlValueBalance(valueText);
    }

    const parser = new TomlValueParser(valueText, startLine, warnings);
    const value = parser.parseDocumentValue();
    assignTomlValue(current, keyPath, value, line);
    i = consumed + 1;
  }

  return { value: root, warnings };
}

// ---------------------------------------------------------------------------
// Public conversion entry point
// ---------------------------------------------------------------------------

export function convertText(
  input: string,
  from: ConvertFormat,
  to: ConvertFormat,
  options: { withHeader?: boolean; csvHeader?: boolean } = {}
): ConvertResult {
  const warnings: string[] = [];

  try {
    if (typeof input !== "string" || input.trim() === "") {
      return { text: "", error: "Input is empty.", warnings };
    }

    const withHeader = options.withHeader ?? true;
    const csvHeader = options.csvHeader ?? true;

    if (from === to) {
      if (from === "json") {
        const value = parseJsonValue(input);
        return { text: JSON.stringify(value, null, 2), warnings };
      }
      if (from === "csv") {
        const rows = parseCsvRows(input);
        return {
          text: rows.map((row) => stringifyCsvRow(row.fields)).join("\n"),
          warnings,
        };
      }
      if (from === "yaml") {
        const parsed = parseYaml(input);
        return {
          text: jsonToYamlText(parsed.value),
          warnings: [...warnings, ...parsed.warnings],
        };
      }
      if (from === "toml") {
        const parsed = parseToml(input);
        const mergedWarnings = [...warnings, ...parsed.warnings];
        return {
          text: jsonToTomlText(parsed.value, mergedWarnings),
          warnings: mergedWarnings,
        };
      }
      return {
        text: "",
        error: `Unsupported format: ${String(from)}`,
        warnings,
      };
    }

    let value: unknown;
    if (from === "csv") {
      value = csvToJsonValue(input, withHeader, warnings);
    } else if (from === "yaml") {
      const parsed = parseYaml(input);
      value = parsed.value;
      warnings.push(...parsed.warnings);
    } else if (from === "toml") {
      const parsed = parseToml(input);
      value = parsed.value;
      warnings.push(...parsed.warnings);
    } else {
      // JSON input (and plain text input treated as JSON first) when not CSV.
      value = parseJsonValue(input);
    }

    if (to === "json") {
      return { text: JSON.stringify(value, null, 2), warnings };
    }
    if (to === "csv") {
      return {
        text: jsonToCsvText(value, csvHeader, warnings),
        warnings,
      };
    }
    if (to === "yaml") {
      return { text: jsonToYamlText(value), warnings };
    }
    if (to === "toml") {
      return { text: jsonToTomlText(value, warnings), warnings };
    }
    return {
      text: "",
      error: `Unsupported target format: ${String(to)}`,
      warnings,
    };
  } catch (err) {
    return { text: "", error: errorMessage(err), warnings };
  }
}
