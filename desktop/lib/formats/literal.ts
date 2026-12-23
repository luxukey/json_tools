import {
  createPositionResolver,
  diagnostic,
  isPlainObject,
  normalizeIndent,
  setOwnProperty,
  type StructuredDiagnostic,
} from "./util";

export type LiteralLanguage = "python" | "javascript";

interface LiteralToken {
  type: "punct" | "string" | "number" | "identifier" | "eof";
  text: string;
  numberValue?: number;
  offset: number;
  line: number;
  column: number;
}

class LiteralSyntaxError extends Error {
  line: number;
  column: number;
  constructor(message: string, line: number, column: number) {
    super(message);
    this.name = "LiteralSyntaxError";
    this.line = line;
    this.column = column;
  }
}

const PUNCTUATION = new Set(["{", "}", "[", "]", "(", ")", ":", ",", ";", "-", "+"]);

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

function decodeEscape(
  source: string,
  backslashOffset: number,
  fail: (message: string, offset: number) => never
): { value: string; nextOffset: number } {
  const length = source.length;
  let i = backslashOffset + 1;
  if (i >= length) fail("Unterminated string escape", backslashOffset);
  const ch = source[i];
  switch (ch) {
    case "n":
      return { value: "\n", nextOffset: i + 1 };
    case "r":
      return { value: "\r", nextOffset: i + 1 };
    case "t":
      return { value: "\t", nextOffset: i + 1 };
    case "b":
      return { value: "\b", nextOffset: i + 1 };
    case "f":
      return { value: "\f", nextOffset: i + 1 };
    case "v":
      return { value: "\v", nextOffset: i + 1 };
    case "0":
      return { value: "\0", nextOffset: i + 1 };
    case "\\":
    case "'":
    case '"':
    case "`":
      return { value: ch, nextOffset: i + 1 };
    case "\n":
      return { value: "", nextOffset: i + 1 };
    case "\r":
      return { value: "", nextOffset: source[i + 1] === "\n" ? i + 2 : i + 1 };
    case "x": {
      const hex = source.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("Invalid \\x escape sequence", backslashOffset);
      return { value: String.fromCharCode(parseInt(hex, 16)), nextOffset: i + 3 };
    }
    case "u": {
      if (source[i + 1] === "{") {
        const end = source.indexOf("}", i + 2);
        if (end === -1) fail("Unterminated \\u{...} escape sequence", backslashOffset);
        const hex = source.slice(i + 2, end);
        if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) fail("Invalid \\u{...} escape sequence", backslashOffset);
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) fail("Unicode code point out of range", backslashOffset);
        return { value: String.fromCodePoint(codePoint), nextOffset: end + 1 };
      }
      const hex = source.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("Invalid \\u escape sequence", backslashOffset);
      return { value: String.fromCharCode(parseInt(hex, 16)), nextOffset: i + 5 };
    }
    case "U": {
      const hex = source.slice(i + 1, i + 9);
      if (!/^[0-9a-fA-F]{8}$/.test(hex)) fail("Invalid \\U escape sequence", backslashOffset);
      const codePoint = parseInt(hex, 16);
      if (codePoint > 0x10ffff) fail("Unicode code point out of range", backslashOffset);
      return { value: String.fromCodePoint(codePoint), nextOffset: i + 9 };
    }
    default:
      // Unknown escape: keep the escaped character (never evaluated as code).
      return { value: ch, nextOffset: i + 1 };
  }
}

