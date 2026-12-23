import {
  MAX_ASSISTANT_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_ASSISTANT_WIDTH,
  MIN_SIDEBAR_WIDTH,
  createSettingsSession,
  defaultDesktopSettings,
  loadSettings,
  parseSettings,
  saveSettings,
  type DesktopSettings,
  type StorageLike,
} from "../desktop/lib/drafts";
import { validateDesktopSettings } from "../desktop/lib/settings";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

describe("layout width settings", () => {
  test("parseSettings keeps valid widths and clamps untrusted values", () => {
    expect(parseSettings({ sidebarWidth: 240, assistantWidth: 512 })).toMatchObject({
      sidebarWidth: 240,
      assistantWidth: 512,
    });
    expect(parseSettings({ sidebarWidth: " 230 ", assistantWidth: "480.4" })).toMatchObject({
      sidebarWidth: 230,
      assistantWidth: 480,
    });
    expect(parseSettings({ sidebarWidth: 1, assistantWidth: 9999 })).toMatchObject({
      sidebarWidth: MIN_SIDEBAR_WIDTH,
      assistantWidth: MAX_ASSISTANT_WIDTH,
    });
    expect(parseSettings({ sidebarWidth: 5000, assistantWidth: 10 })).toMatchObject({
      sidebarWidth: MAX_SIDEBAR_WIDTH,
      assistantWidth: MIN_ASSISTANT_WIDTH,
    });
    const invalid = parseSettings({ sidebarWidth: "wide", assistantWidth: Number.NaN });
    expect(invalid.sidebarWidth).toBeUndefined();
    expect(invalid.assistantWidth).toBeUndefined();
    expect(parseSettings(undefined)).toEqual(defaultDesktopSettings());
  });

  test("validateDesktopSettings rejects missing or out-of-range widths", () => {
    const base = defaultDesktopSettings();
    expect(validateDesktopSettings({ ...base, sidebarWidth: 220, assistantWidth: 420 }).ok).toBe(true);
    expect(validateDesktopSettings({ ...base, sidebarWidth: MIN_SIDEBAR_WIDTH }).ok).toBe(true);
    expect(validateDesktopSettings({ ...base, assistantWidth: MAX_ASSISTANT_WIDTH }).ok).toBe(true);

    for (const value of [Number.NaN, 0, MIN_SIDEBAR_WIDTH - 1, MAX_SIDEBAR_WIDTH + 1, 200.5, "abc"]) {
      const result = validateDesktopSettings({ ...base, sidebarWidth: value });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("sidebarWidth");
    }
    for (const value of [Number.NaN, 0, MIN_ASSISTANT_WIDTH - 1, MAX_ASSISTANT_WIDTH + 1, 400.5]) {
      const result = validateDesktopSettings({ ...base, assistantWidth: value });
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("assistantWidth");
    }
  });

  test("save/load round-trip persists split ratios and session tracks them as dirty", () => {
    const storage = memoryStorage();
    const base = defaultDesktopSettings();
    const withWidths: DesktopSettings = { ...base, sidebarWidth: 252, assistantWidth: 468 };
    saveSettings(storage, withWidths);
    expect(loadSettings(storage)).toEqual(withWidths);

    const session = createSettingsSession(withWidths);
    session.apply({ ...withWidths, sidebarWidth: 260 });
    expect(session.dirty).toBe(true);
    expect(session.commit().sidebarWidth).toBe(260);
    session.apply({ ...withWidths, assistantWidth: 500 });
    expect(session.dirty).toBe(true);

    // Resetting removes persisted width overrides so responsive defaults apply.
    const reset = session.reset();
    expect(reset.sidebarWidth).toBeUndefined();
    expect(reset.assistantWidth).toBeUndefined();
  });
});
