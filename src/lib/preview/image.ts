import type { Previewer } from "./types";
import { isSafeImageDataUri } from "../../../desktop/lib/valuePreview";

const IMAGE_URL_EXT_RE = /\.(png|jpe?g|gif|webp|bmp)(?:$|[?#])/i;

function isHttpImageUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return !url.username && !url.password && IMAGE_URL_EXT_RE.test(url.pathname + url.search + url.hash);
  } catch {
    return false;
  }
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export const imagePreviewer: Previewer = {
  detector: (value) => {
    if (typeof value !== "string") return false;
    if (/^data:image\//i.test(value)) {
      return isSafeImageDataUri(value);
    }
    return isHttpImageUrl(value);
  },

  generator: (value) => {
    return `<img src="${escapeHtmlAttribute(value)}">`;
  },
};
