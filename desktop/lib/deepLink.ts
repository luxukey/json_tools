export interface DeepLinkConfig {
  text?: string;
  textUrl?: string;
  rightText?: string;
  rightTextUrl?: string;
  lang?: string;
  ui?: "viewer" | "editor";
  command?: string;
  yq?: string;
  jsonpath?: string;
  nest?: boolean;
  autoFormat?: boolean;
}

export interface DeepLinkParseResult {
  config: DeepLinkConfig;
  errors: string[];
  warnings: string[];
}

export interface DeepLinkCommands {
  format?: boolean;
  minify?: boolean;
  sort?: boolean;
  compact?: boolean;
  compare?: boolean;
  yq?: string;
  jsonpath?: string;
}

export interface ResolvedDeepLinkSession {
  leftText?: string;
  rightText?: string;
  language?: string;
  viewerMode: boolean;
  ui: "viewer" | "editor";
  commands: DeepLinkCommands;
  autoFormat: boolean;
  shouldCompare: boolean;
  nest: boolean;
  errors: string[];
  warnings: string[];
}

export interface ResolveDeepLinkOptions {
  maxTextChars?: number;
}

export const MAX_DEEP_LINK_TEXT_CHARS = 200_000;

export const DEFAULT_DEEP_LINK_BASE_URL = "https://json4u.com/editor";

export const DEEP_LINK_COMMANDS = ["format", "minify", "sort", "compact", "compare", "yq", "jsonpath"] as const;

export type DeepLinkCommand = (typeof DEEP_LINK_COMMANDS)[number];

export const DEEP_LINK_LANGUAGE_IDS = [
  "json",
  "yaml",
  "toml",
  "csv",
  "jsonl",
  "python",
  "javascript",
  "plaintext",
] as const;

const KNOWN_PARAMS = new Set([
  "text",
  "textUrl",
  "rightText",
  "rightTextUrl",
  "lang",
  "ui",
  "command",
  "yq",
  "jsonpath",
  "nest",
  "autoFormat",
]);

const LANGUAGE_ALIASES: Record<string, string> = {
  json: "json",
  jsonc: "json",
  json5: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "jsonl",
  ndjson: "jsonl",
  python: "python",
  py: "python",
  "python-dict": "python",
  javascript: "javascript",
  js: "javascript",
  "js-object": "javascript",
  plaintext: "plaintext",
  text: "plaintext",
  txt: "plaintext",
  plain: "plaintext",
};

/** Map language aliases to canonical editor language ids. Returns undefined for unknown values. */
export function normalizeDeepLinkLanguage(lang: string | undefined): string | undefined {
  if (!lang) return undefined;
  return LANGUAGE_ALIASES[lang.trim().toLowerCase()];
}

function isAllowedCommand(value: string): value is DeepLinkCommand {
  return (DEEP_LINK_COMMANDS as readonly string[]).includes(value);
}

function parseBoolean(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no") return false;
  return undefined;
}

type HttpUrlCheck =
  | { ok: true; url: string; warning?: string }
  | { ok: false; error: string };

