export interface ExtractedPreviewToken {
  /** Raw token text, including quotes when the token is a quoted literal. */
  raw: string;
  /** Decoded token value used for preview detection. */
  value: string;
  /** 1-based inclusive start column within the line. */
  startColumn: number;
  /** 1-based exclusive end column within the line. */
  endColumn: number;
  quoted: boolean;
}

export interface DecodedPreviewToken {
  raw: string;
  value: string;
  quoted: boolean;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Decode backslash-u escape sequences without evaluating any code. */
export function decodeUnicodeEscapes(input: string): string {
  return input.replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})/g, (match, braced: string | undefined, fixed: string | undefined) => {
    const hex = braced ?? fixed;
    if (!hex) return match;
    const codePoint = parseInt(hex, 16);
    if (!Number.isFinite(codePoint) || codePoint > 0x10ffff) return match;
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return match;
    }
  });
}

/** Tolerant string-literal unescape (handles common JS/JSON escapes without eval). */
export function unescapeStringLiteral(content: string, quote: '"' | "'" = '"'): string {
  let out = "";
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = content[i + 1];
    if (next === undefined) {
      out += "\\";
      break;
    }
    i++;
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "v":
        out += "\v";
        break;
      case "0":
        out += "\0";
        break;
      case "x": {
        const hex = content.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else {
          out += "x";
        }
        break;
      }
      case "u": {
        if (content[i + 1] === "{") {
          const close = content.indexOf("}", i + 2);
          if (close !== -1) {
            const hex = content.slice(i + 2, close);
            if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
              const codePoint = parseInt(hex, 16);
              if (codePoint <= 0x10ffff) {
                out += String.fromCodePoint(codePoint);
                i = close;
                break;
              }
            }
          }
          out += "u";
          break;
        }
        const hex = content.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          const code = parseInt(hex, 16);
          const lowHex = content.slice(i + 5, i + 11);
          if (isHighSurrogate(code) && lowHex.startsWith("\\u") && /^\\u[0-9a-fA-F]{4}$/.test(lowHex)) {
            const low = parseInt(lowHex.slice(2), 16);
            if (isLowSurrogate(low)) {
              out += String.fromCharCode(code, low);
              i += 10;
              break;
            }
          }
          out += String.fromCharCode(code);
          i += 4;
        } else {
          out += "u";
        }
        break;
      }
      case "\n":
        break; // line continuation
      case "\r":
        if (content[i + 1] === "\n") i++;
        break;
      default:
        // Covers escaped quotes, backslash, slash and unknown escapes (\X -> X).
        out += next === quote ? quote : next;
        break;
    }
  }
  return out;
}

/** Decode a quoted string literal (single or double quoted). Returns undefined when not quoted. */
export function decodeQuotedLiteral(raw: string): string | undefined {
  if (raw.length < 2) return undefined;
  const quote = raw[0];
  if ((quote !== '"' && quote !== "'") || raw[raw.length - 1] !== quote) return undefined;
  if (quote === '"') {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "string") return parsed;
    } catch {
      // tolerate invalid JSON escapes such as \'
    }
  }
  return unescapeStringLiteral(raw.slice(1, -1), quote);
}

/**
 * Turn a raw token from source text into the value used by preview detectors.
 * Quoted literals are decoded like JS/JSON strings; bare tokens decode \uXXXX escapes.
 */
export function decodePreviewToken(rawToken: string, quoted?: boolean): DecodedPreviewToken {
  const first = rawToken[0];
  const last = rawToken[rawToken.length - 1];
  const hasMatchingQuotes =
    rawToken.length >= 2 && (first === '"' || first === "'") && last === first;
  const isQuoted = quoted ?? hasMatchingQuotes;
  if (isQuoted && hasMatchingQuotes) {
    const decoded = decodeQuotedLiteral(rawToken);
    if (decoded !== undefined) {
      return { raw: rawToken, value: decoded, quoted: true };
    }
  }
  return { raw: rawToken, value: decodeUnicodeEscapes(rawToken), quoted: false };
}

