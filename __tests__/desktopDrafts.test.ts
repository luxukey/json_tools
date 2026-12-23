import type { DesktopSettings, DraftStore, FileDraft, StorageLike } from "../desktop/lib/drafts";
import {
  DEFAULT_DESKTOP_STORAGE_PREFIX,
  MAX_DRAFTS,
  MAX_DRAFT_TEXT_SIZE,
  MAX_RECENT_FILES,
  createDraftStore,
  createSettingsSession,
  defaultDesktopSettings,
  draftConflictNotice,
  loadSettings,
  parseSettings,
  resetSettings,
  saveSettings,
  shouldOfferRecovery,
} from "../desktop/lib/drafts";

interface FakeStorage extends StorageLike {
  data: Map<string, string>;
}

function createFakeStorage(initial: Record<string, string> = {}): FakeStorage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
  };
}

function makeDraft(id: string, updatedAt: number, overrides: Partial<FileDraft> = {}): FileDraft {
  const text = overrides.text ?? `{"id":"${id}"`;
  return {
    version: 1,
    id,
    name: `${id}.json`,
    text,
    savedText: overrides.savedText ?? '{"id":"base"}',
    dirty: true,
    updatedAt,
    ...overrides,
  };
}

describe("desktop drafts store", () => {
  test("puts, reads, lists, updates, removes and clears drafts", () => {
    const storage = createFakeStorage();
    const store = createDraftStore(storage);
    expect(store.listDrafts()).toEqual([]);
    expect(store.getDraft("missing")).toBeUndefined();

    const draft = makeDraft("d1", 100, {
      filePath: "/tmp/d1.json",
      sourceVersion: "etag-1",
      text: '{"a": 1}',
      savedText: '{"a": 0}',
      view: {
        viewMode: "columns",
        cursorOffset: 4,
        scrollTop: 12,
        revealPath: ["$", "$/a"],
        columnsPath: ["$"],
      },
    });
    expect(store.putDraft(draft)).toBe(true);

    const loaded = store.getDraft("d1");
    expect(loaded).toEqual(draft);
    expect(loaded).not.toBe(draft);

    store.putDraft(makeDraft("d2", 200));
    store.putDraft(makeDraft("d1", 300, { text: '{"a": 2}', name: "renamed.json" }));
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["d1", "d2"]);
    expect(store.getDraft("d1")?.name).toBe("renamed.json");
    expect(store.listDrafts()).toHaveLength(2);

    store.removeDraft("d1");
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["d2"]);
    expect(store.getDraft("d1")).toBeUndefined();

    store.removeDraft("does-not-exist");
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["d2"]);

    store.clearDrafts();
    expect(store.listDrafts()).toEqual([]);
    expect(storage.data.has(`${DEFAULT_DESKTOP_STORAGE_PREFIX}drafts`)).toBe(false);

    // Rejects malformed drafts without throwing.
    expect(store.putDraft(null as unknown as FileDraft)).toBe(false);
    expect(store.putDraft({ ...makeDraft("bad", 1), id: "" })).toBe(false);
    expect(store.putDraft({ ...makeDraft("bad", 1), text: 42 as unknown as string })).toBe(false);
  });

  test("evicts the oldest drafts beyond MAX_DRAFTS", () => {
    const storage = createFakeStorage();
    const store = createDraftStore(storage);

    for (let i = 1; i <= MAX_DRAFTS + 2; i++) {
      expect(store.putDraft(makeDraft(`d${i}`, i))).toBe(true);
    }
    const ids = store.listDrafts().map((entry) => entry.id);
    expect(ids).toHaveLength(MAX_DRAFTS);
    expect(ids).toEqual(
      Array.from({ length: MAX_DRAFTS }, (_, index) => `d${MAX_DRAFTS + 2 - index}`),
    );
    expect(store.getDraft("d1")).toBeUndefined();
    expect(store.getDraft("d2")).toBeUndefined();

    // Updating an existing draft refreshes it without growing the list.
    expect(store.putDraft(makeDraft("d3", 1000, { text: '{"fresh":true}' }))).toBe(true);
    expect(store.listDrafts()).toHaveLength(MAX_DRAFTS);
    expect(store.listDrafts()[0].id).toBe("d3");
    expect(store.listDrafts()[0].text).toBe('{"fresh":true}');

    // A new draft older than every stored draft is itself evicted.
    expect(store.putDraft(makeDraft("old", 1))).toBe(true);
    expect(store.listDrafts().map((entry) => entry.id)).not.toContain("old");
    expect(store.listDrafts()).toHaveLength(MAX_DRAFTS);
  });

  test("refuses oversized drafts and keeps existing state", () => {
    const storage = createFakeStorage();
    const store = createDraftStore(storage);
    const existing = makeDraft("small", 10, { text: "tiny" });
    expect(store.putDraft(existing)).toBe(true);

    const hugeText = "a".repeat(MAX_DRAFT_TEXT_SIZE + 1);
    expect(store.putDraft(makeDraft("hugeText", 20, { text: hugeText }))).toBe(false);
    expect(store.putDraft(makeDraft("hugeSaved", 30, { savedText: hugeText }))).toBe(false);
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["small"]);
    expect(store.getDraft("hugeText")).toBeUndefined();
    expect(storage.data.has(`${DEFAULT_DESKTOP_STORAGE_PREFIX}drafts`)).toBe(true);

    // Exactly at the limit is accepted.
    const atLimit = "b".repeat(MAX_DRAFT_TEXT_SIZE);
    expect(store.putDraft(makeDraft("atLimit", 40, { text: atLimit }))).toBe(true);
    expect(store.getDraft("atLimit")?.text.length).toBe(MAX_DRAFT_TEXT_SIZE);
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["atLimit", "small"]);
  });

  test("survives corrupted storage and sanitizes invalid entries", () => {
    const prefix = DEFAULT_DESKTOP_STORAGE_PREFIX;
    const storage = createFakeStorage({
      [`${prefix}drafts`]: "{not valid json",
      [`${prefix}recent`]: "[also broken",
    });
    const store = createDraftStore(storage);
    expect(store.listDrafts()).toEqual([]);
    expect(store.listRecent()).toEqual([]);
    expect(store.putDraft(makeDraft("ok", 1))).toBe(true);
    expect(store.listDrafts().map((entry) => entry.id)).toEqual(["ok"]);
    store.addRecent("/tmp/a.json", "a.json", 5);
    expect(store.listRecent()).toEqual([{ path: "/tmp/a.json", name: "a.json", openedAt: 5 }]);

    const mixed = [
      null,
      "string",
      { ...makeDraft("valid", 10) },
      { ...makeDraft("valid-older", 1), id: "valid" },
      { version: 2, id: "future", name: "f", text: "", savedText: "", dirty: false, updatedAt: 1 },
      { id: "", name: "empty", text: "", savedText: "", dirty: false, updatedAt: 1 },
      { id: "no-text", name: "x", savedText: "", dirty: false, updatedAt: 1 },
      makeDraft("bad-view", 20, { view: { cursorOffset: "nope" } as unknown as FileDraft["view"] }),
    ];
    const storage2 = createFakeStorage({
      [`${prefix}drafts`]: JSON.stringify(mixed),
      [`${prefix}recent`]: JSON.stringify([
        null,
        { path: "", name: "x", openedAt: 1 },
        { path: "/a", name: "", openedAt: 2 },
        { path: "/a", name: "newer", openedAt: 9 },
        { path: "/b", openedAt: 3 },
      ]),
    });
    const store2 = createDraftStore(storage2);
    const drafts = store2.listDrafts();
    expect(drafts.map((entry) => entry.id)).toEqual(["bad-view", "valid"]);
    expect(drafts.find((entry) => entry.id === "bad-view")?.view).toBeUndefined();
    expect(drafts.find((entry) => entry.id === "valid")?.updatedAt).toBe(10);
    expect(store2.listRecent()).toEqual([
      { path: "/a", name: "newer", openedAt: 9 },
      { path: "/b", name: "/b", openedAt: 3 },
    ]);
  });

  test("tracks at most MAX_RECENT_FILES recent files in recency order", () => {
    const storage = createFakeStorage();
    const store = createDraftStore(storage);

    for (let i = 1; i <= MAX_RECENT_FILES + 5; i++) {
      store.addRecent(`/files/${i}.json`, `${i}.json`, i);
    }
    const recent = store.listRecent();
    expect(recent).toHaveLength(MAX_RECENT_FILES);
    expect(recent[0]).toEqual({
      path: `/files/${MAX_RECENT_FILES + 5}.json`,
      name: `${MAX_RECENT_FILES + 5}.json`,
      openedAt: MAX_RECENT_FILES + 5,
    });
    expect(recent.map((entry) => entry.path)).not.toContain("/files/1.json");
    expect(recent.map((entry) => entry.path)).not.toContain("/files/5.json");
    expect(recent[recent.length - 1].path).toBe("/files/6.json");

    // Re-adding an existing path updates and moves it to the front without duplicates.
    store.addRecent("/files/10.json", "renamed.json", 100);
    const updated = store.listRecent();
    expect(updated).toHaveLength(MAX_RECENT_FILES);
    expect(updated[0]).toEqual({ path: "/files/10.json", name: "renamed.json", openedAt: 100 });
    expect(updated.filter((entry) => entry.path === "/files/10.json")).toHaveLength(1);

    store.removeRecent("/files/10.json");
    expect(store.listRecent().map((entry) => entry.path)).not.toContain("/files/10.json");
    expect(store.listRecent()).toHaveLength(MAX_RECENT_FILES - 1);

    store.addRecent("/files/default-time.json", "", 200);
    expect(store.listRecent()[0]).toEqual({
      path: "/files/default-time.json",
      name: "/files/default-time.json",
      openedAt: 200,
    });

    store.addRecent("", "ignored.json", 300);
    expect(store.listRecent().map((entry) => entry.path)).not.toContain("");

    const before = Date.now();
    store.addRecent("/files/now.json", "now.json");
    const nowEntry = store.listRecent().find((entry) => entry.path === "/files/now.json");
    expect(nowEntry).toBeDefined();
    expect(nowEntry!.openedAt).toBeGreaterThanOrEqual(before);
    expect(nowEntry!.openedAt).toBeLessThanOrEqual(Date.now());
  });

  test("supports custom prefixes and isolates storage buckets", () => {
    const storage = createFakeStorage();
    const a = createDraftStore(storage, "appA.");
    const b = createDraftStore(storage, "appB.");

    a.putDraft(makeDraft("onlyA", 1));
    b.putDraft(makeDraft("onlyB", 1));
    a.addRecent("/a.json", "a.json", 1);
    b.addRecent("/b.json", "b.json", 1);

    expect(a.listDrafts().map((entry) => entry.id)).toEqual(["onlyA"]);
    expect(b.listDrafts().map((entry) => entry.id)).toEqual(["onlyB"]);
    expect(a.listRecent().map((entry) => entry.path)).toEqual(["/a.json"]);
    expect(b.listRecent().map((entry) => entry.path)).toEqual(["/b.json"]);
    expect(storage.data.has("appA.drafts")).toBe(true);
    expect(storage.data.has("appB.drafts")).toBe(true);

    a.clearDrafts();
    expect(a.listDrafts()).toEqual([]);
    expect(b.listDrafts()).toHaveLength(1);
  });

  test("handles throwing storage methods safely", () => {
    const throwing: StorageLike = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
      removeItem() {
        throw new Error("denied");
      },
    };
    const store: DraftStore = createDraftStore(throwing);
    expect(store.listDrafts()).toEqual([]);
    expect(store.listRecent()).toEqual([]);
    expect(store.putDraft(makeDraft("x", 1))).toBe(false);
    expect(() => store.removeDraft("x")).not.toThrow();
    expect(() => store.clearDrafts()).not.toThrow();
    expect(() => store.addRecent("/a", "a", 1)).not.toThrow();
    expect(() => store.removeRecent("/a")).not.toThrow();
    expect(loadSettings(throwing)).toEqual(defaultDesktopSettings());
    expect(() => saveSettings(throwing, defaultDesktopSettings())).not.toThrow();
    expect(resetSettings(throwing)).toEqual(defaultDesktopSettings());
  });
});

