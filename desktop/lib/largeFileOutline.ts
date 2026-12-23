export interface OutlineEntry {
  line: number;
  key: string;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null" | "value";
  preview: string;
}

function unescapeKey(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

function classify(raw: string): { kind: OutlineEntry["kind"]; preview: string } {
  const value = raw.trim().replace(/,$/, "");
  if (value.startsWith("{")) return { kind: "object", preview: value.length > 80 ? `${value.slice(0, 80)}…` : value };
  if (value.startsWith("[")) return { kind: "array", preview: value.length > 80 ? `${value.slice(0, 80)}…` : value };
  if (value.startsWith('"')) {
    let preview = value;
    try {
      const parsed = JSON.parse(value) as string;
      preview = parsed.length > 80 ? `${parsed.slice(0, 80)}…` : parsed;
    } catch {
      // Partial page boundary: keep the raw text.
    }
    return { kind: "string", preview };
  }
  if (value === "true" || value === "false") return { kind: "boolean", preview: value };
  if (value === "null") return { kind: "null", preview: value };
  if (/^-?\d/.test(value)) return { kind: "number", preview: value.slice(0, 80) };
  return { kind: "value", preview: value.slice(0, 80) };
}

/**
 * Builds a lightweight field index for one chunked-preview page.
 * It intentionally scans only the loaded page text so huge files never require a full parse.
 */
export function buildPageOutline(text: string, maxEntries = 500): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length && entries.length < maxEntries; index += 1) {
    const line = lines[index];
    if (line.length > 100_000) continue;
    const keyMatch = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.*)$/.exec(line);
    if (keyMatch) {
      const rawValue = keyMatch[2].trim();
      if (!rawValue) continue;
      const { kind, preview } = classify(rawValue);
      entries.push({ line: index + 1, key: unescapeKey(keyMatch[1]), kind, preview });
      continue;
    }
    const itemMatch = /^\s*-\s+(.*)$/.exec(line);
    if (itemMatch && itemMatch[1].trim()) {
      const rawValue = itemMatch[1].trim();
      const { kind, preview } = classify(rawValue);
      entries.push({ line: index + 1, key: `[${entries.length}]`, kind, preview });
    }
  }
  return entries;
}