function checkHttpUrl(raw: string, label: string): HttpUrlCheck {
  const value = raw.trim();
  if (!value) return { ok: false, error: `${label} is empty` };
  if (value.startsWith("//")) {
    return { ok: false, error: `${label} must not be protocol-relative` };
  }
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (!scheme) {
    return { ok: false, error: `${label} must be an absolute http(s) URL` };
  }
  const protocol = scheme[1].toLowerCase();
  if (protocol !== "http" && protocol !== "https") {
    return { ok: false, error: `${label} uses unsupported protocol: ${protocol}` };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: `${label} is not a valid URL` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `${label} uses unsupported protocol: ${parsed.protocol.replace(/:$/, "")}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: true, url: value, warning: `${label} contains credentials` };
  }
  return { ok: true, url: value };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function splitQueryAndHash(input: string): { error?: string; query: string; hashQuery: string; warnings: string[] } {
  const trimmed = input.trim();
  const warnings: string[] = [];

  if (/^\/\//.test(trimmed)) {
    return { error: "Protocol-relative URLs are not allowed", query: "", hashQuery: "", warnings };
  }

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (scheme) {
    const protocol = scheme[1].toLowerCase();
    if (protocol !== "http" && protocol !== "https") {
      return { error: `Unsupported URL protocol: ${protocol}`, query: "", hashQuery: "", warnings };
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { error: "Invalid URL", query: "", hashQuery: "", warnings };
    }
    if (parsed.username || parsed.password) {
      warnings.push("URL contains credentials");
    }
    const search = parsed.search.startsWith("?") ? parsed.search.slice(1) : "";
    const hash = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : "";
    return { query: search, hashQuery: extractHashQuery(hash), warnings };
  }

  const hashIndex = trimmed.indexOf("#");
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : "";
  const questionIndex = beforeHash.indexOf("?");
  if (questionIndex >= 0) {
    return { query: beforeHash.slice(questionIndex + 1), hashQuery: extractHashQuery(hash), warnings };
  }
  if (beforeHash === "") {
    return { query: "", hashQuery: extractHashQuery(hash), warnings };
  }
  // Bare query string such as "text=hello&lang=json".
  if (beforeHash.includes("=")) {
    return { query: beforeHash, hashQuery: extractHashQuery(hash), warnings };
  }
  // Relative path without a query string behaves like a base URL.
  if (beforeHash.startsWith("/") || beforeHash.includes("/")) {
    return { query: "", hashQuery: extractHashQuery(hash), warnings };
  }
  return { error: "Invalid deep link: not a URL or query string", query: "", hashQuery: "", warnings };
}

function extractHashQuery(hash: string): string {
  if (!hash) return "";
  const questionIndex = hash.indexOf("?");
  if (questionIndex >= 0) return hash.slice(questionIndex + 1);
  if (hash.includes("=")) return hash;
  return "";
}

export function parseDeepLink(input: string): DeepLinkParseResult {
  const config: DeepLinkConfig = {};
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof input !== "string" || input.trim() === "") {
    return { config, errors, warnings };
  }

  const split = splitQueryAndHash(input);
  errors.push(...(split.error ? [split.error] : []));
  warnings.push(...split.warnings);
  if (split.error) {
    return { config, errors, warnings };
  }

  const params = new Map<string, string>();
  const collect = (query: string) => {
    if (!query) return;
    // URLSearchParams never throws on malformed percent escapes; they stay literal.
    const searchParams = new URLSearchParams(query);
    searchParams.forEach((value, key) => {
      params.set(key, value);
    });
  };
  collect(split.query);
  collect(split.hashQuery);

  for (const [key, value] of params) {
    if (!KNOWN_PARAMS.has(key)) {
      warnings.push(`Unknown parameter: ${key}`);
      continue;
    }
    switch (key) {
      case "text":
        if (value.length > MAX_DEEP_LINK_TEXT_CHARS) {
          errors.push(`text exceeds maximum length of ${MAX_DEEP_LINK_TEXT_CHARS} characters`);
        } else {
          config.text = value;
        }
        break;
      case "rightText":
        if (value.length > MAX_DEEP_LINK_TEXT_CHARS) {
          errors.push(`rightText exceeds maximum length of ${MAX_DEEP_LINK_TEXT_CHARS} characters`);
        } else {
          config.rightText = value;
        }
        break;
      case "textUrl": {
        const checked = checkHttpUrl(value, "textUrl");
        if (!checked.ok) {
          errors.push(checked.error);
        } else {
          config.textUrl = checked.url;
          if (checked.warning) warnings.push(checked.warning);
        }
        break;
      }
      case "rightTextUrl": {
        const checked = checkHttpUrl(value, "rightTextUrl");
        if (!checked.ok) {
          errors.push(checked.error);
        } else {
          config.rightTextUrl = checked.url;
          if (checked.warning) warnings.push(checked.warning);
        }
        break;
      }
      case "lang": {
        const normalized = value.trim().toLowerCase();
        if (normalized) config.lang = normalized;
        break;
      }
      case "ui": {
        const normalized = value.trim().toLowerCase();
        if (normalized === "viewer" || normalized === "editor") {
          config.ui = normalized;
        } else {
          warnings.push(`Unsupported ui value: ${value}`);
        }
        break;
      }
      case "command": {
        const normalized = value.trim().toLowerCase();
        if (isAllowedCommand(normalized)) {
          config.command = normalized;
        } else {
          warnings.push(`Unsupported command: ${value}`);
        }
        break;
      }
      case "yq":
        if (value.length > 0) config.yq = value;
        break;
      case "jsonpath":
        if (value.length > 0) config.jsonpath = value;
        break;
      case "nest":
      case "autoFormat": {
        const parsedBool = parseBoolean(value);
        if (parsedBool === undefined) {
          warnings.push(`Invalid boolean value for ${key}: ${value}`);
        } else {
          config[key] = parsedBool;
        }
        break;
      }
    }
  }

  return { config, errors, warnings };
}

const BUILD_ORDER: (keyof DeepLinkConfig)[] = [
  "text",
  "textUrl",
  "rightText",
  "rightTextUrl",
  "lang",
  "ui",
  "command",
  "yq",
  "jsonpath",
  "nest",
  "autoFormat",
];

export function buildDeepLink(config: DeepLinkConfig, baseUrl: string = DEFAULT_DEEP_LINK_BASE_URL): string {
  const params = new URLSearchParams();
  for (const key of BUILD_ORDER) {
    const value = config[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      if (value.length === 0) continue;
      params.append(key, value);
    } else if (typeof value === "boolean") {
      params.append(key, value ? "1" : "0");
    }
  }
  const query = params.toString();
  const base = baseUrl ?? DEFAULT_DEEP_LINK_BASE_URL;
  if (!query) return base;
  const hashIndex = base.indexOf("#");
  const beforeHash = hashIndex >= 0 ? base.slice(0, hashIndex) : base;
  const hash = hashIndex >= 0 ? base.slice(hashIndex) : "";
  let separator = "?";
  if (beforeHash.includes("?")) {
    separator = beforeHash.endsWith("?") || beforeHash.endsWith("&") ? "" : "&";
  }
  return `${beforeHash}${separator}${query}${hash}`;
}

function truncateWithWarning(text: string, maxChars: number, label: string, warnings: string[]): string {
  if (text.length <= maxChars) return text;
  warnings.push(`${label} truncated to ${maxChars} characters (was ${text.length})`);
  return text.slice(0, maxChars);
}

async function fetchSide(
  url: string,
  label: string,
  fetcher: (url: string) => Promise<string>,
  maxChars: number,
  errors: string[],
  warnings: string[],
): Promise<string | undefined> {
  const checked = checkHttpUrl(url, label);
  if (!checked.ok) {
    errors.push(checked.error);
    return undefined;
  }
  if (checked.warning) warnings.push(checked.warning);

  let content: unknown;
  try {
    content = await fetcher(checked.url);
  } catch (error) {
    errors.push(`Failed to fetch ${label}: ${errorMessage(error)}`);
    return undefined;
  }
  if (typeof content !== "string") {
    errors.push(`Failed to fetch ${label}: response is not text`);
    return undefined;
  }
  return truncateWithWarning(content, maxChars, label, warnings);
}

export async function resolveDeepLinkSession(
  parsed: DeepLinkParseResult,
  fetcher: (url: string) => Promise<string>,
  options?: ResolveDeepLinkOptions,
): Promise<ResolvedDeepLinkSession> {
  const config = parsed?.config ?? {};
  const errors = [...(parsed?.errors ?? [])];
  const warnings = [...(parsed?.warnings ?? [])];
  const requestedMax = options?.maxTextChars;
  const maxChars =
    typeof requestedMax === "number" && Number.isFinite(requestedMax)
      ? Math.max(0, Math.floor(requestedMax))
      : MAX_DEEP_LINK_TEXT_CHARS;

  let leftText: string | undefined;
  if (config.text !== undefined) {
    leftText = truncateWithWarning(config.text, maxChars, "text", warnings);
  } else if (config.textUrl !== undefined) {
    leftText = await fetchSide(config.textUrl, "textUrl", fetcher, maxChars, errors, warnings);
  }

  let rightText: string | undefined;
  if (config.rightText !== undefined) {
    rightText = truncateWithWarning(config.rightText, maxChars, "rightText", warnings);
  } else if (config.rightTextUrl !== undefined) {
    rightText = await fetchSide(config.rightTextUrl, "rightTextUrl", fetcher, maxChars, errors, warnings);
  }

  let language: string | undefined;
  if (config.lang !== undefined && config.lang.trim() !== "") {
    language = normalizeDeepLinkLanguage(config.lang);
    if (!language) warnings.push(`Unsupported language: ${config.lang}`);
  }

  let ui: "viewer" | "editor" = "editor";
  if (config.ui === "viewer" || config.ui === "editor") {
    ui = config.ui;
  } else if (config.ui !== undefined) {
    warnings.push(`Unsupported ui value: ${String(config.ui)}`);
  }
  const viewerMode = ui === "viewer";

  const commands: DeepLinkCommands = {};
  let hasCompareCommand = false;
  if (config.command !== undefined) {
    const command = config.command.trim().toLowerCase();
    if (isAllowedCommand(command)) {
      if (command === "compare") {
        commands.compare = true;
        hasCompareCommand = true;
      } else if (command === "yq" || command === "jsonpath") {
        // The expression itself is attached below.
      } else {
        commands[command] = true;
      }
    } else {
      warnings.push(`Unsupported command: ${config.command}`);
    }
  }
  if (config.yq !== undefined && config.yq.length > 0) {
    commands.yq = config.yq;
  } else if (config.command?.trim().toLowerCase() === "yq") {
    warnings.push("command yq requires a yq expression");
  }
  if (config.jsonpath !== undefined && config.jsonpath.length > 0) {
    commands.jsonpath = config.jsonpath;
  } else if (config.command?.trim().toLowerCase() === "jsonpath") {
    warnings.push("command jsonpath requires a jsonpath expression");
  }

  const shouldCompare =
    hasCompareCommand || config.rightText !== undefined || config.rightTextUrl !== undefined;

  return {
    leftText,
    rightText,
    language,
    viewerMode,
    ui,
    commands,
    autoFormat: config.autoFormat === true,
    shouldCompare,
    nest: config.nest === true,
    errors,
    warnings,
  };
}
