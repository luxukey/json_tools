import type { Previewer } from "./types";
import { decodeUnicodeEscapes } from "./token";

const UNICODE_ESCAPE_RE = /\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,6}\}/;

export const unicodePreviewer: Previewer = {
  detector: (value, rawValue) => {
    const source = typeof rawValue === "string" ? rawValue : value;
    if (typeof source !== "string" || !UNICODE_ESCAPE_RE.test(source)) return false;
    return decodeUnicodeEscapes(source) !== source;
  },
  generator: (value, rawValue) => {
    if (typeof rawValue === "string" && typeof value === "string" && value !== rawValue) {
      return value;
    }
    return decodeUnicodeEscapes(typeof value === "string" ? value : "");
  },
};