export function tokenizeLiteral(source: string): LiteralToken[] {
  const positionAt = createPositionResolver(source);
  const tokens: LiteralToken[] = [];
  const length = source.length;
  let pos = 0;

  const fail = (message: string, offset = pos): never => {
    const where = positionAt(offset);
    throw new LiteralSyntaxError(message, where.line, where.column);
  };

  const push = (token: Omit<LiteralToken, "line" | "column">): void => {
    const where = positionAt(token.offset);
    tokens.push({ ...token, line: where.line, column: where.column });
  };

  const readString = (startOffset: number, quote: string, raw: boolean, allowNewlines: boolean): void => {
    let i = pos;
    const triple = quote !== "`" && source.slice(i, i + 3) === quote.repeat(3);
    if (triple) i += 3;
    else i += 1;
    if (triple) allowNewlines = true;
    let value = "";
    while (i < length) {
      const ch = source[i];
      if (triple) {
        if (ch === quote && source[i + 1] === quote && source[i + 2] === quote) {
          pos = i + 3;
          push({ type: "string", text: value, offset: startOffset });
          return;
        }
      } else if (ch === quote) {
        pos = i + 1;
        push({ type: "string", text: value, offset: startOffset });
        return;
      }

      if (ch === "\\") {
        if (raw) {
          const next = source[i + 1];
          if (next === undefined) fail("Unterminated string literal", startOffset);
          value += "\\" + next;
          i += 2;
          continue;
        }
        const decoded = decodeEscape(source, i, fail);
        value += decoded.value;
        i = decoded.nextOffset;
        continue;
      }

      if (!allowNewlines && (ch === "\n" || ch === "\r")) {
        fail("Unterminated string literal", startOffset);
      }
      value += ch;
      i++;
    }
    fail("Unterminated string literal", startOffset);
  };

  while (pos < length) {
    const ch = source[pos];

    if (isWhitespace(ch)) {
      pos++;
      continue;
    }

    if (ch === "#" || (ch === "/" && source[pos + 1] === "/")) {
      while (pos < length && source[pos] !== "\n" && source[pos] !== "\r") pos++;
      continue;
    }

    if (ch === "/" && source[pos + 1] === "*") {
      const start = pos;
      const end = source.indexOf("*/", pos + 2);
      if (end === -1) fail("Unterminated block comment", start);
      pos = end + 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      const start = pos;
      readString(start, ch, false, ch === "`");
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(source[pos + 1] ?? ""))) {
      const start = pos;
      const rest = source.slice(pos);
      let consumed = "";
      let value: number;
      const radixMatch = /^0([xXbBoO])([0-9a-fA-F_]+)/.exec(rest);
      if (radixMatch) {
        consumed = radixMatch[0];
        const digits = radixMatch[2].replace(/_/g, "");
        if (digits.length === 0 || radixMatch[2].startsWith("_") || radixMatch[2].endsWith("_")) {
          fail("Invalid number literal", start);
        }
        const radix = radixMatch[1].toLowerCase() === "x" ? 16 : radixMatch[1].toLowerCase() === "b" ? 2 : 8;
        if (radix === 2 && !/^[01]+$/.test(digits)) fail("Invalid binary literal", start);
        if (radix === 8 && !/^[0-7]+$/.test(digits)) fail("Invalid octal literal", start);
        if (radix === 16 && !/^[0-9a-fA-F]+$/.test(digits)) fail("Invalid hex literal", start);
        value = parseInt(digits, radix);
      } else {
        const decimal = /^(?:(?:\d(?:_?\d)*)(?:\.(?:\d(?:_?\d)*)?)?|\.(?:\d(?:_?\d)*))(?:[eE][+-]?\d(?:_?\d)*)?/.exec(
          rest
        );
        if (!decimal) {
          fail("Invalid number literal", start);
        }
        consumed = decimal![0];
        value = Number(consumed.replace(/_/g, ""));
      }
      if (!Number.isFinite(value)) fail("Number literal is out of range", start);
      pos += consumed.length;
      push({ type: "number", text: consumed, numberValue: value, offset: start });
      continue;
    }

    if (isIdentifierStart(ch)) {
      const start = pos;
      let end = pos + 1;
      while (end < length && isIdentifierPart(source[end])) end++;
      const word = source.slice(start, end);
      const nextChar = source[end];
      if (/^(?:[rRbBuUfF]{1,2})$/.test(word) && (nextChar === "'" || nextChar === '"')) {
        const raw = /[rR]/.test(word);
        pos = end;
        readString(start, nextChar, raw, false);
        continue;
      }
      pos = end;
      push({ type: "identifier", text: word, offset: start });
      continue;
    }

    if (PUNCTUATION.has(ch)) {
      const start = pos;
      pos++;
      push({ type: "punct", text: ch, offset: start });
      continue;
    }

    fail(`Unexpected character ${JSON.stringify(ch)}`, pos);
  }

  const where = positionAt(length);
  tokens.push({ type: "eof", text: "", offset: length, line: where.line, column: where.column });
  return tokens;
}

function describeToken(token: LiteralToken): string {
  if (token.type === "eof") return "end of input";
  if (token.type === "string") return `string ${JSON.stringify(token.text)}`;
  return `${token.type} ${JSON.stringify(token.text)}`;
}

class LiteralParser {
  private index = 0;
  private readonly tokens: LiteralToken[];
  private readonly lang: LiteralLanguage;

  constructor(tokens: LiteralToken[], lang: LiteralLanguage) {
    this.tokens = tokens;
    this.lang = lang;
  }

