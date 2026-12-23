import {
  diagnostic,
  isPlainObject,
  normalizeIndent,
  setOwnProperty,
  splitLines,
  stripBom,
  type StructuredDiagnostic,
} from "./util";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

class YamlSyntaxError extends Error {
  line: number;
  column: number;
  constructor(message: string, line: number, column: number) {
    super(message);
    this.name = "YamlSyntaxError";
    this.line = line;
    this.column = column;
  }
}

// ---------------------------------------------------------------------------
// Line scanning helpers
// ---------------------------------------------------------------------------

interface LogicalLine {
  /** Index into the raw source lines array. */
  index: number;
  lineNo: number;
  indent: number;
  text: string;
  col: number;
  raw: string;
  hasTab: boolean;
  synthetic?: boolean;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function scanLogicalLines(rawLines: string[]): LogicalLine[] {
  const result: LogicalLine[] = [];
  for (let index = 0; index < rawLines.length; index++) {
    const raw = rawLines[index];
    const leading = /^[ \t]*/.exec(raw)?.[0] ?? "";
    const hasTab = leading.includes("\t");
    const indent = leading.replace(/\t/g, " ").length;
    const withoutComment = stripInlineComment(raw.slice(leading.length)).replace(/\s+$/, "");
    if (withoutComment.trim() === "") continue;
    result.push({
      index,
      lineNo: index + 1,
      indent,
      text: withoutComment.trimStart(),
      col: indent + 1,
      raw,
      hasTab,
    });
  }
  return result;
}

function findMappingColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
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
      if (next === undefined || next === " " || next === "\t") return i;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Scalar helpers
// ---------------------------------------------------------------------------

function parsePlainScalar(raw: string): unknown {
  const text = raw.trim();
  if (text === "" || text === "~" || text === "null" || text === "Null" || text === "NULL") return null;
  if (text === "true" || text === "True" || text === "TRUE") return true;
  if (text === "false" || text === "False" || text === "FALSE") return false;
  if (/^[+-]?0x[0-9a-fA-F]+$/.test(text)) return Number.parseInt(text.replace(/^[+-]/, ""), 16) * (text.startsWith("-") ? -1 : 1);
  if (/^[+-]?0o[0-7]+$/.test(text)) return Number.parseInt(text.replace(/^[+-]/, "").slice(2), 8) * (text.startsWith("-") ? -1 : 1);
  if (/^[-+]?(?:0|[1-9][0-9_]*)$/.test(text)) {
    const value = Number(text.replace(/_/g, ""));
    if (Number.isFinite(value) && Number.isSafeInteger(value)) return value;
  }
  if (
    /^[-+]?(?:(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][-+]?\d+)?|\d[\d_]*\.(?:[eE][-+]?\d+)?|\d[\d_]*(?:[eE][-+]?\d+))$/.test(
      text
    )
  ) {
    const value = Number(text.replace(/_/g, ""));
    if (Number.isFinite(value)) return value;
  }
  if (text === ".inf" || text === ".Inf" || text === ".INF" || text === "+.inf") return Number.POSITIVE_INFINITY;
  if (text === "-.inf" || text === "-.Inf" || text === "-.INF") return Number.NEGATIVE_INFINITY;
  if (text === ".nan" || text === ".NaN" || text === ".NAN") return Number.NaN;
  return text;
}

