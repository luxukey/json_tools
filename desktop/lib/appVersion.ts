import { getVersion } from "@tauri-apps/api/app";
import { isTauriRuntime } from "./nativeWorkspace";

declare const __APP_VERSION__: string;

/** Version embedded from package.json at build time, used outside the Tauri shell. */
export function bundledAppVersion(): string {
  return typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "0.0.0";
}

/** Reads the installed bundle version first so the About dialog matches the shipped app. */
export async function loadAppVersion(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      const version = await getVersion();
      if (version && version.trim()) return version.trim();
    } catch {
      // Fall back to the bundled version if the shell API is unavailable.
    }
  }
  return bundledAppVersion();
}