  private peek(offset = 0): LiteralToken {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)];
  }

  private advance(): LiteralToken {
    const token = this.peek();
    if (token.type !== "eof") this.index++;
    return token;
  }

  private fail(message: string, token: LiteralToken = this.peek()): never {
    throw new LiteralSyntaxError(message, token.line, token.column);
  }

  private expectPunct(text: string, context: string): LiteralToken {
    const token = this.peek();
    if (token.type !== "punct" || token.text !== text) {
      this.fail(`Expected '${text}' ${context} but found ${describeToken(token)}`, token);
    }
    return this.advance();
  }

  parse(): unknown {
    const first = this.peek();
    if (first.type === "eof") this.fail("Expected a literal value but found end of input", first);
    const value = this.parseValue();
    while (this.peek().type === "punct" && this.peek().text === ";") this.advance();
    const remaining = this.peek();
    if (remaining.type !== "eof") {
      this.fail(`Unexpected ${describeToken(remaining)} after literal value`, remaining);
    }
    return value;
  }

  private parseValue(): unknown {
    const token = this.peek();
    if (token.type === "string") {
      this.advance();
      return token.text;
    }
    if (token.type === "number") {
      this.advance();
      return token.numberValue;
    }
    if (token.type === "identifier") {
      this.advance();
      const word = token.text;
      if (word === "True") {
        if (this.lang === "python") return true;
        this.fail(`Unsupported identifier "True" in JavaScript literal`, token);
      }
      if (word === "False") {
        if (this.lang === "python") return false;
        this.fail(`Unsupported identifier "False" in JavaScript literal`, token);
      }
      if (word === "None") {
        if (this.lang === "python") return null;
        this.fail(`Unsupported identifier "None" in JavaScript literal`, token);
      }
      if (word === "true") {
        if (this.lang === "javascript") return true;
        this.fail(`Unsupported identifier "true" in Python literal; use True`, token);
      }
      if (word === "false") {
        if (this.lang === "javascript") return false;
        this.fail(`Unsupported identifier "false" in Python literal; use False`, token);
      }
      if (word === "null") {
        if (this.lang === "javascript") return null;
        this.fail(`Unsupported identifier "null" in Python literal; use None`, token);
      }
      if (word === "undefined" && this.lang === "javascript") return null;
      if (word === "NaN" && this.lang === "javascript") return Number.NaN;
      if (word === "Infinity" && this.lang === "javascript") return Number.POSITIVE_INFINITY;
      this.fail(
        `Unsupported identifier ${JSON.stringify(word)}; only literal values are supported and code is never executed`,
        token
      );
    }
    if (token.type === "punct") {
      if (token.text === "{") return this.parseObject();
      if (token.text === "[") return this.parseArray();
      if (token.text === "(") return this.parseParen();
      if (token.text === "-" || token.text === "+") {
        this.advance();
        const next = this.peek();
        if (next.type !== "number") {
          this.fail(`Expected a number after '${token.text}' but found ${describeToken(next)}`, next);
        }
        this.advance();
        const numeric = next.numberValue ?? 0;
        return token.text === "-" ? -numeric : numeric;
      }
    }
    this.fail(`Unexpected ${describeToken(token)}; expected a literal value`, token);
  }

  private parseObject(): Record<string, unknown> {
    this.expectPunct("{", "to start object");
    const result: Record<string, unknown> = {};
    while (true) {
      const next = this.peek();
      if (next.type === "punct" && next.text === "}") {
        this.advance();
        return result;
      }
      if (next.type === "eof") this.fail("Unterminated object literal; expected '}'", next);
      let key: string;
      if (next.type === "string" || next.type === "identifier") {
        this.advance();
        key = next.text;
      } else if (next.type === "number") {
        this.advance();
        key = String(next.numberValue);
      } else {
        this.fail(`Expected an object key but found ${describeToken(next)}`, next);
      }
      const colon = this.peek();
      if (colon.type !== "punct" || colon.text !== ":") {
        this.fail(`Expected ':' after object key ${JSON.stringify(key)} but found ${describeToken(colon)}`, colon);
      }
      this.advance();
      const value = this.parseValue();
      setOwnProperty(result, key, value);
      const separator = this.peek();
      if (separator.type === "punct" && separator.text === ",") {
        this.advance();
        continue;
      }
      if (separator.type === "punct" && separator.text === "}") {
        this.advance();
        return result;
      }
      this.fail(`Expected ',' or '}' in object literal but found ${describeToken(separator)}`, separator);
    }
  }

  private parseArray(): unknown[] {
    this.expectPunct("[", "to start array");
    const result: unknown[] = [];
    while (true) {
      const next = this.peek();
      if (next.type === "punct" && next.text === "]") {
        this.advance();
        return result;
      }
      if (next.type === "eof") this.fail("Unterminated array literal; expected ']'", next);
      result.push(this.parseValue());
      const separator = this.peek();
      if (separator.type === "punct" && separator.text === ",") {
        this.advance();
        continue;
      }
      if (separator.type === "punct" && separator.text === "]") {
        this.advance();
        return result;
      }
      this.fail(`Expected ',' or ']' in array literal but found ${describeToken(separator)}`, separator);
    }
  }

  private parseParen(): unknown {
    this.expectPunct("(", "to start grouped expression");
    const next = this.peek();
    if (next.type === "punct" && next.text === ")") {
      this.advance();
      return [];
    }
    const first = this.parseValue();
    const afterFirst = this.peek();
    if (afterFirst.type === "punct" && afterFirst.text === ",") {
      const items = [first];
      this.advance();
      while (true) {
        const item = this.peek();
        if (item.type === "punct" && item.text === ")") {
          this.advance();
          return items;
        }
        if (item.type === "eof") this.fail("Unterminated parenthesized expression; expected ')'", item);
        items.push(this.parseValue());
        const separator = this.peek();
        if (separator.type === "punct" && separator.text === ",") {
          this.advance();
          continue;
        }
        if (separator.type === "punct" && separator.text === ")") {
          this.advance();
          return items;
        }
        this.fail(`Expected ',' or ')' in parenthesized expression but found ${describeToken(separator)}`, separator);
      }
    }
    const closing = this.peek();
    if (closing.type !== "punct" || closing.text !== ")") {
      this.fail(`Expected ')' but found ${describeToken(closing)}`, closing);
    }
    this.advance();
    return first;
  }
}