function readQuotedScalar(
  text: string,
  start: number,
  line: number,
  baseCol: number
): { value: string; end: number } {
  const quote = text[start];
  const fail = (message: string, at: number): never => {
    throw new YamlSyntaxError(message, line, baseCol + at);
  };
  if (quote === "'") {
    let value = "";
    let i = start + 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "'") {
        if (text[i + 1] === "'") {
          value += "'";
          i += 2;
          continue;
        }
        return { value, end: i + 1 };
      }
      value += ch;
      i++;
    }
    throw new YamlSyntaxError("Unterminated single-quoted string", line, baseCol + start);
  }
  // Double quoted
  let value = "";
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') return { value, end: i + 1 };
    if (ch !== "\\") {
      value += ch;
      i++;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) fail("Unterminated escape sequence in double-quoted string", i);
    switch (next) {
      case "n":
        value += "\n";
        i += 2;
        break;
      case "r":
        value += "\r";
        i += 2;
        break;
      case "t":
        value += "\t";
        i += 2;
        break;
      case "b":
        value += "\b";
        i += 2;
        break;
      case "f":
        value += "\f";
        i += 2;
        break;
      case "0":
        value += "\0";
        i += 2;
        break;
      case '"':
      case "\\":
      case "/":
      case "'":
        value += next;
        i += 2;
        break;
      case "x": {
        const hex = text.slice(i + 2, i + 4);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("Invalid \\x escape sequence", i);
        value += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      case "u": {
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("Invalid \\u escape sequence", i);
        value += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        break;
      }
      case "U": {
        const hex = text.slice(i + 2, i + 10);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) fail("Invalid \\U escape sequence", i);
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) fail("Unicode code point out of range", i);
        value += String.fromCodePoint(codePoint);
        i += 10;
        break;
      }
      case "\n":
        i += 2;
        break;
      default:
        value += next;
        i += 2;
        break;
    }
  }
  throw new YamlSyntaxError("Unterminated double-quoted string", line, baseCol + start);
}

// ---------------------------------------------------------------------------
// Flow collection parser
// ---------------------------------------------------------------------------

class FlowParser {
  private readonly text: string;
  private readonly line: number;
  private readonly baseCol: number;
  private pos = 0;

  constructor(text: string, line: number, baseCol: number) {
    this.text = text;
    this.line = line;
    this.baseCol = baseCol;
  }

  private fail(message: string, at = this.pos): never {
    throw new YamlSyntaxError(message, this.line, this.baseCol + at);
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
  }

  parseComplete(): unknown {
    const value = this.parseValue();
    this.skipWhitespace();
    if (this.pos < this.text.length) {
      this.fail(`Unexpected content ${JSON.stringify(this.text.slice(this.pos))} after flow value`);
    }
    return value;
  }

  private parseValue(): unknown {
    this.skipWhitespace();
    if (this.pos >= this.text.length) this.fail("Unexpected end of flow collection; expected a value");
    const ch = this.text[this.pos];
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseObject();
    if (ch === '"' || ch === "'") return this.parseQuoted();
    const token = this.readPlain(false);
    if (token === "") this.fail(`Unexpected character ${JSON.stringify(ch)} in flow collection`);
    return parsePlainScalar(token);
  }

  private parseQuoted(): string {
    const { value, end } = readQuotedScalar(this.text, this.pos, this.line, this.baseCol);
    this.pos = end;
    return value;
  }

  private readPlain(stopOnColon: boolean): string {
    const start = this.pos;
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === "," || ch === "]" || ch === "}") break;
      if (stopOnColon && ch === ":") break;
      this.pos++;
    }
    return this.text.slice(start, this.pos).trim();
  }

  private parseArray(): unknown[] {
    const start = this.pos;
    this.pos++; // consume '['
    const items: unknown[] = [];
    this.skipWhitespace();
    if (this.text[this.pos] === "]") {
      this.pos++;
      return items;
    }
    while (true) {
      this.skipWhitespace();
      if (this.pos >= this.text.length) this.fail("Unterminated flow sequence; expected ']'", start);
      if (this.text[this.pos] === "]") {
        this.pos++;
        return items;
      }
      items.push(this.parseValue());
      this.skipWhitespace();
      const ch = this.text[this.pos];
      if (ch === ",") {
        this.pos++;
        this.skipWhitespace();
        if (this.text[this.pos] === "]") {
          this.pos++;
          return items;
        }
        continue;
      }
      if (ch === "]") {
        this.pos++;
        return items;
      }
      if (this.pos >= this.text.length) this.fail("Unterminated flow sequence; expected ']'", start);
      this.fail(`Expected ',' or ']' in flow sequence but found ${JSON.stringify(ch)}`);
    }
  }

  private parseObject(): Record<string, unknown> {
    const start = this.pos;
    this.pos++; // consume '{'
    const result: Record<string, unknown> = {};
    this.skipWhitespace();
    if (this.text[this.pos] === "}") {
      this.pos++;
      return result;
    }
    while (true) {
      this.skipWhitespace();
      if (this.pos >= this.text.length) this.fail("Unterminated flow mapping; expected '}'", start);
      if (this.text[this.pos] === "}") {
        this.pos++;
        return result;
      }
      let key: string;
      if (this.text[this.pos] === '"' || this.text[this.pos] === "'") {
        key = this.parseQuoted();
      } else {
        key = this.readPlain(true);
        if (key === "") this.fail("Expected a key in flow mapping");
      }
      this.skipWhitespace();
      if (this.text[this.pos] !== ":") {
        this.fail(`Expected ':' after flow mapping key ${JSON.stringify(key)}`);
      }
      this.pos++;
      this.skipWhitespace();
      let value: unknown;
      if (this.text[this.pos] === "," || this.text[this.pos] === "}") {
        value = null;
      } else {
        value = this.parseValue();
      }
      setOwnProperty(result, key, value);
      this.skipWhitespace();
      const ch = this.text[this.pos];
      if (ch === ",") {
        this.pos++;
        this.skipWhitespace();
        if (this.text[this.pos] === "}") {
          this.pos++;
          return result;
        }
        continue;
      }
      if (ch === "}") {
        this.pos++;
        return result;
      }
      if (this.pos >= this.text.length) this.fail("Unterminated flow mapping; expected '}'", start);
      this.fail(`Expected ',' or '}' in flow mapping but found ${JSON.stringify(ch)}`);
    }
  }
}

