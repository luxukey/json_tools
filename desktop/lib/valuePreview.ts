export interface ValuePreview {
  kind: "base64" | "url" | "jwt" | "unicode" | "timestamp" | "color" | "dataImage" | "text";
  label: string;
  rendered: string;
  details?: Record<string, string>;
  warning?: string;
  truncated?: boolean;
}

export const MAX_PREVIEW_IMAGE_BYTES = 512 * 1024;
export const JWT_WARNING = "签名未验证 (Signature not verified)";

const MAX_TEXT_RENDER_CHARS = 4096;
const MAX_JWT_RENDER_CHARS = 1000;
const MIN_BASE64_LENGTH = 12;
const MIN_LAYOUT_TS_MS = Date.UTC(2000, 0, 1);
const MAX_LAYOUT_TS_MS = Date.UTC(2100, 0, 1);

const FALLBACK_TRUNCATION_SUFFIX = "…";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bytesFromBinary(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function isPrintableText(text: string): boolean {
  if (text.length === 0) return false;
  let count = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    count++;
    if (ch === "\n" || ch === "\r" || ch === "\t") continue;
    if (code < 0x20 || code === 0x7f) return false;
    if (code >= 0x80 && code < 0xa0) return false;
    if (code === 0xfffd) return false;
  }
  return count > 0;
}

function normalizeBase64(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return undefined;
  if (trimmed.includes("=")) {
    if (trimmed.length % 4 !== 0) return undefined;
    return trimmed;
  }
  const remainder = trimmed.length % 4;
  if (remainder === 1) return undefined;
  return remainder === 0 ? trimmed : trimmed + "=".repeat(4 - remainder);
}

function decodeBase64Binary(normalized: string): string | undefined {
  try {
    return atob(normalized);
  } catch {
    return undefined;
  }
}

function base64UrlToText(segment: string): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
  let base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = base64.length % 4;
  if (remainder === 1) return undefined;
  if (remainder !== 0) base64 += "=".repeat(4 - remainder);
  const binary = decodeBase64Binary(base64);
  if (binary === undefined) return undefined;
  return decodeUtf8(bytesFromBinary(binary)) ?? binary;
}

interface ImageDataInfo {
  mime: string;
  bytes: number;
  payload: string;
  validBase64: boolean;
}

function parseImageDataUri(uri: string): ImageDataInfo | undefined {
  if (typeof uri !== "string") return undefined;
  const match = /^data:(image\/[a-z0-9][a-z0-9.+-]*);base64,([\s\S]*)$/i.exec(uri.trim());
  if (!match) return undefined;
  const mime = match[1].toLowerCase();
  const payload = match[2].replace(/\s+/g, "");
  if (payload.length === 0) {
    return { mime, bytes: 0, payload, validBase64: false };
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
    return { mime, bytes: -1, payload, validBase64: false };
  }
  if (payload.length % 4 === 1) {
    return { mime, bytes: -1, payload, validBase64: false };
  }
  if (payload.includes("=") && payload.length % 4 !== 0) {
    return { mime, bytes: -1, payload, validBase64: false };
  }
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
  return { mime, bytes, payload, validBase64: true };
}

