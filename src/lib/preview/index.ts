import { base64Previewer } from "./base64";
import { colorPreviewer } from "./color";
import { datePreviewer } from "./date";
import { imagePreviewer } from "./image";
import { jwtPreviewer } from "./jwt";
import { decodePreviewToken, extractPreviewToken, type ExtractedPreviewToken } from "./token";
import type { Previewer } from "./types";
import { unicodePreviewer } from "./unicode";
import { uriPreviewer } from "./uri";
import { urlPreviewer } from "./url";

export type { Previewer } from "./types";
export type { ExtractedPreviewToken } from "./token";

// Note: The order here is important as it determines the detection priority
export const previewers: Previewer[] = [
  imagePreviewer,
  urlPreviewer,
  datePreviewer,
  colorPreviewer,
  base64Previewer,
  uriPreviewer,
  jwtPreviewer,
  unicodePreviewer,
];

export type PreviewOutput = string | string[];

// This function will replace the old guessPreviewType and genPreviewHTML
export async function generatePreview(value: string, rawValue?: string): Promise<PreviewOutput | null> {
  for (const p of previewers) {
    let detected = false;
    try {
      detected = await p.detector(value, rawValue);
    } catch {
      detected = false;
    }
    if (!detected) continue;
    try {
      return await p.generator(value, rawValue);
    } catch {
      continue;
    }
  }
  return null;
}

/** Preview a plain value without source context (used for plain text tokens). */
export async function previewValueString(value: string): Promise<PreviewOutput | null> {
  return generatePreview(value, value);
}

/**
 * Preview a single token from source text, e.g. `"hsl(210, 50%, 40%)"` or `https://example.com`.
 * Quoted tokens are decoded as string literals before previewing; bare tokens keep their raw form
 * so unicode escapes can be detected against the decoded value.
 */
export async function generatePreviewFromToken(token: string): Promise<PreviewOutput | null> {
  if (typeof token !== "string" || token.length === 0) return null;
  const decoded = decodePreviewToken(token);
  return generatePreview(decoded.value, decoded.quoted ? token : token);
}

export interface LinePreviewResult {
  preview: PreviewOutput;
  token: ExtractedPreviewToken;
}

/**
 * Extract the token at a 1-based column on a plain-text line and generate its preview.
 * Used as the non-JSON hover fallback (plaintext/logs/unsupported formats).
 */
export async function generatePreviewFromLine(line: string, column: number): Promise<LinePreviewResult | null> {
  const token = extractPreviewToken(line, column);
  if (!token) return null;
  const preview = await generatePreview(token.value, token.raw);
  if (preview === null || preview === undefined) return null;
  if (Array.isArray(preview) && preview.length === 0) return null;
  if (typeof preview === "string" && preview.length === 0) return null;
  return { preview, token };
}
