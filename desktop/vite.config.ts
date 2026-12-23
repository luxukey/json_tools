import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const appVersion = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;
const alias = [
  { find: "@next/third-parties/google", replacement: path("./local-telemetry.ts") },
  { find: "@/stores/hook", replacement: path("./local-settings.ts") },
  { find: "@", replacement: path("../src") },
];

export default defineConfig({
  root: path("./"),
  plugins: [react()],
  resolve: { alias },
  define: {
    "process.env.NEXT_PUBLIC_JSON4U_DESKTOP": '"1"',
    "process.env.NEXT_PUBLIC_APP_URL": '"https://desktop.json4u.local"',
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
  build: { outDir: path("../dist/desktop"), emptyOutDir: true, target: "safari16" },
});
