import type { Previewer } from "./types";
import { genTable } from "./utils";

export interface PreviewUrlParts {
  protocol: string;
  host: string;
  port: string;
  path: string;
  hash: string;
  params: Array<[string, string]>;
}

/** Parse http/https/mailto URLs for preview; other schemes and malformed URLs return undefined. */
export function parsePreviewUrl(value: string): PreviewUrlParts | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:" && protocol !== "mailto:") return undefined;
  if ((protocol === "http:" || protocol === "https:") && !url.hostname) return undefined;
  const params: Array<[string, string]> = [];
  url.searchParams.forEach((val, key) => {
    params.push([key, val]);
  });
  return {
    protocol,
    host: protocol === "mailto:" ? url.pathname : url.hostname,
    port: url.port,
    path: protocol === "mailto:" ? url.pathname : url.pathname,
    hash: url.hash,
    params,
  };
}

export const urlPreviewer: Previewer = {
  detector: (value) => parsePreviewUrl(value) !== undefined,
  generator: (value) => {
    const parts = parsePreviewUrl(value);
    if (!parts) return "";
    const isMailto = parts.protocol === "mailto:";
    const rows: Record<string, string> = isMailto
      ? {
          Protocol: parts.protocol,
          Address: parts.host,
        }
      : {
          Protocol: parts.protocol,
          Host: parts.host,
          Port: parts.port || "(default)",
          Path: parts.path || "/",
          ...(parts.hash ? { Hash: parts.hash } : {}),
        };
    const table = genTable(rows);
    if (parts.params.length > 0) {
      const queryRows: Record<string, string> = {};
      for (const [key, val] of parts.params) {
        if (key in queryRows) {
          queryRows[key] = `${queryRows[key]}, ${val}`;
        } else {
          queryRows[key] = val;
        }
      }
      return [table, isMailto ? "---------" : "**Query**", genTable(queryRows)];
    }
    return table;
  },
};