function parseFlowValue(text: string, line: number, col: number): unknown {
  return new FlowParser(text, line, col).parseComplete();
}

// ---------------------------------------------------------------------------
// Block parser
// ---------------------------------------------------------------------------

const BLOCK_HEADER_PATTERN = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?$/;

class YamlParser {
  private readonly rawLines: string[];
  private readonly lines: LogicalLine[];
  private pos = 0;
  private diagnostics: StructuredDiagnostic[] = [];

  constructor(source: string) {
    this.rawLines = splitLines(source);
    this.lines = scanLogicalLines(this.rawLines);
  }

  parse(): { ok: boolean; value?: unknown; diagnostics: StructuredDiagnostic[] } {
    try {
      // Skip leading document start markers and directives.
      while (this.pos < this.lines.length) {
        const text = this.lines[this.pos].text;
        if (text === "---") {
          this.pos++;
          continue;
        }
        break;
      }
      if (this.pos >= this.lines.length) {
        return { ok: true, value: null, diagnostics: this.diagnostics };
      }
      const first = this.lines[this.pos];
      const rootIndent = first.indent;
      let value: unknown;
      if (first.text === "..." || first.text === "---") {
        value = null;
      } else {
        value = this.parseBlock(rootIndent);
      }
      if (this.pos < this.lines.length) {
        const leftover = this.lines[this.pos];
        if (leftover.text === "---") {
          this.diagnostics.push(
            diagnostic("info", "Multiple YAML documents detected; only the first document is parsed.", leftover.lineNo, leftover.col)
          );
        } else if (leftover.text !== "...") {
          this.diagnostics.push(
            diagnostic("error", `Unexpected content ${JSON.stringify(leftover.text)}; check indentation.`, leftover.lineNo, leftover.col)
          );
        }
      }
      const ok = !this.diagnostics.some((entry) => entry.severity === "error");
      return { ok, ...(ok ? { value } : {}), diagnostics: this.diagnostics };
    } catch (err) {
      if (err instanceof YamlSyntaxError) {
        this.diagnostics.push(diagnostic("error", err.message, err.line, err.column));
        return { ok: false, diagnostics: this.diagnostics };
      }
      return {
        ok: false,
        diagnostics: [...this.diagnostics, diagnostic("error", err instanceof Error ? err.message : String(err), 1, 1)],
      };
    }
  }

  private raise(message: string, line: number, col: number): void {
    // Avoid duplicate diagnostics for the same location/message.
    if (this.diagnostics.some((d) => d.line === line && d.column === col && d.message === message)) return;
    this.diagnostics.push(diagnostic("error", message, line, col));
  }