function detectDataImage(value: string): ValuePreview | undefined {
  if (!/^\s*data:image\//i.test(value)) return undefined;
  const trimmed = value.trim();
  const info = parseImageDataUri(trimmed);
  if (!info) return undefined;

  if (!info.validBase64) {
    return {
      kind: "dataImage",
      label: "Data Image",
      rendered: "",
      details: { mime: info.mime, bytes: String(Math.max(0, info.bytes)) },
      warning: "Invalid base64 image data URI",
    };
  }

  if (info.bytes > MAX_PREVIEW_IMAGE_BYTES) {
    return {
      kind: "dataImage",
      label: "Data Image",
      rendered: "",
      details: {
        mime: info.mime,
        bytes: String(info.bytes),
        limit: String(MAX_PREVIEW_IMAGE_BYTES),
      },
      warning: `Image data exceeds the ${MAX_PREVIEW_IMAGE_BYTES}-byte preview limit`,
      truncated: true,
    };
  }

  const normalized = normalizeBase64(info.payload);
  if (!normalized || decodeBase64Binary(normalized) === undefined) {
    return {
      kind: "dataImage",
      label: "Data Image",
      rendered: "",
      details: { mime: info.mime, bytes: String(Math.max(0, info.bytes)) },
      warning: "Invalid base64 image data URI",
    };
  }

  return {
    kind: "dataImage",
    label: "Data Image",
    rendered: trimmed,
    details: { mime: info.mime, bytes: String(info.bytes) },
  };
}

/** Allow only http(s) URLs and base64 data:image URIs within the preview size cap. */
export function isSafeImageDataUri(uri: string): boolean {
  if (typeof uri !== "string") return false;
  const trimmed = uri.trim();
  if (!trimmed) return false;

  if (/^data:/i.test(trimmed)) {
    const info = parseImageDataUri(trimmed);
    if (!info || !info.validBase64 || info.bytes <= 0 || info.bytes > MAX_PREVIEW_IMAGE_BYTES) {
      return false;
    }
    // SVG can embed scripts and external resources; do not treat it as a safe renderable image.
    if (info.mime === "image/svg+xml") return false;
    const normalized = normalizeBase64(info.payload);
    return !!normalized && decodeBase64Binary(normalized) !== undefined;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function detectJwt(value: string): ValuePreview | undefined {
  const trimmed = value.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3) return undefined;
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (headerSegment.length < 4 || payloadSegment.length < 2) return undefined;
  if (signatureSegment.length > 0 && !/^[A-Za-z0-9_-]+$/.test(signatureSegment)) return undefined;

  const headerText = base64UrlToText(headerSegment);
  const payloadText = base64UrlToText(payloadSegment);
  if (!headerText || !payloadText) return undefined;

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(headerText);
    payload = JSON.parse(payloadText);
  } catch {
    return undefined;
  }
  if (!isRecord(header) || !isRecord(payload)) return undefined;
  if (typeof header.alg !== "string" && typeof header.typ !== "string") return undefined;

  const alg = typeof header.alg === "string" ? header.alg : "none";
  let rendered = `${alg} · ${JSON.stringify(payload)}`;
  let truncated = false;
  if (rendered.length > MAX_JWT_RENDER_CHARS) {
    rendered = rendered.slice(0, MAX_JWT_RENDER_CHARS) + FALLBACK_TRUNCATION_SUFFIX;
    truncated = true;
  }

  const preview: ValuePreview = {
    kind: "jwt",
    label: "JWT",
    rendered,
    details: {
      alg,
      header: JSON.stringify(header),
      payload: JSON.stringify(payload),
      signatureLength: String(signatureSegment.length),
    },
    warning: JWT_WARNING,
  };
  if (truncated) preview.truncated = true;
  return preview;
}

function detectUrl(value: string): ValuePreview | undefined {
  const trimmed = value.trim();
  if (trimmed.length < 8) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (!url.protocol || url.protocol === "data:" || url.protocol === "javascript:") return undefined;

  const details: Record<string, string> = {};
  url.searchParams.forEach((paramValue, key) => {
    details[key] = Object.prototype.hasOwnProperty.call(details, key)
      ? `${details[key]}, ${paramValue}`
      : paramValue;
  });

  return { kind: "url", label: "URL", rendered: trimmed, details };
}

function detectBase64(value: string, skip: boolean): ValuePreview | undefined {
  if (skip) return undefined;
  const trimmed = value.trim();
  if (trimmed.length < MIN_BASE64_LENGTH) return undefined;
  if (trimmed.startsWith("data:")) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return undefined;

  const normalized = normalizeBase64(trimmed);
  if (!normalized) return undefined;
  const binary = decodeBase64Binary(normalized);
  if (binary === undefined) return undefined;
  const bytes = bytesFromBinary(binary);
  if (bytes.length < 4) return undefined;

  const decoded = decodeUtf8(bytes);
  if (decoded === undefined || !isPrintableText(decoded)) return undefined;
  if (decoded.length < 3) return undefined;

  let rendered = decoded;
  let truncated = false;
  if (decoded.length > MAX_TEXT_RENDER_CHARS) {
    rendered = decoded.slice(0, MAX_TEXT_RENDER_CHARS) + FALLBACK_TRUNCATION_SUFFIX;
    truncated = true;
  }

  const preview: ValuePreview = {
    kind: "base64",
    label: "Base64",
    rendered,
    details: { bytes: String(bytes.length), chars: String(decoded.length) },
  };
  if (truncated) preview.truncated = true;
  return preview;
}

function detectUnicode(value: string): ValuePreview | undefined {
  let escapes = 0;
  let decoded = value.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) => {
    escapes++;
    return String.fromCharCode(parseInt(hex, 16));
  });
  // Also support ES6 code point escapes such as \u{1F600}.
  decoded = decoded.replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (match, hex: string) => {
    const codePoint = parseInt(hex, 16);
    if (!Number.isFinite(codePoint) || codePoint > 0x10ffff) return match;
    escapes++;
    return String.fromCodePoint(codePoint);
  });
  if (escapes === 0 || decoded === value) return undefined;

  let rendered = decoded;
  let truncated = false;
  if (decoded.length > MAX_TEXT_RENDER_CHARS) {
    rendered = decoded.slice(0, MAX_TEXT_RENDER_CHARS) + FALLBACK_TRUNCATION_SUFFIX;
    truncated = true;
  }
  const preview: ValuePreview = {
    kind: "unicode",
    label: "Unicode",
    rendered,
    details: { escapes: String(escapes) },
  };
  if (truncated) preview.truncated = true;
  return preview;
}

