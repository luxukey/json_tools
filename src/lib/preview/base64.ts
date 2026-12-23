import { t } from "@/stores/editorStore";
import type { Previewer } from "./types";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64ToBytes(normalized: string): Uint8Array | undefined {
  const unpadded = normalized.replace(/=+$/, "");
  if (unpadded.length === 0) return undefined;
  if (unpadded.length % 4 === 1) return undefined;
  if (normalized.length !== unpadded.length && normalized.length % 4 !== 0) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return undefined;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < unpadded.length; i++) {
    const index = BASE64_CHARS.indexOf(unpadded[i]);
    if (index === -1) return undefined;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function decodeUtf8Strict(bytes: Uint8Array): string | undefined {
  if (typeof TextDecoder !== "undefined") {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }
  // Minimal strict UTF-8 decoder fallback for runtimes without TextDecoder.
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length) return undefined;
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return undefined;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= bytes.length) return undefined;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return undefined;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return undefined;
      out += String.fromCharCode(cp);
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= bytes.length) return undefined;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return undefined;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return undefined;
      out += String.fromCodePoint(cp);
      i += 4;
    } else {
      return undefined;
    }
  }
  return out;
}

function isPrintableText(text: string): boolean {
  if (text.length === 0) return false;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0xfffd) return false;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
    if (code === 0x7f) return false;
    if (code >= 0x80 && code <= 0x9f) return false;
  }
  return true;
}

/** Decode base64/base64url text if it decodes to valid printable UTF-8 text. */
export function decodePreviewBase64(value: string): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return undefined;
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return undefined;
  const paddingNeeded = (4 - (normalized.replace(/=+$/, "").length % 4)) % 4;
  const padded = normalized.includes("=") ? normalized : normalized + "=".repeat(paddingNeeded);
  const bytes = base64ToBytes(padded);
  if (!bytes) return undefined;
  const text = decodeUtf8Strict(bytes);
  if (text === undefined) return undefined;
  if (!isPrintableText(text)) return undefined;
  // Character distribution heuristic retained to avoid previewing ordinary words.
  const upperCaseProb = (value.match(/[A-Z]/g) || []).length / value.length;
  const lowerCaseProb = (value.match(/[a-z]/g) || []).length / value.length;
  const numberProb = (value.match(/[0-9]/g) || []).length / value.length;
  if (upperCaseProb < 0.1 && lowerCaseProb < 0.1 && numberProb < 0.04) return undefined;
  return text;
}

/** Decode a base64url segment (without padding) into UTF-8 text. */
export function decodeBase64UrlText(segment: string): string | undefined {
  if (typeof segment !== "string") return undefined;
  if (!/^[A-Za-z0-9_-]*$/.test(segment)) return undefined;
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const unpaddedLength = normalized.length;
  if (unpaddedLength === 0 || unpaddedLength % 4 === 1) return undefined;
  const padded = normalized + "=".repeat((4 - (unpaddedLength % 4)) % 4);
  const bytes = base64ToBytes(padded);
  if (!bytes) return undefined;
  return decodeUtf8Strict(bytes);
}

export const base64Previewer: Previewer = {
  detector: (str) => decodePreviewBase64(str) !== undefined,
  generator: (value) => {
    const decoded = decodePreviewBase64(value);
    if (decoded === undefined) return "";
    return [`**Base64 ${t("Preview.Decoded")}**`, decoded];
  },
};