  private assertIndentOk(line: LogicalLine): void {
    if (line.hasTab) {
      this.raise("Tab characters are not allowed for YAML indentation; use spaces.", line.lineNo, line.col);
    }
  }

  private isMarker(line: LogicalLine): boolean {
    return line.indent === 0 && (line.text === "---" || line.text === "...");
  }

  private parseBlock(indent: number): unknown {
    const line = this.lines[this.pos];
    if (!line) return null;
    this.assertIndentOk(line);
    if (line.text === "-" || line.text.startsWith("- ")) {
      return this.parseSequence(indent);
    }
    if (findMappingColon(line.text) >= 0) {
      return this.parseMapping(indent);
    }
    this.pos++;
    const head = this.tryParseBlockScalar(line.text, line.lineNo, line.col, indent, line.index + 1);
    if (head.applied) return head.value;
    return this.parseInlineValue(line.text, line.lineNo, line.col);
  }

  private parseInlineValue(text: string, lineNo: number, col: number): unknown {
    const trimmed = text.trim();
    if (trimmed === "") return null;
    const first = trimmed[0];
    if (first === "[" || first === "{") return parseFlowValue(trimmed, lineNo, col);
    if (first === '"' || first === "'") {
      const { value, end } = readQuotedScalar(trimmed, 0, lineNo, col);
      if (trimmed.slice(end).trim() !== "") {
        this.raise("Unexpected content after quoted scalar.", lineNo, col + end);
      }
      return value;
    }
    return parsePlainScalar(trimmed);
  }

  private tryParseBlockScalar(
    header: string,
    lineNo: number,
    col: number,
    parentIndent: number,
    rawStart: number
  ): { applied: boolean; value?: string } {
    const trimmed = header.trim();
    if (!trimmed.startsWith("|") && !trimmed.startsWith(">")) return { applied: false };
    const match = BLOCK_HEADER_PATTERN.exec(trimmed);
    if (!match) {
      this.raise(`Invalid block scalar header ${JSON.stringify(trimmed)}.`, lineNo, col);
      // Still consume any indented body to keep parsing resilient.
      this.consumeBlockScalarLines(rawStart, parentIndent, undefined);
      return { applied: true, value: "" };
    }
    const style = match[1];
    const chomp = match[2] || match[5] || "";
    const indicator = match[3] || match[4];
    const value = this.consumeBlockScalarLines(rawStart, parentIndent, {
      style: style as "|" | ">",
      chomp: chomp as "" | "+" | "-",
      indicator: indicator ? Number(indicator) : undefined,
    });
    return { applied: true, value };
  }

  private consumeBlockScalarLines(
    rawStart: number,
    parentIndent: number,
    config: { style: "|" | ">"; chomp: "" | "+" | "-"; indicator?: number } | undefined
  ): string {
    const collected: string[] = [];
    let r = rawStart;
    while (r < this.rawLines.length) {
      const raw = this.rawLines[r];
      if (raw.trim() === "") {
        collected.push(raw);
        r++;
        continue;
      }
      const leadingSpaces = /^[ ]*/.exec(raw)?.[0].length ?? 0;
      if (leadingSpaces <= parentIndent) break;
      collected.push(raw);
      r++;
    }
    // Advance logical lines past the consumed raw lines.
    while (this.pos < this.lines.length && this.lines[this.pos].index < r) this.pos++;
    if (!config) return "";

    const nonBlank = collected.filter((line) => line.trim() !== "");
    let contentIndent: number;
    if (config.indicator !== undefined) {
      contentIndent = parentIndent + config.indicator;
    } else if (nonBlank.length > 0) {
      contentIndent = Math.min(...nonBlank.map((line) => /^[ ]*/.exec(line)?.[0].length ?? 0));
    } else {
      return config.chomp === "+" && collected.length > 0 ? "\n".repeat(collected.length) : "";
    }

    const stripped = collected.map((line) =>
      line.trim() === "" ? "" : line.slice(Math.min(contentIndent, line.length))
    );
    // Remove trailing empty lines for clip/strip; keep them for keep.
    let lastNonEmpty = stripped.length - 1;
    while (lastNonEmpty >= 0 && stripped[lastNonEmpty] === "") lastNonEmpty--;
    const core = stripped.slice(0, lastNonEmpty + 1);
    const trailingEmptyCount = stripped.length - core.length;

    let body: string;
    if (config.style === "|") {
      body = core.join("\n");
    } else {
      let folded = "";
      for (let i = 0; i < core.length; i++) {
        const current = core[i];
        if (i === 0) {
          folded += current;
          continue;
        }
        const prev = core[i - 1];
        if (current === "") {
          folded += "\n";
        } else if (prev === "") {
          folded += current;
        } else if (/^\s/.test(current) || /^\s/.test(prev)) {
          folded += "\n" + current;
        } else {
          folded += " " + current;
        }
      }
      body = folded;
    }

    if (config.chomp === "-") return body;
    if (config.chomp === "+") {
      if (core.length === 0) return "\n".repeat(stripped.length);
      return body + "\n".repeat(trailingEmptyCount + 1);
    }
    // clip (default)
    if (body === "") return "";
    return body + "\n";
  }