const GENERIC_DELIMITERS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  "\f",
  "\v",
  '"',
  "'",
  "`",
  ",",
  ";",
  "(",
  ")",
  "{",
  "}",
  "[",
  "]",
  "<",
  ">",
  "|",
  "，",
  "。",
  "；",
  "：",
  "、",
  "！",
  "？",
  "（",
  "）",
  "【",
  "】",
  "「",
  "」",
  "《",
  "》",
  "“",
  "”",
  "‘",
  "’",
]);

const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?"]);

function isGenericTokenChar(ch: string): boolean {
  return !GENERIC_DELIMITERS.has(ch);
}

interface StringSpan {
  start: number;
  end: number;
  closed: boolean;
}

function findStringSpans(line: string): StringSpan[] {
  const spans: StringSpan[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch !== '"' && ch !== "'") {
      i++;
      continue;
    }
    const start = i;
    let j = i + 1;
    let closed = false;
    while (j < line.length) {
      if (line[j] === "\\") {
        j += 2;
        continue;
      }
      if (line[j] === ch) {
        closed = true;
        break;
      }
      j++;
    }
    const end = closed ? j + 1 : line.length;
    spans.push({ start, end, closed });
    i = closed ? end : line.length;
  }
  return spans;
}

function findTokenInLine(line: string, offset: number): ExtractedPreviewToken | null {
  // Quoted literals have priority so punctuation inside strings stays intact.
  for (const span of findStringSpans(line)) {
    const inside = span.closed ? offset >= span.start && offset < span.end : offset >= span.start && offset <= span.end;
    if (!inside) continue;
    const raw = line.slice(span.start, span.end);
    if (!raw) continue;
    const decoded = decodePreviewToken(raw, true);
    return {
      raw,
      value: decoded.value,
      startColumn: span.start + 1,
      endColumn: span.end + 1,
      quoted: true,
    };
  }

  // Bare image data URIs contain a comma; match them as one token.
  const dataUriRe = /data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
  for (const match of line.matchAll(dataUriRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset >= start && offset < end) {
      return {
        raw: match[0],
        value: match[0],
        startColumn: start + 1,
        endColumn: end + 1,
        quoted: false,
      };
    }
  }

  // CSS color functions may contain spaces and commas: hsl(210, 50%, 40%).
  const colorFnRe = /\b(?:rgba?|hsla?)\([^()\n]{1,96}\)/gi;
  for (const match of line.matchAll(colorFnRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset >= start && offset < end) {
      return {
        raw: match[0],
        value: match[0],
        startColumn: start + 1,
        endColumn: end + 1,
        quoted: false,
      };
    }
  }

  if (offset < 0 || offset >= line.length || !isGenericTokenChar(line[offset])) return null;
  let start = offset;
  let end = offset + 1;
  while (start > 0 && isGenericTokenChar(line[start - 1])) start--;
  while (end < line.length && isGenericTokenChar(line[end])) end++;
  while (end > start && TRAILING_PUNCTUATION.has(line[end - 1])) end--;
  if (end <= start) return null;
  // Strip a leading `key=` assignment prefix so `url=https://...` or `msg=\u4e2d\u6587`
  // previews the value. Query parameters inside the token are not affected.
  const rawCandidate = line.slice(start, end);
  const assignmentMatch = /^[A-Za-z_$][\w$.-]*=([^=][\s\S]*)$/.exec(rawCandidate);
  if (assignmentMatch && assignmentMatch[1]) {
    start += rawCandidate.length - assignmentMatch[1].length;
  }
  // Cursor was on a trailing punctuation character that was trimmed away.
  if (offset >= end) return null;
  const raw = line.slice(start, end);
  return {
    raw,
    value: decodeUnicodeEscapes(raw),
    startColumn: start + 1,
    endColumn: end + 1,
    quoted: false,
  };
}

/**
 * Extract the token/string literal at a Monaco-style position (1-based column).
 * Works on plain lines without requiring parsed JSON.
 */
export function extractPreviewToken(line: string, column: number): ExtractedPreviewToken | null {
  if (typeof line !== "string" || line.length === 0) return null;
  if (!Number.isFinite(column)) return null;
  const rawColumn = Math.floor(column);
  const offset = Math.min(Math.max(rawColumn - 1, 0), line.length - 1);
  return findTokenInLine(line, offset);
}
