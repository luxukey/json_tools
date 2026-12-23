export interface DraftViewState {
  viewMode?: string;
  cursorOffset?: number;
  scrollTop?: number;
  revealPath?: string[];
  columnsPath?: string[];
  columnOffsets?: number[];
  columnScroll?: number[];
  columnScrollLeft?: number;
}

export interface FileDraft {
  version: 1;
  id: string;
  name: string;
  filePath?: string;
  text: string;
  savedText: string;
  dirty: boolean;
  updatedAt: number;
  view?: DraftViewState;
  sourceVersion?: string;
}

export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
}

export interface DraftStore {
  listDrafts(): FileDraft[];
  getDraft(id: string): FileDraft | undefined;
  putDraft(draft: FileDraft): boolean;
  removeDraft(id: string): void;
  clearDrafts(): void;
  listRecent(): RecentFile[];
  addRecent(path: string, name: string, now?: number): void;
  removeRecent(path: string): void;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const DEFAULT_DESKTOP_STORAGE_PREFIX = "json4u.desktop.";
export const MAX_RECENT_FILES = 20;
export const MAX_DRAFTS = 8;
export const MAX_DRAFT_TEXT_SIZE = 8 * 1024 * 1024;

const DRAFTS_KEY = "drafts";
const RECENT_KEY = "recent";
const SETTINGS_KEY = "settings";

function storageKey(prefix: string, suffix: string): string {
  return `${prefix}${suffix}`;
}

function readJson(storage: StorageLike | undefined, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    if (raw === null || raw === undefined) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(storage: StorageLike | undefined, key: string, value: unknown): boolean {
  try {
    storage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeKey(storage: StorageLike | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage failures (private mode, quota, etc.).
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeViewState(input: unknown): DraftViewState | undefined {
  if (!isRecord(input)) return undefined;
  const out: DraftViewState = {};
  if (typeof input.viewMode === "string") out.viewMode = input.viewMode;
  if (typeof input.cursorOffset === "number" && Number.isFinite(input.cursorOffset)) {
    out.cursorOffset = input.cursorOffset;
  }
  if (typeof input.scrollTop === "number" && Number.isFinite(input.scrollTop)) {
    out.scrollTop = input.scrollTop;
  }
  if (Array.isArray(input.revealPath) && input.revealPath.every((entry) => typeof entry === "string")) {
    out.revealPath = [...input.revealPath];
  }
  if (Array.isArray(input.columnsPath) && input.columnsPath.every((entry) => typeof entry === "string")) {
    out.columnsPath = [...input.columnsPath];
  }
  if (
    Array.isArray(input.columnOffsets) &&
    input.columnOffsets.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  ) {
    out.columnOffsets = input.columnOffsets.map((entry) => Math.max(0, Math.trunc(entry)));
  }
  if (
    Array.isArray(input.columnScroll) &&
    input.columnScroll.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  ) {
    out.columnScroll = input.columnScroll.map((entry) => Math.max(0, entry));
  }
  if (typeof input.columnScrollLeft === "number" && Number.isFinite(input.columnScrollLeft)) {
    out.columnScrollLeft = Math.max(0, input.columnScrollLeft);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeDraft(input: unknown): FileDraft | undefined {
  if (!isRecord(input)) return undefined;
  if (input.version !== undefined && input.version !== 1) return undefined;
  if (typeof input.id !== "string" || input.id.length === 0) return undefined;
  if (typeof input.text !== "string" || typeof input.savedText !== "string") return undefined;
  if (input.text.length > MAX_DRAFT_TEXT_SIZE || input.savedText.length > MAX_DRAFT_TEXT_SIZE) {
    return undefined;
  }

  const draft: FileDraft = {
    version: 1,
    id: input.id,
    name: typeof input.name === "string" ? input.name : input.id,
    text: input.text,
    savedText: input.savedText,
    dirty: typeof input.dirty === "boolean" ? input.dirty : input.text !== input.savedText,
    updatedAt:
      typeof input.updatedAt === "number" && Number.isFinite(input.updatedAt)
        ? input.updatedAt
        : 0,
  };
  if (typeof input.filePath === "string") draft.filePath = input.filePath;
  if (typeof input.sourceVersion === "string") draft.sourceVersion = input.sourceVersion;
  const view = sanitizeViewState(input.view);
  if (view) draft.view = view;
  return draft;
}

function sanitizeDraftList(input: unknown): FileDraft[] {
  if (!Array.isArray(input)) return [];
  const byId = new Map<string, FileDraft>();
  for (const entry of input) {
    const draft = sanitizeDraft(entry);
    if (!draft) continue;
    const existing = byId.get(draft.id);
    if (!existing || draft.updatedAt >= existing.updatedAt) {
      byId.set(draft.id, draft);
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_DRAFTS);
}

function sanitizeRecentList(input: unknown): RecentFile[] {
  if (!Array.isArray(input)) return [];
  const byPath = new Map<string, RecentFile>();
  for (const entry of input) {
    if (!isRecord(entry)) continue;
    if (typeof entry.path !== "string" || entry.path.length === 0) continue;
    const file: RecentFile = {
      path: entry.path,
      name: typeof entry.name === "string" && entry.name.length > 0 ? entry.name : entry.path,
      openedAt:
        typeof entry.openedAt === "number" && Number.isFinite(entry.openedAt)
          ? entry.openedAt
          : 0,
    };
    const existing = byPath.get(file.path);
    if (!existing || file.openedAt >= existing.openedAt) {
      byPath.set(file.path, file);
    }
  }
  return [...byPath.values()]
    .sort((a, b) => b.openedAt - a.openedAt)
    .slice(0, MAX_RECENT_FILES);
}

function normalizeDraft(draft: FileDraft, now: number): FileDraft | undefined {
  if (!draft || typeof draft !== "object") return undefined;
  if (typeof draft.id !== "string" || draft.id.length === 0) return undefined;
  if (typeof draft.text !== "string" || typeof draft.savedText !== "string") return undefined;
  if (draft.text.length > MAX_DRAFT_TEXT_SIZE || draft.savedText.length > MAX_DRAFT_TEXT_SIZE) {
    return undefined;
  }

  const normalized: FileDraft = {
    version: 1,
    id: draft.id,
    name: typeof draft.name === "string" ? draft.name : draft.id,
    text: draft.text,
    savedText: draft.savedText,
    dirty: typeof draft.dirty === "boolean" ? draft.dirty : draft.text !== draft.savedText,
    updatedAt:
      typeof draft.updatedAt === "number" && Number.isFinite(draft.updatedAt)
        ? draft.updatedAt
        : now,
  };
  if (typeof draft.filePath === "string") normalized.filePath = draft.filePath;
  if (typeof draft.sourceVersion === "string") normalized.sourceVersion = draft.sourceVersion;
  const view = sanitizeViewState(draft.view);
  if (view) normalized.view = view;
  return normalized;
}

/**
 * Persist drafts and recent files in a Storage-like object. Every operation
 * reads from storage directly so multiple stores sharing storage stay in sync.
 */
export function createDraftStore(
  storage: StorageLike,
  prefix: string = DEFAULT_DESKTOP_STORAGE_PREFIX,
): DraftStore {
  const draftsKey = storageKey(prefix, DRAFTS_KEY);
  const recentKey = storageKey(prefix, RECENT_KEY);

  const listDrafts = (): FileDraft[] => sanitizeDraftList(readJson(storage, draftsKey));

  return {
    listDrafts,

    getDraft(id: string): FileDraft | undefined {
      if (typeof id !== "string") return undefined;
      return listDrafts().find((draft) => draft.id === id);
    },

    putDraft(draft: FileDraft): boolean {
      const normalized = normalizeDraft(draft, Date.now());
      if (!normalized) return false;

      const current = sanitizeDraftList(readJson(storage, draftsKey));
      const next = current.filter((entry) => entry.id !== normalized.id);
      next.push(normalized);
      next.sort((a, b) => b.updatedAt - a.updatedAt);
      const trimmed = next.slice(0, MAX_DRAFTS);
      return writeJson(storage, draftsKey, trimmed);
    },

    removeDraft(id: string): void {
      const current = sanitizeDraftList(readJson(storage, draftsKey));
      const next = current.filter((draft) => draft.id !== id);
      writeJson(storage, draftsKey, next);
    },

    clearDrafts(): void {
      removeKey(storage, draftsKey);
    },

    listRecent(): RecentFile[] {
      return sanitizeRecentList(readJson(storage, recentKey));
    },

    addRecent(path: string, name: string, now: number = Date.now()): void {
      if (typeof path !== "string" || path.length === 0) return;
      const openedAt = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
      const fileName = typeof name === "string" && name.length > 0 ? name : path;
      const current = sanitizeRecentList(readJson(storage, recentKey));
      const next = current.filter((entry) => entry.path !== path);
      next.push({ path, name: fileName, openedAt });
      next.sort((a, b) => b.openedAt - a.openedAt);
      writeJson(storage, recentKey, next.slice(0, MAX_RECENT_FILES));
    },

    removeRecent(path: string): void {
      const current = sanitizeRecentList(readJson(storage, recentKey));
      const next = current.filter((entry) => entry.path !== path);
      writeJson(storage, recentKey, next);
    },
  };
}

export const MIN_SIDEBAR_WIDTH = 144;
export const MAX_SIDEBAR_WIDTH = 560;
export const MIN_ASSISTANT_WIDTH = 270;
export const MAX_ASSISTANT_WIDTH = 800;

export interface DesktopSettings {
  theme: "system" | "light" | "dark";
  defaultWordWrap: boolean;
  formatTabWidth: 2 | 4;
  commonView: "text" | "graph" | "table" | "columns";
  enableStructureSync: boolean;
  enableSyncScroll: boolean;
  recentFiles: boolean;
  autoDraft: boolean;
  /** Persisted preferred width of the left actions sidebar. */
  sidebarWidth?: number;
  /** Persisted preferred width of the right AI assistant panel. */
  assistantWidth?: number;
}

export function defaultDesktopSettings(): DesktopSettings {
  return {
    theme: "system",
    defaultWordWrap: false,
    formatTabWidth: 2,
    commonView: "text",
    enableStructureSync: true,
    enableSyncScroll: true,
    recentFiles: true,
    autoDraft: true,
  };
}

const THEMES: readonly DesktopSettings["theme"][] = ["system", "light", "dark"];
const COMMON_VIEWS: readonly DesktopSettings["commonView"][] = ["text", "graph", "table", "columns"];

function coerceBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function coerceTabWidth(value: unknown, fallback: 2 | 4): 2 | 4 {
  if (value === 2 || value === "2") return 2;
  if (value === 4 || value === "4") return 4;
  return fallback;
}

/** Validate/coerce untrusted settings input, falling back to defaults per field. */
export function parseSettings(input: unknown): DesktopSettings {
  const defaults = defaultDesktopSettings();
  let raw: unknown = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return defaults;
    }
  }
  if (!isRecord(raw)) return defaults;

  const theme = THEMES.includes(raw.theme as DesktopSettings["theme"])
    ? (raw.theme as DesktopSettings["theme"])
    : defaults.theme;
  const commonView = COMMON_VIEWS.includes(raw.commonView as DesktopSettings["commonView"])
    ? (raw.commonView as DesktopSettings["commonView"])
    : defaults.commonView;

  const settings: DesktopSettings = {
    theme,
    defaultWordWrap: coerceBoolean(raw.defaultWordWrap, defaults.defaultWordWrap),
    formatTabWidth: coerceTabWidth(raw.formatTabWidth, defaults.formatTabWidth),
    commonView,
    enableStructureSync: coerceBoolean(raw.enableStructureSync, defaults.enableStructureSync),
    enableSyncScroll: coerceBoolean(raw.enableSyncScroll, defaults.enableSyncScroll),
    recentFiles: coerceBoolean(raw.recentFiles, defaults.recentFiles),
    autoDraft: coerceBoolean(raw.autoDraft, defaults.autoDraft),
  };
  if (raw.sidebarWidth !== undefined && raw.sidebarWidth !== null && raw.sidebarWidth !== "") {
    const width = Number(raw.sidebarWidth);
    if (Number.isFinite(width)) {
      settings.sidebarWidth = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
    }
  }
  if (raw.assistantWidth !== undefined && raw.assistantWidth !== null && raw.assistantWidth !== "") {
    const width = Number(raw.assistantWidth);
    if (Number.isFinite(width)) {
      settings.assistantWidth = Math.min(MAX_ASSISTANT_WIDTH, Math.max(MIN_ASSISTANT_WIDTH, Math.round(width)));
    }
  }
  return settings;
}

export function loadSettings(
  storage: StorageLike,
  prefix: string = DEFAULT_DESKTOP_STORAGE_PREFIX,
): DesktopSettings {
  return parseSettings(readJson(storage, storageKey(prefix, SETTINGS_KEY)));
}

export function saveSettings(
  storage: StorageLike,
  settings: DesktopSettings,
  prefix: string = DEFAULT_DESKTOP_STORAGE_PREFIX,
): void {
  writeJson(storage, storageKey(prefix, SETTINGS_KEY), parseSettings(settings));
}

export function resetSettings(
  storage: StorageLike,
  prefix: string = DEFAULT_DESKTOP_STORAGE_PREFIX,
): DesktopSettings {
  removeKey(storage, storageKey(prefix, SETTINGS_KEY));
  return defaultDesktopSettings();
}

function settingsEqual(a: DesktopSettings, b: DesktopSettings): boolean {
  return (
    a.theme === b.theme &&
    a.defaultWordWrap === b.defaultWordWrap &&
    a.formatTabWidth === b.formatTabWidth &&
    a.commonView === b.commonView &&
    a.enableStructureSync === b.enableStructureSync &&
    a.enableSyncScroll === b.enableSyncScroll &&
    a.recentFiles === b.recentFiles &&
    a.autoDraft === b.autoDraft &&
    a.sidebarWidth === b.sidebarWidth &&
    a.assistantWidth === b.assistantWidth
  );
}

export interface SettingsSession {
  draft: DesktopSettings;
  saved: DesktopSettings;
  dirty: boolean;
  apply(next: DesktopSettings): void;
  cancel(): DesktopSettings;
  reset(): DesktopSettings;
  commit(): DesktopSettings;
}

/**
 * Editable settings session. `apply`/`reset` only change `draft`;
 * `commit` persists draft into saved, `cancel` restores saved.
 */
export function createSettingsSession(current: DesktopSettings): SettingsSession {
  const initial = parseSettings(current);
  const session: SettingsSession = {
    draft: { ...initial },
    saved: { ...initial },
    dirty: false,
    apply(next: DesktopSettings) {
      session.draft = parseSettings(next);
      session.dirty = !settingsEqual(session.draft, session.saved);
    },
    cancel() {
      session.draft = { ...session.saved };
      session.dirty = false;
      return { ...session.saved };
    },
    reset() {
      session.draft = defaultDesktopSettings();
      session.dirty = true;
      return { ...session.draft };
    },
    commit() {
      session.saved = { ...session.draft };
      session.draft = { ...session.saved };
      session.dirty = false;
      return { ...session.saved };
    },
  };
  return session;
}

/** Offer recovery only for a dirty draft whose text actually differs from its saved base. */
export function shouldOfferRecovery(draft: FileDraft): boolean {
  return !!draft && draft.dirty === true && draft.text !== draft.savedText;
}

/**
 * Detect whether the file on disk diverged from the draft's saved base.
 * Comparison is exact against `draft.savedText`.
 */
export function draftConflictNotice(
  diskText: string,
  draft: FileDraft,
): { conflict: boolean; message: string } {
  if (!shouldOfferRecovery(draft) || draft.savedText === diskText) {
    return { conflict: false, message: "" };
  }
  return {
    conflict: true,
    message:
      "The file on disk has changed since this draft was saved. Restoring the draft may overwrite newer changes.",
  };
}