  private parseSequence(indent: number): unknown[] {
    const items: unknown[] = [];
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos];
      if (this.isMarker(line)) break;
      if (line.indent < indent) break;
      if (line.indent > indent) {
        this.raise(`Unexpected indentation in sequence (expected ${indent} spaces, found ${line.indent}).`, line.lineNo, line.indent + 1);
        this.pos++;
        continue;
      }
      if (!(line.text === "-" || line.text.startsWith("- "))) break;
      this.assertIndentOk(line);

      const afterDash = line.text.slice(1);
      const spaceCount = /^[ ]*/.exec(afterDash)?.[0].length ?? 0;
      const itemText = afterDash.slice(spaceCount).trim();
      const itemCol = line.col + 1 + spaceCount;
      this.pos++;

      if (itemText === "") {
        if (this.pos < this.lines.length) {
          const next = this.lines[this.pos];
          if (!this.isMarker(next) && next.indent > indent) {
            items.push(this.parseBlock(next.indent));
            continue;
          }
        }
        items.push(null);
        continue;
      }

      // Block scalar directly after dash.
      if (itemText.startsWith("|") || itemText.startsWith(">")) {
        const head = this.tryParseBlockScalar(itemText, line.lineNo, itemCol, indent, line.index + 1);
        items.push(head.value ?? "");
        continue;
      }

      // Compact nested sequence: "- - a" or "- key: value" -> synthesize a line.
      if (itemText === "-" || itemText.startsWith("- ") || findMappingColon(itemText) >= 0) {
        const virtualIndent = itemCol - 1;
        const synthetic: LogicalLine = {
          index: line.index,
          lineNo: line.lineNo,
          indent: virtualIndent,
          text: itemText,
          col: itemCol,
          raw: line.raw,
          hasTab: false,
          synthetic: true,
        };
        this.lines.splice(this.pos, 0, synthetic);
        items.push(this.parseBlock(virtualIndent));
        continue;
      }