describe("desktop settings", () => {
  test("defaultDesktopSettings returns fresh defaults", () => {
    const a = defaultDesktopSettings();
    expect(a).toEqual({
      theme: "system",
      defaultWordWrap: false,
      formatTabWidth: 2,
      commonView: "text",
      enableStructureSync: true,
      enableSyncScroll: true,
      recentFiles: true,
      autoDraft: true,
    });
    a.theme = "dark";
    expect(defaultDesktopSettings().theme).toBe("system");
  });

  test("parseSettings validates, coerces, and falls back per field", () => {
    expect(parseSettings(undefined)).toEqual(defaultDesktopSettings());
    expect(parseSettings(null)).toEqual(defaultDesktopSettings());
    expect(parseSettings(42)).toEqual(defaultDesktopSettings());
    expect(parseSettings("not json")).toEqual(defaultDesktopSettings());
    expect(parseSettings("[]")).toEqual(defaultDesktopSettings());

    expect(parseSettings({})).toEqual(defaultDesktopSettings());

    const valid = {
      theme: "dark",
      defaultWordWrap: true,
      formatTabWidth: 4,
      commonView: "columns",
      enableStructureSync: false,
      enableSyncScroll: false,
      recentFiles: false,
      autoDraft: false,
    };
    expect(parseSettings(valid)).toEqual(valid);
    expect(parseSettings(JSON.stringify(valid))).toEqual(valid);

    const coerced = parseSettings({
      theme: "neon",
      defaultWordWrap: "true",
      formatTabWidth: 4,
      commonView: "table",
      enableStructureSync: "false",
      enableSyncScroll: "nope",
      recentFiles: 0,
      autoDraft: "yes",
      extra: "ignored",
    });
    expect(coerced).toEqual({
      theme: "system",
      defaultWordWrap: true,
      formatTabWidth: 4,
      commonView: "table",
      enableStructureSync: false,
      enableSyncScroll: true,
      recentFiles: true,
      autoDraft: true,
    });

    expect(parseSettings({ theme: "light", formatTabWidth: "2", commonView: "graph" })).toEqual({
      ...defaultDesktopSettings(),
      theme: "light",
      formatTabWidth: 2,
      commonView: "graph",
    });
    expect(parseSettings({ formatTabWidth: 8 }).formatTabWidth).toBe(2);
    expect(parseSettings({ formatTabWidth: "3" }).formatTabWidth).toBe(2);
    expect(parseSettings({ commonView: "audio" }).commonView).toBe("text");
    expect(parseSettings({ theme: "dark", defaultWordWrap: "false" })).toMatchObject({
      theme: "dark",
      defaultWordWrap: false,
    });
  });

  test("loadSettings, saveSettings, resetSettings round-trip safely", () => {
    const storage = createFakeStorage();
    const prefix = DEFAULT_DESKTOP_STORAGE_PREFIX;

    expect(loadSettings(storage)).toEqual(defaultDesktopSettings());

    const custom = {
      ...defaultDesktopSettings(),
      theme: "light" as const,
      defaultWordWrap: true,
      formatTabWidth: 4 as const,
      commonView: "columns" as const,
      autoDraft: false,
    };
    saveSettings(storage, custom);
    expect(loadSettings(storage)).toEqual(custom);
    expect(JSON.parse(storage.data.get(`${prefix}settings`)!)).toEqual(custom);

    // Saving invalid values persists a validated fallback.
    saveSettings(storage, { ...custom, theme: "bogus" } as unknown as typeof custom);
    expect(loadSettings(storage)).toEqual({ ...custom, theme: "system" });

    // Corrupted stored settings load as defaults.
    storage.setItem(`${prefix}settings`, "{broken");
    expect(loadSettings(storage)).toEqual(defaultDesktopSettings());

    saveSettings(storage, custom);
    const reset = resetSettings(storage);
    expect(reset).toEqual(defaultDesktopSettings());
    expect(loadSettings(storage)).toEqual(defaultDesktopSettings());
    expect(storage.data.has(`${prefix}settings`)).toBe(false);

    // Custom prefixes are respected for settings too.
    const other = createFakeStorage();
    saveSettings(other, custom, "custom.");
    expect(other.data.has("custom.settings")).toBe(true);
    expect(loadSettings(other)).toEqual(defaultDesktopSettings());
    expect(loadSettings(other, "custom.")).toEqual(custom);
    expect(resetSettings(other, "custom.")).toEqual(defaultDesktopSettings());
    expect(loadSettings(other, "custom.")).toEqual(defaultDesktopSettings());
  });

  test("SettingsSession keeps draft and saved separate until commit", () => {
    const current = { ...defaultDesktopSettings(), theme: "dark" as const };
    const session = createSettingsSession(current);
    expect(session.draft).toEqual(current);
    expect(session.saved).toEqual(current);
    expect(session.dirty).toBe(false);

    // Returned settings are copies, not shared references.
    session.draft.theme = "light";
    expect(session.saved.theme).toBe("dark");

    const next: DesktopSettings = { ...current, theme: "light", defaultWordWrap: true };
    session.apply(next);
    expect(session.draft).toEqual(next);
    expect(session.saved).toEqual(current);
    expect(session.dirty).toBe(true);
    // Mutating the caller's object does not change the session.
    next.theme = "dark";
    expect(session.draft.theme).toBe("light");

    // Applying saved values again clears dirty.
    session.apply({ ...current });
    expect(session.dirty).toBe(false);

    session.apply({ ...current, commonView: "table" });
    expect(session.dirty).toBe(true);
    const cancelled = session.cancel();
    expect(cancelled).toEqual(current);
    expect(session.draft).toEqual(current);
    expect(session.saved).toEqual(current);
    expect(session.dirty).toBe(false);

    // Reset sets draft to defaults and marks dirty, leaving saved untouched.
    const defaults = defaultDesktopSettings();
    const resetResult = session.reset();
    expect(resetResult).toEqual(defaults);
    expect(session.draft).toEqual(defaults);
    expect(session.saved).toEqual(current);
    expect(session.dirty).toBe(true);

    // Cancel after reset restores saved.
    expect(session.cancel()).toEqual(current);
    expect(session.dirty).toBe(false);

    // Commit persists draft into saved.
    session.reset();
    const committed = session.commit();
    expect(committed).toEqual(defaults);
    expect(session.saved).toEqual(defaults);
    expect(session.draft).toEqual(defaults);
    expect(session.dirty).toBe(false);

    // Apply validates input and ignores invalid fields.
    session.apply({ ...defaults, theme: "bogus" } as unknown as typeof defaults);
    expect(session.draft.theme).toBe("system");

    // Cancel returns copies that cannot mutate saved state.
    session.apply({ ...defaults, theme: "dark" });
    const cancelCopy = session.cancel();
    cancelCopy.theme = "light";
    expect(session.saved.theme).toBe("system");
  });

  test("recovery and conflict decisions", () => {
    const dirty = makeDraft("d", 1, { text: '{"a":2}', savedText: '{"a":1}', dirty: true });
    expect(shouldOfferRecovery(dirty)).toBe(true);
    expect(shouldOfferRecovery({ ...dirty, dirty: false })).toBe(false);
    expect(shouldOfferRecovery({ ...dirty, text: dirty.savedText })).toBe(false);
    expect(shouldOfferRecovery({ ...dirty, dirty: false, text: "different" })).toBe(false);

    expect(draftConflictNotice('{"a":1}', dirty)).toEqual({ conflict: false, message: "" });
    const conflict = draftConflictNotice('{"a": 1}', dirty);
    expect(conflict.conflict).toBe(true);
    expect(conflict.message.length).toBeGreaterThan(0);
    expect(conflict.message).not.toBe("");

    // Exact comparison: whitespace difference counts as a conflict.
    expect(draftConflictNotice('{"a":1}\n', dirty).conflict).toBe(true);

    // Not dirty or no text change means no conflict even if disk differs.
    expect(draftConflictNotice('{"a": 1}', { ...dirty, dirty: false }).conflict).toBe(false);
    expect(
      draftConflictNotice('{"a": 1}', { ...dirty, text: dirty.savedText, dirty: true }).conflict,
    ).toBe(false);
  });
});