function detectTimestamp(value: string): ValuePreview | undefined {
  const trimmed = value.trim();
  if (!/^\d{10}$/.test(trimmed) && !/^\d{13}$/.test(trimmed)) return undefined;
  const isMilliseconds = trimmed.length === 13;
  const unix = Number(trimmed);
  if (!Number.isFinite(unix)) return undefined;
  const ms = isMilliseconds ? unix : unix * 1000;
  if (ms < MIN_LAYOUT_TS_MS || ms >= MAX_LAYOUT_TS_MS) return undefined;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return undefined;
  const iso = date.toISOString();
  return {
    kind: "timestamp",
    label: "Timestamp",
    rendered: iso,
    details: {
      unit: isMilliseconds ? "milliseconds" : "seconds",
      unix: trimmed,
      iso,
    },
  };
}

interface ParsedColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function splitFunctionArgs(content: string): { channels: string[]; alpha?: string } | undefined {
  const slashParts = content.split("/");
  if (slashParts.length > 2) return undefined;
  const alpha = slashParts.length === 2 ? slashParts[1].trim() : undefined;
  if (slashParts.length === 2 && alpha === "") return undefined;
  const main = slashParts[0].trim();
  if (!main) return undefined;

  if (main.includes(",")) {
    const parts = main.split(",").map((part) => part.trim());
    if (parts.length === 4 && alpha === undefined) {
      return { channels: parts.slice(0, 3), alpha: parts[3] };
    }
    if (parts.length !== 3 || parts.some((part) => part === "")) return undefined;
    return { channels: parts, alpha };
  }

  const parts = main.split(/\s+/).filter(Boolean);
  if (parts.length !== 3) return undefined;
  return { channels: parts, alpha };
}

function parseAlpha(raw: string | undefined): number | undefined {
  if (raw === undefined) return 1;
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const percent = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
    return percent / 100;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 1) return undefined;
  return value;
}

function parseRgbChannel(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const percent = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
    return (percent / 100) * 255;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 255) return undefined;
  return value;
}