      items.push(this.parseInlineValue(itemText, line.lineNo, itemCol));
    }
    return items;
  }

  private parseMapping(indent: number): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos];
      if (this.isMarker(line)) break;
      if (line.indent < indent) break;
      if (line.indent > indent) {
        this.raise(`Unexpected indentation in mapping (expected ${indent} spaces, found ${line.indent}).`, line.lineNo, line.indent + 1);
        this.pos++;
        continue;
      }
      if (line.text === "-" || line.text.startsWith("- ")) break;
      const colon = findMappingColon(line.text);
      if (colon < 0) {
        this.raise(`Expected a mapping entry "key: value" but found ${JSON.stringify(line.text)}.`, line.lineNo, line.col);
        this.pos++;
        continue;
      }
      this.assertIndentOk(line);
      const rawKey = line.text.slice(0, colon).trim();
      const key = this.parseMappingKey(rawKey, line.lineNo, line.col);
      if (key === undefined) {
        this.pos++;
        continue;
      }
      const afterColon = line.text.slice(colon + 1);
      const spacesAfter = /^[ ]*/.exec(afterColon)?.[0].length ?? 0;
      const valueText = afterColon.slice(spacesAfter).trim();
      const valueCol = line.col + colon + 1 + spacesAfter;
      this.pos++;

      if (valueText === "") {
        const next = this.lines[this.pos];
        if (next && !this.isMarker(next) && next.indent > indent) {
          const value = this.parseBlock(next.indent);
          setOwnProperty(result, key, value);
        } else if (
          next &&
          !this.isMarker(next) &&
          next.indent === indent &&
          (next.text === "-" || next.text.startsWith("- "))
        ) {
          // Indentless sequence under a mapping key.
          setOwnProperty(result, key, this.parseSequence(indent));
        } else {
          setOwnProperty(result, key, null);
        }
        continue;
      }

      if (valueText.startsWith("|") || valueText.startsWith(">")) {
        const head = this.tryParseBlockScalar(valueText, line.lineNo, valueCol, indent, line.index + 1);
        setOwnProperty(result, key, head.value ?? "");
        continue;
      }

      const value = this.parseInlineValue(valueText, line.lineNo, valueCol);
      setOwnProperty(result, key, value);
    }
    return result;
  }

  private parseMappingKey(rawKey: string, lineNo: number, col: number): string | undefined {
    if (rawKey === "") {
      this.raise("Mapping key cannot be empty.", lineNo, col);
      return undefined;
    }
    const first = rawKey[0];
    if (first === '"' || first === "'") {
      try {
        const { value, end } = readQuotedScalar(rawKey, 0, lineNo, col);
        if (rawKey.slice(end).trim() !== "") {
          this.raise("Unexpected content after quoted mapping key.", lineNo, col + end);
        }
        return value;
      } catch (err) {
        if (err instanceof YamlSyntaxError) {
          this.raise(err.message, err.line, err.column);
          return undefined;
        }
        throw err;
      }
    }
    return rawKey;
  }
}

export interface YamlParseOutcome {
  ok: boolean;
  value?: unknown;
  diagnostics: StructuredDiagnostic[];
}

export function parseYamlText(input: string): YamlParseOutcome {
  try {
    const source = stripBom(typeof input === "string" ? input : String(input ?? ""));
    return new YamlParser(source).parse();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    let line = 1;
    let column = 1;
    if (err instanceof YamlSyntaxError) {
      line = err.line;
      column = err.column;
    }
    return { ok: false, diagnostics: [diagnostic("error", message, line, column)] };
  }
}

// ---------------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------------

export interface YamlSerializeOptions {
  indent?: number;
  compact?: boolean;
}

const YAML_RESERVED_STRINGS = new Set([
  "null",
  "Null",
  "NULL",
  "~",
  "true",
  "True",
  "TRUE",
  "false",
  "False",
  "FALSE",
  "yes",
  "Yes",
  "YES",
  "no",
  "No",
  "NO",
  "on",
  "On",
  "ON",
  "off",
  "Off",
  "OFF",
  ".inf",
  ".Inf",
  ".INF",
  "-.inf",
  ".nan",
  ".NaN",
  ".NAN",
  "---",
  "...",
]);

function yamlStringNeedsQuotes(value: string, flow: boolean): boolean {
  if (value === "") return true;
  if (YAML_RESERVED_STRINGS.has(value)) return true;
  if (/^\s|\s$/.test(value)) return true;
  if (/[\n\r\t\0-\x1f\x7f]/.test(value)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return true;
  if (value.includes(": ") || value.endsWith(":")) return true;
  if (value.includes(" #")) return true;
  if (typeof parsePlainScalar(value) !== "string") return true;
  if (flow && /[,[\]{}:]/.test(value)) return true;
  return false;
}

function yamlScalar(value: unknown, flow: boolean): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return ".nan";
    if (value === Number.POSITIVE_INFINITY) return ".inf";
    if (value === Number.NEGATIVE_INFINITY) return "-.inf";
    if (Object.is(value, -0)) return "0";
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    return yamlStringNeedsQuotes(value, flow) ? JSON.stringify(value) : value;
  }
  if (value instanceof Date) {
    const iso = value.toISOString();
    return yamlStringNeedsQuotes(iso, flow) ? JSON.stringify(iso) : iso;
  }
  throw new Error(`Unsupported value type "${typeof value}" for YAML serialization`);
}

