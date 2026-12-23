import {
  MAX_ASSISTANT_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_ASSISTANT_WIDTH,
  MIN_SIDEBAR_WIDTH,
  createDraftStore,
  defaultDesktopSettings,
  loadSettings,
  parseSettings,
  saveSettings,
  type DesktopSettings,
  type DraftStore,
  type StorageLike,
} from "./drafts";

export type { DesktopSettings, DraftStore };
export type DesktopTheme = DesktopSettings["theme"];
export type DesktopDefaultView = DesktopSettings["commonView"];

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = defaultDesktopSettings();

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function validateDesktopSettings(value: unknown): { ok: boolean; errors: string[]; value: DesktopSettings } {
  const value_ = parseSettings(value);
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const errors: string[] = [];
  if (input.theme !== undefined && !["system", "light", "dark"].includes(String(input.theme))) errors.push("theme");
  if (input.commonView !== undefined && !["text", "graph", "table", "columns"].includes(String(input.commonView)))
    errors.push("commonView");
  if (input.formatTabWidth !== undefined && input.formatTabWidth !== 2 && input.formatTabWidth !== 4)
    errors.push("formatTabWidth");
  for (const key of ["sidebarWidth", "assistantWidth"] as const) {
    const raw = input[key];
    if (raw === undefined) continue;
    const width = typeof raw === "number" ? raw : Number(raw);
    const [min, max] = key === "sidebarWidth" ? [MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH] : [MIN_ASSISTANT_WIDTH, MAX_ASSISTANT_WIDTH];
    if (!Number.isInteger(width) || width < min || width > max) errors.push(key);
  }
  return { ok: errors.length === 0, errors, value: value_ };
}

export function loadDesktopSettings(): DesktopSettings {
  const storage = browserStorage();
  return storage ? loadSettings(storage) : defaultDesktopSettings();
}

export function saveDesktopSettings(settings: DesktopSettings): boolean {
  const storage = browserStorage();
  if (!storage) return false;
  try {
    const parsed = parseSettings(settings);
    saveSettings(storage, parsed);
    applyDesktopTheme(parsed.theme);
    return true;
  } catch {
    return false;
  }
}

export function resolveTheme(theme: DesktopTheme): "light" | "dark" {
  if (theme !== "system") return theme;
  const prefersDark =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false;
  return prefersDark ? "dark" : "light";
}

export function applyDesktopTheme(theme: DesktopTheme) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolveTheme(theme);
}

let mediaCleanup: (() => void) | undefined;

/** Apply the theme and keep system mode in sync with OS color-scheme changes. */
export function watchDesktopTheme(theme: DesktopTheme): () => void {
  applyDesktopTheme(theme);
  mediaCleanup?.();
  mediaCleanup = undefined;
  if (theme !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = () => applyDesktopTheme("system");
  media.addEventListener?.("change", listener);
  mediaCleanup = () => media.removeEventListener?.("change", listener);
  return () => {
    media.removeEventListener?.("change", listener);
    if (mediaCleanup) {
      mediaCleanup = undefined;
    }
  };
}

export function createDesktopDraftStore(): DraftStore {
  let storage = browserStorage();
  if (!storage) {
    const empty = new Map<string, string>();
    storage = {
      getItem: (key: string) => empty.get(key) ?? null,
      setItem: (key: string, value: string) => void empty.set(key, value),
      removeItem: (key: string) => void empty.delete(key),
    } as StorageLike;
  }
  return createDraftStore(storage);
}
