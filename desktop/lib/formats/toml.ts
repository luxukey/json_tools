import {
  createPositionResolver,
  diagnostic,
  hasOwn,
  isPlainObject,
  normalizeIndent,
  setOwnProperty,
  stripBom,
  type StructuredDiagnostic,
} from "./util";

class TomlSyntaxError extends Error {
  line: number;
  column: number;
  constructor(message: string, line: number, column: number) {
    super(message);
    this.name = "TomlSyntaxError";
    this.line = line;
    this.column = column;
  }
}

export interface TomlParseOutcome {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

interface StringResult {
  value: string;
  next: number;
}

const BARE_KEY_CHAR = /[A-Za-z0-9_-]/;

function isDateOnly(token: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(token);
}

function isTimeToken(token: string): boolean {
  return /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?$/.test(token);
}

function isDateTimeToken(token: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?$/.test(token) ||
    isTimeToken(token)
  );
}

function convertBareToken(token: string): { ok: true; value: unknown } | { ok: false } {
  if (token === "true") return { ok: true, value: true };
  if (token === "false") return { ok: true, value: false };
  if (/(?:^|[Tt ])\d{2}:\d{2}/.test(token) || isDateTimeToken(token) || isDateOnly(token)) {
    if (isDateTimeToken(token) || isDateOnly(token)) return { ok: true, value: token };
  }

  const cleaned = token.replace(/_/g, "");
  const invalidUnderscore = /__|^_|_$|_\.|\._|_e|_E|e_|E_/.test(token);

  // Special floats.
  if (/^[+-]?(?:inf|nan)$/.test(token)) {
    if (token.endsWith("nan")) return { ok: true, value: Number.NaN };
    return { ok: true, value: token.startsWith("-") ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY };
  }

  // Radix integers.
  const radixMatch = /^0([xob])([0-9a-fA-F_]+)$/.exec(token);
  if (radixMatch) {
    if (invalidUnderscore) return { ok: false };
    const radix = radixMatch[1] === "x" ? 16 : radixMatch[1] === "o" ? 8 : 2;
    const digits = radixMatch[2].replace(/_/g, "");
    const pattern = radix === 16 ? /^[0-9a-fA-F]+$/ : radix === 8 ? /^[0-7]+$/ : /^[01]+$/;
    if (!pattern.test(digits)) return { ok: false };
    const value = parseInt(digits, radix);
    if (!Number.isFinite(value)) return { ok: false };
    return { ok: true, value };
  }

  if (invalidUnderscore) return { ok: false };

  if (/^[+-]?(?:0|[1-9](?:_?\d)*)$/.test(token)) {
    const value = Number(cleaned);
    if (Number.isFinite(value)) return { ok: true, value };
    return { ok: false };
  }

  if (
    /^[+-]?(?:(?:\d(?:_?\d)*)\.(?:\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|(?:\d(?:_?\d)*)?\.(?:\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?|\d(?:_?\d)*(?:[eE][+-]?\d(?:_?\d)*))$/.test(
      token
    )
  ) {
    const value = Number(cleaned);
    if (Number.isFinite(value)) return { ok: true, value };
  }

  return { ok: false };
}

class TomlParser {
  private readonly source: string;
  private readonly positionAt: (offset: number) => { line: number; column: number };
  private pos = 0;
  private readonly errors: StructuredDiagnostic[] = [];
  private readonly root: Record<string, unknown> = {};
  private current: Record<string, unknown> = this.root;

  constructor(source: string) {
    this.source = source;
    this.positionAt = createPositionResolver(source);
  }

  parse(): TomlParseOutcome {
    try {
      while (true) {
        this.skipTrivia();
        if (this.pos >= this.source.length) break;
        const ch = this.source[this.pos];
        if (ch === "[") this.parseTableHeader();
        else this.parseKeyValueStatement();
      }
      const ok = !this.errors.some((entry) => entry.severity === "error");
      return ok ? { ok: true, value: this.root, diagnostics: this.errors } : { ok: false, diagnostics: this.errors };
    } catch (err) {
      if (err instanceof TomlSyntaxError) {
        this.errors.push(diagnostic("error", err.message, err.line, err.column));
        return { ok: false, diagnostics: this.errors };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.errors.push(diagnostic("error", message, 1, 1));
      return { ok: false, diagnostics: this.errors };
    }
  }

  private fail(message: string, offset = this.pos): never {
    const where = this.positionAt(offset);
    throw new TomlSyntaxError(message, where.line, where.column);
  }

  private softError(message: string, offset: number): void {
    const where = this.positionAt(offset);
    this.errors.push(diagnostic("error", message, where.line, where.column));
  }

  private skipSpaces(): void {
    while (this.pos < this.source.length && (this.source[this.pos] === " " || this.source[this.pos] === "\t")) {
      this.pos++;
    }
  }

  private skipComment(): void {
    if (this.source[this.pos] === "#") {
      while (this.pos < this.source.length && this.source[this.pos] !== "\n" && this.source[this.pos] !== "\r") {
        this.pos++;
      }
    }
  }

  private skipNewline(): void {
    if (this.source[this.pos] === "\r" && this.source[this.pos + 1] === "\n") {
      this.pos += 2;
    } else if (this.source[this.pos] === "\n" || this.source[this.pos] === "\r") {
      this.pos++;
    }
  }

  private skipTrivia(): void {
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        this.pos++;
        continue;
      }
      if (ch === "#") {
        this.skipComment();
        continue;
      }
      break;
    }
  }

  private skipArrayWhitespace(): void {
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        this.pos++;
        continue;
      }
      if (ch === "#") {
        this.skipComment();
        continue;
      }
      break;
    }
  }

  private terminateStatement(context: string): void {
    this.skipSpaces();
    this.skipComment();
    if (this.pos >= this.source.length) return;
    const ch = this.source[this.pos];
    if (ch === "\n" || ch === "\r") {
      this.skipNewline();
      return;
    }
    const preview = this.source.slice(this.pos, this.pos + 20).split(/[\r\n]/, 1)[0];
    this.fail(`Unexpected content after ${context}: ${JSON.stringify(preview)}`);
  }

  // -------------------------------------------------------------------------
  // Keys
  // -------------------------------------------------------------------------

  private parseBasicString(): StringResult {
    const start = this.pos;
    this.pos++; // opening quote
    let value = "";
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      if (ch === '"') {
        this.pos++;
        return { value, next: this.pos };
      }
      if (ch === "\n" || ch === "\r") this.fail("Unterminated basic string", start);
      if (ch === "\\") {
        value += this.readEscape();
        continue;
      }
      value += ch;
      this.pos++;
    }
    this.fail("Unterminated basic string", start);
  }

  private readEscape(): string {
    const start = this.pos;
    this.pos++; // backslash
    if (this.pos >= this.source.length) this.fail("Unterminated escape sequence", start);
    const ch = this.source[this.pos];
    this.pos++;
    switch (ch) {
      case "b":
        return "\b";
      case "t":
        return "\t";
      case "n":
        return "\n";
      case "f":
        return "\f";
      case "r":
        return "\r";
      case '"':
        return '"';
      case "\\":
        return "\\";
      case "u": {
        const hex = this.source.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("Invalid \\u escape sequence", start);
        this.pos += 4;
        return String.fromCharCode(parseInt(hex, 16));
      }
      case "U": {
        const hex = this.source.slice(this.pos, this.pos + 8);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) this.fail("Invalid \\U escape sequence", start);
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) this.fail("Unicode code point out of range", start);
        this.pos += 8;
        return String.fromCodePoint(codePoint);
      }
      default:
        this.fail(`Invalid escape sequence \\${ch}`, start);
    }
  }

  private parseMultilineBasicString(): StringResult {
    const start = this.pos;
    this.pos += 3; // opening """
    if (this.source[this.pos] === "\n" || this.source[this.pos] === "\r") this.skipNewline();
    let value = "";
    while (this.pos < this.source.length) {
      if (this.source.startsWith('"""', this.pos)) {
        this.pos += 3;
        return { value, next: this.pos };
      }
      const ch = this.source[this.pos];
      if (ch === "\\") {
        // Line-ending backslash trims following whitespace/newlines.
        let look = this.pos + 1;
        while (look < this.source.length && (this.source[look] === " " || this.source[look] === "\t")) look++;
        if (this.source[look] === "\n" || this.source[look] === "\r") {
          this.pos = look;
          while (this.pos < this.source.length && /[ \t\r\n]/.test(this.source[this.pos])) this.pos++;
          continue;
        }
        value += this.readEscape();
        continue;
      }
      if (ch === "\r") {
        if (this.source[this.pos + 1] === "\n") this.pos++;
        value += "\n";
        this.pos++;
        continue;
      }
      value += ch;
      this.pos++;
    }
    this.fail("Unterminated multiline basic string", start);
  }

  private parseLiteralString(): StringResult {
    const start = this.pos;
    this.pos++;
    let value = "";
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      if (ch === "'") {
        this.pos++;
        return { value, next: this.pos };
      }
      if (ch === "\n" || ch === "\r") this.fail("Unterminated literal string", start);
      value += ch;
      this.pos++;
    }
    this.fail("Unterminated literal string", start);
  }

  private parseMultilineLiteralString(): StringResult {
    const start = this.pos;
    this.pos += 3;
    if (this.source[this.pos] === "\n" || this.source[this.pos] === "\r") this.skipNewline();
    const contentStart = this.pos;
    const closing = this.source.indexOf("'''", this.pos);
    if (closing === -1) this.fail("Unterminated multiline literal string", start);
    let value = this.source.slice(contentStart, closing).replace(/\r\n/g, "\n");
    this.pos = closing + 3;
    return { value, next: this.pos };
  }

  private parseKeyPart(): string {
    const ch = this.source[this.pos];
    if (ch === undefined) this.fail("Expected a key but reached end of input");
    if (ch === '"') return this.parseBasicString().value;
    if (ch === "'") return this.parseLiteralString().value;
    if (!BARE_KEY_CHAR.test(ch)) this.fail(`Expected a key but found ${JSON.stringify(ch)}`);
    const start = this.pos;
    while (this.pos < this.source.length && BARE_KEY_CHAR.test(this.source[this.pos])) this.pos++;
    return this.source.slice(start, this.pos);
  }

  private parseKeyPath(): { path: string[]; offsets: number[] } {
    const path: string[] = [];
    const offsets: number[] = [];
    while (true) {
      this.skipSpaces();
      const offset = this.pos;
      const part = this.parseKeyPart();
      path.push(part);
      offsets.push(offset);
      this.skipSpaces();
      if (this.source[this.pos] === ".") {
        this.pos++;
        this.skipSpaces();
        if (this.pos >= this.source.length) this.fail("Expected a key after '.'");
        continue;
      }
      break;
    }
    return { path, offsets };
  }

  // -------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------

  private parseTableHeader(): void {
    const headerStart = this.pos;
    this.pos++; // '['
    let isArray = false;
    if (this.source[this.pos] === "[") {
      isArray = true;
      this.pos++;
    }
    this.skipSpaces();
    if (this.source[this.pos] === "]") this.fail("Table header cannot be empty");
    const { path } = this.parseKeyPath();
    this.skipSpaces();
    if (this.source[this.pos] !== "]") this.fail("Expected ']' to close table header");
    this.pos++;
    if (isArray) {
      if (this.source[this.pos] !== "]") this.fail("Expected ']]' to close array-of-tables header");
      this.pos++;
    }
    this.terminateStatement(isArray ? "array-of-tables header" : "table header");

    let target = this.root;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i];
      let next: unknown = hasOwn(target, key) ? target[key] : undefined;
      if (next === undefined) {
        next = {};
        setOwnProperty(target, key, next);
      } else if (Array.isArray(next)) {
        const last = next[next.length - 1];
        if (!isPlainObject(last)) {
          this.softError(`Cannot extend array key ${JSON.stringify(key)} as a table.`, headerStart);
          return;
        }
        next = last;
      } else if (!isPlainObject(next)) {
        this.softError(`Key ${JSON.stringify(key)} is already defined as a value and cannot be a table.`, headerStart);
        return;
      }
      target = next as Record<string, unknown>;
    }

    const lastKey = path[path.length - 1];
    const existing = hasOwn(target, lastKey) ? target[lastKey] : undefined;
    if (isArray) {
      let arr: unknown[];
      if (existing === undefined) {
        arr = [];
        setOwnProperty(target, lastKey, arr);
      } else if (Array.isArray(existing)) {
        arr = existing;
      } else {
        this.softError(`Key ${JSON.stringify(lastKey)} is already defined and is not an array of tables.`, headerStart);
        return;
      }
      const table: Record<string, unknown> = {};
      arr.push(table);
      this.current = table;
    } else {
      if (existing === undefined) {
        const table: Record<string, unknown> = {};
        setOwnProperty(target, lastKey, table);
        this.current = table;
      } else if (isPlainObject(existing)) {
        this.current = existing;
      } else {
        this.softError(`Key ${JSON.stringify(lastKey)} is already defined and is not a table.`, headerStart);
      }
    }
  }

  private assign(target: Record<string, unknown>, path: string[], value: unknown, offsets: number[]): void {
    let container = target;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i];
      let next: unknown = hasOwn(container, key) ? container[key] : undefined;
      if (next === undefined) {
        const created: Record<string, unknown> = {};
        setOwnProperty(container, key, created);
        next = created;
      } else if (!isPlainObject(next)) {
        this.softError(`Key ${JSON.stringify(key)} is already defined as a non-table value.`, offsets[i]);
        return;
      }
      container = next as Record<string, unknown>;
    }
    const lastKey = path[path.length - 1];
    if (hasOwn(container, lastKey)) {
      this.softError(`Duplicate key ${JSON.stringify(path.join("."))}.`, offsets[offsets.length - 1]);
      return;
    }
    setOwnProperty(container, lastKey, value);
  }

  private parseKeyValueStatement(): void {
    const { path, offsets } = this.parseKeyPath();
    this.skipSpaces();
    if (this.source[this.pos] !== "=") {
      this.fail(`Expected '=' after key ${JSON.stringify(path.join("."))}`);
    }
    this.pos++;
    this.skipSpaces();
    const value = this.parseValue();
    this.assign(this.current, path, value, offsets);
    this.terminateStatement("key/value pair");
  }

  // -------------------------------------------------------------------------
  // Values
  // -------------------------------------------------------------------------

  private parseValue(): unknown {
    this.skipSpaces();
    if (this.pos >= this.source.length) this.fail("Expected a value but reached end of input");
    const ch = this.source[this.pos];
    if (ch === '"') {
      if (this.source.startsWith('"""', this.pos)) return this.parseMultilineBasicString().value;
      return this.parseBasicString().value;
    }
    if (ch === "'") {
      if (this.source.startsWith("'''", this.pos)) return this.parseMultilineLiteralString().value;
      return this.parseLiteralString().value;
    }
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();
    return this.parseBareValue();
  }

  private parseBareValue(): unknown {
    const start = this.pos;
    if (this.pos >= this.source.length) this.fail("Expected a value but reached end of input");
    while (this.pos < this.source.length) {
      const ch = this.source[this.pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "," || ch === "]" || ch === "}" || ch === "#") {
        break;
      }
      this.pos++;
    }
    let token = this.source.slice(start, this.pos);
    if (token === "") {
      this.fail(`Expected a value but found ${JSON.stringify(this.source[this.pos] ?? "end of input")}`, start);
    }
    // Local date-time with space separator: "1979-05-27 07:32:00Z".
    if (isDateOnly(token)) {
      let look = this.pos;
      while (look < this.source.length && (this.source[look] === " " || this.source[look] === "\t")) look++;
      let end = look;
      while (end < this.source.length) {
        const ch = this.source[end];
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "," || ch === "]" || ch === "}" || ch === "#") break;
        end++;
      }
      const timePart = this.source.slice(look, end);
      if (isTimeToken(timePart)) {
        token = `${token} ${timePart}`;
        this.pos = end;
      }
    }
    const converted = convertBareToken(token);
    if (!converted.ok) this.fail(`Invalid value ${JSON.stringify(token)}`, start);
    return converted.value;
  }

  private parseArray(): unknown[] {
    const start = this.pos;
    this.pos++; // '['
    const items: unknown[] = [];
    while (true) {
      this.skipArrayWhitespace();
      if (this.pos >= this.source.length) this.fail("Unterminated array; expected ']'", start);
      if (this.source[this.pos] === "]") {
        this.pos++;
        return items;
      }
      items.push(this.parseValue());
      this.skipArrayWhitespace();
      const ch = this.source[this.pos];
      if (ch === ",") {
        this.pos++;
        continue;
      }
      if (ch === "]") {
        this.pos++;
        return items;
      }
      if (this.pos >= this.source.length) this.fail("Unterminated array; expected ']'", start);
      this.fail(`Expected ',' or ']' in array but found ${JSON.stringify(ch)}`);
    }
  }

  private parseInlineTable(): Record<string, unknown> {
    const start = this.pos;
    this.pos++; // '{'
    const result: Record<string, unknown> = {};
    while (true) {
      this.skipSpaces();
      if (this.pos >= this.source.length) this.fail("Unterminated inline table; expected '}'", start);
      if (this.source[this.pos] === "}") {
        this.pos++;
        return result;
      }
      const { path, offsets } = this.parseKeyPath();
      this.skipSpaces();
      if (this.source[this.pos] !== "=") this.fail(`Expected '=' after inline table key ${JSON.stringify(path.join("."))}`);
      this.pos++;
      this.skipSpaces();
      const value = this.parseValue();
      this.assign(result, path, value, offsets);
      this.skipSpaces();
      const ch = this.source[this.pos];
      if (ch === ",") {
        this.pos++;
        continue;
      }
      if (ch === "}") {
        this.pos++;
        return result;
      }
      if (this.pos >= this.source.length) this.fail("Unterminated inline table; expected '}'", start);
      this.fail(`Expected ',' or '}' in inline table but found ${JSON.stringify(ch)}`);
    }
  }
}