function yamlKey(key: string, flow: boolean): string {
  if (key === "" || yamlStringNeedsQuotes(key, flow) || /[:#]/.test(key) || /\s/.test(key)) {
    return JSON.stringify(key);
  }
  return key;
}

function isEmptyContainer(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function renderYamlFlow(value: unknown, seen: Set<object>): string {
  if (value === null || value === undefined || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      throw new Error(`Unsupported value type "${typeof value}" for YAML serialization`);
    }
    return yamlScalar(value, true);
  }
  if (seen.has(value)) throw new Error("Cannot serialize circular structure to YAML");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => renderYamlFlow(item === undefined ? null : item, seen)).join(", ")}]`;
    }
    if (value instanceof Date) return yamlScalar(value, true);
    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
      return `{${entries
        .map(([key, entryValue]) => `${yamlKey(key, true)}: ${renderYamlFlow(entryValue, seen)}`)
        .join(", ")}}`;
    }
    throw new Error("Unsupported object value for YAML serialization");
  } finally {
    seen.delete(value);
  }
}

function renderYamlBlock(value: unknown, level: number, indentSize: number, seen: Set<object>): string[] {
  const pad = " ".repeat(level * indentSize);
  if (value === null || value === undefined || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      throw new Error(`Unsupported value type "${typeof value}" for YAML serialization`);
    }
    return [`${pad}${yamlScalar(value, false)}`];
  }
  if (value instanceof Date) return [`${pad}${yamlScalar(value, false)}`];
  if (seen.has(value)) throw new Error("Cannot serialize circular structure to YAML");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length === 0) return [`${pad}[]`];
      const lines: string[] = [];
      for (const rawItem of value) {
        const item = rawItem === undefined ? null : rawItem;
        if (item !== null && typeof item === "object" && !isEmptyContainer(item) && !(item instanceof Date)) {
          const nested = renderYamlBlock(item, level + 1, indentSize, seen);
          const firstNestedPad = " ".repeat((level + 1) * indentSize);
          const firstContent = nested[0].startsWith(firstNestedPad)
            ? nested[0].slice(firstNestedPad.length)
            : nested[0].trimStart();
          lines.push(`${pad}-${" ".repeat(indentSize - 1)}${firstContent}`);
          for (let i = 1; i < nested.length; i++) lines.push(nested[i]);
        } else if (Array.isArray(item) || (isPlainObject(item) && Object.keys(item).length === 0)) {
          lines.push(`${pad}- ${renderYamlFlow(item, seen)}`);
        } else {
          lines.push(`${pad}- ${yamlScalar(item, false)}`);
        }
      }
      return lines;
    }
    if (isPlainObject(value)) {
      const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined && typeof entryValue !== "function" && typeof entryValue !== "symbol");
      if (entries.length === 0) return [`${pad}{}`];
      const lines: string[] = [];
      for (const [key, entryValue] of entries) {
        const keyText = yamlKey(key, false);
        const isEmpty = entryValue === null || typeof entryValue !== "object" || entryValue instanceof Date || isEmptyContainer(entryValue);
        if (isEmpty) {
          if (Array.isArray(entryValue) || isPlainObject(entryValue)) {
            lines.push(`${pad}${keyText}: ${renderYamlFlow(entryValue, seen)}`);
          } else {
            lines.push(`${pad}${keyText}: ${yamlScalar(entryValue, false)}`);
          }
        } else {
          lines.push(`${pad}${keyText}:`);
          const nested = renderYamlBlock(entryValue, level + 1, indentSize, seen);
          lines.push(...nested);
        }
      }
      return lines;
    }
    throw new Error("Unsupported object value for YAML serialization");
  } finally {
    seen.delete(value);
  }
}

export function serializeYaml(value: unknown, options: YamlSerializeOptions = {}): string {
  const indent = Math.max(2, normalizeIndent(options.indent, 2));
  if (options.compact === true) {
    const flow = renderYamlFlow(value, new Set<object>());
    return flow;
  }
  const lines = renderYamlBlock(value, 0, indent, new Set<object>());
  return `${lines.join("\n")}\n`;
}
