import { t } from "@/stores/editorStore";
import type { Previewer } from "./types";

function safeDecodeUri(value: string): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const decoded = decodeURIComponent(value);
    return decoded !== value ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export const uriPreviewer: Previewer = {
  detector: (str) => safeDecodeUri(str) !== undefined,
  generator: (value) => {
    const decoded = safeDecodeUri(value);
    if (decoded === undefined) return "";
    return [`**URI ${t("Preview.Decoded")}**`, decoded];
  },
};
