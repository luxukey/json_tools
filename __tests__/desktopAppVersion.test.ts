import packageJson from "../package.json";
import { bundledAppVersion, loadAppVersion } from "../desktop/lib/appVersion";

describe("desktop app version entry", () => {
  test("exposes the package version embedded at build time", () => {
    expect(bundledAppVersion()).toBe(packageJson.version);
    expect(bundledAppVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("falls back to the bundled version outside the Tauri shell", async () => {
    await expect(loadAppVersion()).resolves.toBe(packageJson.version);
  });
});
