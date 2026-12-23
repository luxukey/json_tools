import { defaultConfig, type Config } from "@/lib/db/config";

const desktopDefaults: Config = {
  ...defaultConfig,
  rightPanelSize: 52,
  parseOptions: { ...defaultConfig.parseOptions, format: false, nest: false },
};

export function useConfigFromCookies() {
  return desktopDefaults;
}
