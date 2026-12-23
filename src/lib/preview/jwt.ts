import { t } from "@/stores/editorStore";
import { decodeBase64UrlText } from "./base64";
import type { Previewer } from "./types";
import { genTable } from "./utils";

export const JWT_SIGNATURE_WARNING = "签名未验证 (Signature not verified)";

export interface DecodedPreviewJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: string;
}

/** Decode a JWT-like token into header/payload objects. Returns undefined when malformed. */
export function decodePreviewJwt(token: string): DecodedPreviewJwt | undefined {
  if (typeof token !== "string") return undefined;
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signature] = parts;
  if (!/^eyJ[A-Za-z0-9_-]+$/.test(headerPart)) return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart)) return undefined;
  if (signature !== "" && !/^[A-Za-z0-9_-]+$/.test(signature)) return undefined;
  const headerJson = decodeBase64UrlText(headerPart);
  const payloadJson = decodeBase64UrlText(payloadPart);
  if (headerJson === undefined || payloadJson === undefined) return undefined;
  try {
    const header = JSON.parse(headerJson);
    const payload = JSON.parse(payloadJson);
    if (!header || typeof header !== "object" || Array.isArray(header)) return undefined;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
    return {
      header: header as Record<string, unknown>,
      payload: payload as Record<string, unknown>,
      signature,
    };
  } catch {
    return undefined;
  }
}

function stringifyCell(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return String(value);
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export const jwtPreviewer: Previewer = {
  detector: (str) => decodePreviewJwt(str) !== undefined,
  generator: (str) => {
    const decodedJwt = decodePreviewJwt(str);
    if (!decodedJwt) return "";
    const decoded: Record<string, string> = {
      [t("Preview.SignatureLength")]: String(decodedJwt.signature.length),
    };
    for (const [key, value] of Object.entries(decodedJwt.header)) {
      decoded[key] = stringifyCell(value);
    }
    for (const [key, value] of Object.entries(decodedJwt.payload)) {
      decoded[key] = stringifyCell(value);
    }
    return [
      `**JWT ${t("Preview.Decoded")}**`,
      `**${JWT_SIGNATURE_WARNING}**`,
      genTable(decoded),
    ];
  },
};