function parseHue(raw: string): number | undefined {
  const match = /^(-?\d+(?:\.\d+)?)(deg|grad|rad|turn)?$/i.exec(raw.trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  switch ((match[2] ?? "deg").toLowerCase()) {
    case "grad":
      return value * 0.9;
    case "rad":
      return (value * 180) / Math.PI;
    case "turn":
      return value * 360;
    default:
      return value;
  }
}

function parsePercent(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed.endsWith("%")) return undefined;
  const value = Number(trimmed.slice(0, -1));
  if (!Number.isFinite(value) || value < 0 || value > 100) return undefined;
  return value;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = s / 100;
  const light = l / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)];
}

function parseColor(value: string): ParsedColor | undefined {
  const text = value.trim();
  if (!text) return undefined;

  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(text);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) {
      const r = parseInt(digits[0] + digits[0], 16);
      const g = parseInt(digits[1] + digits[1], 16);
      const b = parseInt(digits[2] + digits[2], 16);
      const a = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(digits.slice(0, 2), 16);
    const g = parseInt(digits.slice(2, 4), 16);
    const b = parseInt(digits.slice(4, 6), 16);
    const a = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const rgbMatch = /^rgba?\(([^()]*)\)$/i.exec(text);
  if (rgbMatch) {
    const args = splitFunctionArgs(rgbMatch[1]);
    if (!args) return undefined;
    const channels = args.channels.map(parseRgbChannel);
    if (channels.some((channel) => channel === undefined)) return undefined;
    const a = parseAlpha(args.alpha);
    if (a === undefined) return undefined;
    return {
      r: clampByte(channels[0]!),
      g: clampByte(channels[1]!),
      b: clampByte(channels[2]!),
      a,
    };
  }

  const hslMatch = /^hsla?\(([^()]*)\)$/i.exec(text);
  if (hslMatch) {
    const args = splitFunctionArgs(hslMatch[1]);
    if (!args) return undefined;
    const h = parseHue(args.channels[0]);
    const s = parsePercent(args.channels[1]);
    const l = parsePercent(args.channels[2]);
    if (h === undefined || s === undefined || l === undefined) return undefined;
    const a = parseAlpha(args.alpha);
    if (a === undefined) return undefined;
    const [r, g, b] = hslToRgb(h, s, l);
    return { r, g, b, a };
  }

  return undefined;
}

function detectColor(value: string): ValuePreview | undefined {
  const color = parseColor(value);
  if (!color) return undefined;
  const r = clampByte(color.r);
  const g = clampByte(color.g);
  const b = clampByte(color.b);
  const a = Math.max(0, Math.min(1, color.a));
  const alphaByte = Math.round(a * 255);
  const hex2 = (byte: number) => byte.toString(16).padStart(2, "0");
  const hex = `#${hex2(r)}${hex2(g)}${hex2(b)}${alphaByte < 255 ? hex2(alphaByte) : ""}`;
  const alphaText = String(Number(a.toFixed(3)));
  const rgb = `rgb(${r}, ${g}, ${b})`;
  const rgba = `rgba(${r}, ${g}, ${b}, ${alphaText})`;
  return {
    kind: "color",
    label: "Color",
    rendered: hex,
    details: {
      hex,
      swatch: hex,
      rgb,
      rgba,
      alpha: alphaText,
    },
  };
}

/** Inspect a string value and return all applicable local previews. */
export function inspectValue(value: string): ValuePreview[] {
  if (typeof value !== "string") return [];
  if (value.trim().length === 0) return [];

  const previews: ValuePreview[] = [];

  const dataImage = detectDataImage(value);
  if (dataImage) previews.push(dataImage);

  const jwt = detectJwt(value);
  if (jwt) previews.push(jwt);

  const url = detectUrl(value);
  if (url) previews.push(url);

  const base64 = detectBase64(value, !!dataImage || !!jwt);
  if (base64) previews.push(base64);

  const unicode = detectUnicode(value);
  if (unicode) previews.push(unicode);

  const timestamp = detectTimestamp(value);
  if (timestamp) previews.push(timestamp);

  const color = detectColor(value);
  if (color) previews.push(color);

  return previews;
}