export function parseTomlText(input: string): TomlParseOutcome {
  try {
    const source = stripBom(typeof input === "string" ? input : String(input ?? ""));
    return new TomlParser(source).parse();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    let line = 1;
    let column = 1;
    if (err instanceof TomlSyntaxError) {
      line = err.line;
      column = err.column;
    }
    return { ok: false, diagnostics: [diagnostic("error", message, line, column)] };
  }
}

// ---------------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------------

export interface TomlSerializeOptions {
  indent?: number;
  compact?: boolean;
}

function tomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key;
  return JSON.stringify(key);
}

function isArrayOfTables(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isPlainObject(item));
}

function tomlScalar(value: unknown, seen: Set<object>): string {
  if (value === null || value === undefined) {
    throw new Error("TOML cannot represent null or undefined values");
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "nan";
    if (value === Number.POSITIVE_INFINITY) return "inf";
    if (value === Number.NEGATIVE_INFINITY) return "-inf";
    if (Object.is(value, -0)) return "0";
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  throw new Error(`Unsupported value type "${typeof value}" for TOML serialization`);
}

function tomlInlineValue(value: unknown, seen: Set<object>, compact: boolean): string {
  if (value === null || value === undefined) {
    throw new Error("TOML cannot represent null or undefined values");
  }
  if (typeof value !== "object") return tomlScalar(value, seen);
  if (value instanceof Date) return tomlScalar(value, seen);
  if (seen.has(value)) throw new Error("Cannot serialize circular structure to TOML");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length === 0) return "[]";
      const items = value.map((item) => tomlInlineValue(item === undefined ? null : item, seen, compact));
      return compact ? `[${items.join(",")}]` : `[${items.join(", ")}]`;
    }
    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
      if (entries.length === 0) return "{}";
      const pairs = entries.map(([key, entryValue]) => {
        const renderedKey = tomlKey(key);
        const renderedValue = tomlInlineValue(entryValue, seen, compact);
        return compact ? `${renderedKey}=${renderedValue}` : `${renderedKey} = ${renderedValue}`;
      });
      return compact ? `{${pairs.join(",")}}` : `{ ${pairs.join(", ")} }`;
    }
    throw new Error("Unsupported object value for TOML serialization");
  } finally {
    seen.delete(value);
  }
}

