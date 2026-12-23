import { h } from "@/lib/table/tag";
import type { Previewer } from "./types";
import { genTable } from "./utils";

export interface ParsedPreviewColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  silver: "#c0c0c0",
  gray: "#808080",
  grey: "#808080",
  white: "#ffffff",
  maroon: "#800000",
  red: "#ff0000",
  purple: "#800080",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  green: "#008000",
  lime: "#00ff00",
  olive: "#808000",
  yellow: "#ffff00",
  navy: "#000080",
  blue: "#0000ff",
  teal: "#008080",
  aqua: "#00ffff",
  cyan: "#00ffff",
  orange: "#ffa500",
  orangered: "#ff4500",
  tomato: "#ff6347",
  crimson: "#dc143c",
  coral: "#ff7f50",
  gold: "#ffd700",
  khaki: "#f0e68c",
  brown: "#a52a2a",
  chocolate: "#d2691e",
  pink: "#ffc0cb",
  hotpink: "#ff69b4",
  violet: "#ee82ee",
  indigo: "#4b0082",
  rebeccapurple: "#663399",
  slateblue: "#6a5acd",
  steelblue: "#4682b4",
  skyblue: "#87ceeb",
  royalblue: "#4169e1",
  dodgerblue: "#1e90ff",
  turquoise: "#40e0d0",
  seagreen: "#2e8b57",
  forestgreen: "#228b22",
  limegreen: "#32cd32",
  beige: "#f5f5dc",
  ivory: "#fffff0",
  lavender: "#e6e6fa",
  transparent: "#00000000",
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundAlpha(alpha: number): number {
  return Math.round(clamp(alpha, 0, 1) * 100) / 100;
}

function hexToDec(hex: string): number {
  return parseInt(hex, 16);
}

function decToHex(dec: number): string {
  const hex = Math.round(dec).toString(16);
  return hex.length === 1 ? "0" + hex : hex;
}

function parseHexColor(value: string): ParsedPreviewColor | undefined {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(value);
  if (!match) return undefined;
  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("");
  }
  let a = 1;
  if (hex.length === 8) {
    a = hexToDec(hex.slice(6, 8)) / 255;
    hex = hex.slice(0, 6);
  }
  return {
    r: hexToDec(hex.slice(0, 2)),
    g: hexToDec(hex.slice(2, 4)),
    b: hexToDec(hex.slice(4, 6)),
    a: roundAlpha(a),
  };
}

function parseAlphaToken(token: string): number | undefined {
  const trimmed = token.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(trimmed)) {
    return clamp(parseFloat(trimmed) / 100, 0, 1);
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return clamp(parseFloat(trimmed), 0, 1);
  }
  return undefined;
}

function parseRgbChannel(token: string): number | undefined {
  const trimmed = token.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(trimmed)) {
    return clamp((parseFloat(trimmed) / 100) * 255, 0, 255);
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return clamp(parseFloat(trimmed), 0, 255);
  }
  return undefined;
}

function parseHue(token: string): number | undefined {
  const trimmed = token.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(trimmed);
  if (!match) return undefined;
  const value = parseFloat(match[1]);
  switch (match[2]) {
    case "rad":
      return (value * 180) / Math.PI;
    case "grad":
      return value * 0.9;
    case "turn":
      return value * 360;
    default:
      return value;
  }
}

function parsePercent(token: string): number | undefined {
  const trimmed = token.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(trimmed)) return undefined;
  return parseFloat(trimmed);
}

/**
 * Split a CSS function argument list into its color components and optional alpha.
 * Supports legacy comma syntax and modern space/slash syntax.
 */
function splitFunctionArgs(inner: string): { channels: string[]; alpha?: string } | undefined {
  const text = inner.trim();
  if (!text) return undefined;
  if (text.includes(",")) {
    const parts = text.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    if (parts.some((part) => part.length === 0 || /\s/.test(part))) return undefined;
    return { channels: parts.slice(0, 3), alpha: parts[3] };
  }
  const slashParts = text.split("/");
  if (slashParts.length > 2) return undefined;
  const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
  if (channels.length !== 3) return undefined;
  const alpha = slashParts.length === 2 ? slashParts[1].trim() : undefined;
  if (slashParts.length === 2 && (!alpha || /\s/.test(alpha!) || alpha!.includes("/"))) return undefined;
  return { channels, alpha };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;
  if (sat === 0) {
    const v = Math.round(light * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const hk = hue / 360;
  return {
    r: Math.round(hue2rgb(p, q, hk + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hk) * 255),
    b: Math.round(hue2rgb(p, q, hk - 1 / 3) * 255),
  };
}

/** Parse hex, rgb/rgba and hsl/hsla colors (legacy and modern CSS syntax) plus common color names. */
export function parsePreviewColor(value: string): ParsedPreviewColor | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith("#")) return parseHexColor(trimmed);

  const named = NAMED_COLORS[trimmed.toLowerCase()];
  if (named) return parseHexColor(named);

  const fnMatch = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(trimmed);
  if (!fnMatch) return undefined;
  const fn = fnMatch[1].toLowerCase();
  const args = splitFunctionArgs(fnMatch[2]);
  if (!args) return undefined;
  let alpha = 1;
  if (args.alpha !== undefined) {
    const parsed = parseAlphaToken(args.alpha);
    if (parsed === undefined) return undefined;
    alpha = parsed;
  }

  if (fn === "rgb" || fn === "rgba") {
    const channels = args.channels.map(parseRgbChannel);
    if (channels.some((channel) => channel === undefined)) return undefined;
    return {
      r: Math.round(channels[0]!),
      g: Math.round(channels[1]!),
      b: Math.round(channels[2]!),
      a: roundAlpha(alpha),
    };
  }

  const hue = parseHue(args.channels[0]);
  const saturation = parsePercent(args.channels[1]);
  const lightness = parsePercent(args.channels[2]);
  if (hue === undefined || saturation === undefined || lightness === undefined) return undefined;
  const rgb = hslToRgb(hue, saturation, lightness);
  return { ...rgb, a: roundAlpha(alpha) };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export interface FormattedPreviewColor {
  hex: string;
  rgb: string;
  hsl: string;
}

export function formatPreviewColor(color: ParsedPreviewColor): FormattedPreviewColor {
  const { r, g, b, a } = color;
  const baseHex = `#${decToHex(r)}${decToHex(g)}${decToHex(b)}`;
  const hex = a < 1 ? `${baseHex}${decToHex(a * 255)}` : baseHex;
  const rgb = a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
  const hsl = rgbToHsl(r, g, b);
  const hslText = a < 1 ? `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${a})` : `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;
  return { hex, rgb, hsl: hslText };
}

export const colorPreviewer: Previewer = {
  detector: (value) => parsePreviewColor(value) !== undefined,
  generator: (value) => {
    const parsed = parsePreviewColor(value);
    if (!parsed) return "";
    const { hex, rgb, hsl } = formatPreviewColor(parsed);
    return [
      h("span", "　".repeat(16)).style(`background-color:${hex};`).toString(),
      genTable({
        HEX: hex,
        RGB: rgb,
        HSL: hsl,
      }),
    ];
  },
};