export interface LiteralParseOutcome {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

export function parseLiteralText(input: string, lang: LiteralLanguage): LiteralParseOutcome {
  try {
    const source = typeof input === "string" ? input : String(input ?? "");
    const tokens = tokenizeLiteral(source);
    const parser = new LiteralParser(tokens, lang);
    const value = parser.parse();
    return { ok: true, value, diagnostics: [] };
  } catch (err) {
    if (err instanceof LiteralSyntaxError) {
      return {
        ok: false,
        diagnostics: [diagnostic("error", err.message, err.line, err.column)],
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, diagnostics: [diagnostic("error", message, 1, 1)] };
  }
}

// ---------------------------------------------------------------------------
// Serializers (safe literal output; never eval)
// ---------------------------------------------------------------------------

export interface LiteralSerializeOptions {
  indent?: number;
  compact?: boolean;
}

function quoteString(value: string): string {
  return JSON.stringify(value);
}

function emitNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error("Cannot serialize non-finite number in literal output");
  }
  if (Object.is(value, -0)) return "0";
  return String(value);
}

function encodeLiteral(
  value: unknown,
  lang: LiteralLanguage,
  indent: number,
  compact: boolean,
  depth: number,
  seen: Set<object>
): string {
  if (value === null || value === undefined) return lang === "python" ? "None" : "null";
  if (typeof value === "boolean") {
    if (lang === "python") return value ? "True" : "False";
    return value ? "true" : "false";
  }
  if (typeof value === "number") return emitNumber(value);
  if (typeof value === "string") return quoteString(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") {
    throw new Error(`Unsupported value type "${typeof value}" for ${lang} literal serializer`);
  }
  if (seen.has(value)) throw new Error("Cannot serialize circular structure");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length === 0) return "[]";
      const items = value.map((item) =>
        encodeLiteral(item === undefined ? null : item, lang, indent, compact, depth + 1, seen)
      );
      if (compact) return `[${items.join(",")}]`;
      const pad = " ".repeat(indent * (depth + 1));
      const closePad = " ".repeat(indent * depth);
      return `[\n${items.map((item) => `${pad}${item}`).join(",\n")}\n${closePad}]`;
    }
    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
      if (entries.length === 0) return "{}";
      const encodeKey = (key: string): string => {
        if (lang === "javascript" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return key;
        return quoteString(key);
      };
      const pairs = entries.map(([key, entryValue]) => {
        const encoded = encodeLiteral(entryValue, lang, indent, compact, depth + 1, seen);
        return { key: encodeKey(key), encoded };
      });
      if (compact) {
        return `{${pairs.map((pair) => `${pair.key}:${pair.encoded}`).join(",")}}`;
      }
      const pad = " ".repeat(indent * (depth + 1));
      const closePad = " ".repeat(indent * depth);
      return `{\n${pairs.map((pair) => `${pad}${pair.key}: ${pair.encoded}`).join(",\n")}\n${closePad}}`;
    }
    throw new Error("Unsupported object value for literal serializer");
  } finally {
    seen.delete(value);
  }
}

export function serializeLiteralValue(
  value: unknown,
  lang: LiteralLanguage,
  options: LiteralSerializeOptions = {}
): string {
  const indent = normalizeIndent(options.indent, 2);
  const compact = options.compact === true;
  return encodeLiteral(value, lang, indent, compact, 0, new Set<object>());
}

export function serializePythonLiteral(value: unknown, options: LiteralSerializeOptions = {}): string {
  return serializeLiteralValue(value, "python", options);
}

export function serializeJavaScriptLiteral(value: unknown, options: LiteralSerializeOptions = {}): string {
  return serializeLiteralValue(value, "javascript", options);
}