function isTableLike(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

function emitTomlTable(
  table: Record<string, unknown>,
  path: string[],
  lines: string[],
  seen: Set<object>,
  compact: boolean
): void {
  if (seen.has(table)) throw new Error("Cannot serialize circular structure to TOML");
  seen.add(table);
  try {
    const entries = Object.entries(table).filter(([, entryValue]) => entryValue !== undefined);
    const valueEntries: Array<[string, unknown]> = [];
    const tableEntries: Array<[string, Record<string, unknown>]> = [];
    const arrayTableEntries: Array<[string, Record<string, unknown>[]]> = [];

    for (const [key, entryValue] of entries) {
      if (isTableLike(entryValue)) tableEntries.push([key, entryValue]);
      else if (isArrayOfTables(entryValue)) arrayTableEntries.push([key, entryValue]);
      else valueEntries.push([key, entryValue]);
    }

    if (path.length > 0 && lines.length > 0) lines.push("");
    if (path.length > 0) lines.push(`[${path.map(tomlKey).join(".")}]`);

    for (const [key, entryValue] of valueEntries) {
      const renderedKey = tomlKey(key);
      const renderedValue = tomlInlineValue(entryValue, seen, compact);
      lines.push(compact ? `${renderedKey}=${renderedValue}` : `${renderedKey} = ${renderedValue}`);
    }

    for (const [key, childTable] of tableEntries) {
      emitTomlTable(childTable, [...path, key], lines, seen, compact);
    }

    for (const [key, elements] of arrayTableEntries) {
      for (const element of elements) {
        if (lines.length > 0) lines.push("");
        lines.push(`[[${[...path, key].map(tomlKey).join(".")}]]`);
        const childLines: string[] = [];
        emitTomlArrayTableBody(element, [...path, key], childLines, seen, compact);
        lines.push(...childLines.filter((line) => line !== ""));
      }
    }
  } finally {
    seen.delete(table);
  }
}

function emitTomlArrayTableBody(
  table: Record<string, unknown>,
  path: string[],
  lines: string[],
  seen: Set<object>,
  compact: boolean
): void {
  // Emit scalar values under the current [[array.of.tables]] header, then nested tables.
  if (seen.has(table)) throw new Error("Cannot serialize circular structure to TOML");
  seen.add(table);
  try {
    const entries = Object.entries(table).filter(([, entryValue]) => entryValue !== undefined);
    for (const [key, entryValue] of entries) {
      if (isTableLike(entryValue) || isArrayOfTables(entryValue)) continue;
      const renderedKey = tomlKey(key);
      const renderedValue = tomlInlineValue(entryValue, seen, compact);
      lines.push(compact ? `${renderedKey}=${renderedValue}` : `${renderedKey} = ${renderedValue}`);
    }
    for (const [key, entryValue] of entries) {
      if (isTableLike(entryValue)) {
        const nested: string[] = [];
        emitTomlTable(entryValue, [...path, key], nested, seen, compact);
        lines.push(...nested);
      } else if (isArrayOfTables(entryValue)) {
        for (const element of entryValue) {
          const nested: string[] = [];
          emitTomlTableArrayElement(element, [...path, key], nested, seen, compact);
          lines.push(...nested);
        }
      }
    }
  } finally {
    seen.delete(table);
  }
}

function emitTomlTableArrayElement(
  table: Record<string, unknown>,
  path: string[],
  lines: string[],
  seen: Set<object>,
  compact: boolean
): void {
  if (seen.has(table)) throw new Error("Cannot serialize circular structure to TOML");
  seen.add(table);
  try {
    lines.push("", `[[${path.map(tomlKey).join(".")}]]`);
    for (const [key, entryValue] of Object.entries(table)) {
      if (entryValue === undefined) continue;
      if (isTableLike(entryValue) || isArrayOfTables(entryValue)) continue;
      const renderedValue = tomlInlineValue(entryValue, seen, compact);
      lines.push(compact ? `${tomlKey(key)}=${renderedValue}` : `${tomlKey(key)} = ${renderedValue}`);
    }
    for (const [key, entryValue] of Object.entries(table)) {
      if (entryValue === undefined) continue;
      if (isTableLike(entryValue)) {
        const nested: string[] = [];
        emitTomlTable(entryValue, [...path, key], nested, seen, compact);
        lines.push(...nested);
      } else if (isArrayOfTables(entryValue)) {
        for (const element of entryValue) {
          const nested: string[] = [];
          emitTomlTableArrayElement(element, [...path, key], nested, seen, compact);
          lines.push(...nested);
        }
      }
    }
  } finally {
    seen.delete(table);
  }
}

export function serializeToml(value: unknown, options: TomlSerializeOptions = {}): string {
  // normalizeIndent is accepted for parity; TOML structure is indent-agnostic except formatting.
  normalizeIndent(options.indent, 2);
  const compact = options.compact === true;
  if (!isPlainObject(value)) {
    throw new Error("TOML requires a top-level object/table");
  }
  if (compact) {
    const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
    return entries
      .map(([key, entryValue]) => `${tomlKey(key)}=${tomlInlineValue(entryValue, new Set<object>(), true)}`)
      .join("\n");
  }
  const lines: string[] = [];
  emitTomlTable(value, [], lines, new Set<object>(), false);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}
