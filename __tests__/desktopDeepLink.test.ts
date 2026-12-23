import { describe, expect, it, vi } from "vitest";
import {
  MAX_DEEP_LINK_TEXT_CHARS,
  buildDeepLink,
  normalizeDeepLinkLanguage,
  parseDeepLink,
  resolveDeepLinkSession,
} from "../desktop/lib/deepLink";

describe("parseDeepLink", () => {
  it("returns empty config for empty input", () => {
    expect(parseDeepLink("")).toEqual({ config: {}, errors: [], warnings: [] });
    expect(parseDeepLink("   ")).toEqual({ config: {}, errors: [], warnings: [] });
  });

  it("parses all supported query parameters and decodes unicode, newlines and plus signs", () => {
    const text = '{"message":"你好 + world"}\nline two';
    const params = new URLSearchParams();
    params.set("text", text);
    params.set("rightText", "right side");
    params.set("lang", "yaml");
    params.set("ui", "viewer");
    params.set("command", "format");
    params.set("yq", ".services[]");
    params.set("jsonpath", "$.items[0]");
    params.set("nest", "true");
    params.set("autoFormat", "1");
    const result = parseDeepLink(`https://json4u.com/editor?${params.toString()}`);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.config).toEqual({
      text,
      rightText: "right side",
      lang: "yaml",
      ui: "viewer",
      command: "format",
      yq: ".services[]",
      jsonpath: "$.items[0]",
      nest: true,
      autoFormat: true,
    });
  });

  it("parses hash queries and lets hash params override query params", () => {
    const fromHash = parseDeepLink("https://json4u.com/editor#text=hello&lang=json");
    expect(fromHash.errors).toEqual([]);
    expect(fromHash.config.text).toBe("hello");
    expect(fromHash.config.lang).toBe("json");

    const hashWithQuestion = parseDeepLink("https://json4u.com/editor#/compare?text=abc&command=compare");
    expect(hashWithQuestion.config.text).toBe("abc");
    expect(hashWithQuestion.config.command).toBe("compare");

    const override = parseDeepLink("https://json4u.com/editor?text=first&lang=json#text=second&lang=yaml");
    expect(override.config.text).toBe("second");
    expect(override.config.lang).toBe("yaml");
  });

  it("parses bare query strings and plus encoding", () => {
    const result = parseDeepLink("text=hello+world&lang=yml");
    expect(result.errors).toEqual([]);
    expect(result.config.text).toBe("hello world");
    expect(result.config.lang).toBe("yml");

    const plus = parseDeepLink("https://json4u.com/?text=hello%2Bworld%0A%E4%B8%AD%E6%96%87");
    expect(plus.config.text).toBe("hello+world\n中文");
  });

  it("does not throw on malformed percent escapes", () => {
    const result = parseDeepLink("https://json4u.com/?text=100%25%20ok&bad=%E0%A4%A");
    expect(result.errors).toEqual([]);
    expect(result.config.text).toBe("100% ok");
    expect(result.warnings.some((warning) => warning.includes("bad"))).toBe(true);
  });

  it("accepts valid http(s) text URLs including localhost and warns about credentials", () => {
    const ok = parseDeepLink(
      "https://json4u.com/?textUrl=http%3A%2F%2Flocalhost%3A3000%2Fdata.json&rightTextUrl=https://example.com/right.json",
    );
    expect(ok.errors).toEqual([]);
    expect(ok.config.textUrl).toBe("http://localhost:3000/data.json");
    expect(ok.config.rightTextUrl).toBe("https://example.com/right.json");

    const creds = parseDeepLink("https://user:pass@json4u.com/#text=hi");
    expect(creds.config.text).toBe("hi");
    expect(creds.warnings.some((warning) => /credential/i.test(warning))).toBe(true);
  });

  it("rejects unsafe URL protocols and protocol-relative URLs", () => {
    for (const input of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "//evil.example/?text=hi",
    ]) {
      const result = parseDeepLink(input);
      expect(result.errors.length, input).toBeGreaterThan(0);
      expect(result.config.text, input).toBeUndefined();
    }

    for (const badUrl of [
      "javascript:alert(1)",
      "data:text/plain,hello",
      "file:///etc/passwd",
      "//evil.example/data.json",
      "/relative/data.json",
    ]) {
      const result = parseDeepLink(`https://json4u.com/?textUrl=${encodeURIComponent(badUrl)}`);
      expect(result.errors.length, badUrl).toBeGreaterThan(0);
      expect(result.config.textUrl, badUrl).toBeUndefined();
    }

    const credsUrl = parseDeepLink(
      `https://json4u.com/?textUrl=${encodeURIComponent("https://user:pass@example.com/data.json")}`,
    );
    expect(credsUrl.errors).toEqual([]);
    expect(credsUrl.config.textUrl).toBe("https://user:pass@example.com/data.json");
    expect(credsUrl.warnings.some((warning) => /credential/i.test(warning))).toBe(true);

    const badRight = parseDeepLink(`https://json4u.com/?rightTextUrl=${encodeURIComponent("data:application/json,{}")}`);
    expect(badRight.errors.length).toBeGreaterThan(0);
    expect(badRight.config.rightTextUrl).toBeUndefined();
  });

  it("validates ui and command allowlists with warnings", () => {
    const format = parseDeepLink("https://json4u.com/?ui=editor&command=FORMAT");
    expect(format.errors).toEqual([]);
    expect(format.config.ui).toBe("editor");
    expect(format.config.command).toBe("format");

    const badUi = parseDeepLink("https://json4u.com/?ui=zen");
    expect(badUi.config.ui).toBeUndefined();
    expect(badUi.warnings.length).toBeGreaterThan(0);

    const badCommand = parseDeepLink("https://json4u.com/?command=delete");
    expect(badCommand.config.command).toBeUndefined();
    expect(badCommand.warnings.length).toBeGreaterThan(0);

    for (const command of ["format", "minify", "sort", "compact", "compare", "yq", "jsonpath"]) {
      const parsed = parseDeepLink(`https://json4u.com/?command=${command}`);
      expect(parsed.config.command, command).toBe(command);
      expect(parsed.warnings, command).toEqual([]);
    }
  });

  it("parses boolean flags and warns on invalid values", () => {
    for (const truthy of ["1", "true", "YES"]) {
      expect(parseDeepLink(`https://json4u.com/?nest=${truthy}`).config.nest).toBe(true);
    }
    for (const falsy of ["0", "false", "no"]) {
      expect(parseDeepLink(`https://json4u.com/?autoFormat=${falsy}`).config.autoFormat).toBe(false);
    }
    const invalid = parseDeepLink("https://json4u.com/?nest=maybe");
    expect(invalid.config.nest).toBeUndefined();
    expect(invalid.warnings.length).toBeGreaterThan(0);
  });

  it("warns on unknown params", () => {
    const result = parseDeepLink("https://json4u.com/?text=hi&mystery=1");
    expect(result.config.text).toBe("hi");
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes("mystery"))).toBe(true);
  });

  it("rejects text exceeding the maximum length", () => {
    const tooLong = "a".repeat(MAX_DEEP_LINK_TEXT_CHARS + 1);
    const result = parseDeepLink(`https://json4u.com/?text=${tooLong}`);
    expect(result.errors.some((error) => /text/i.test(error))).toBe(true);
    expect(result.config.text).toBeUndefined();

    const tooLongRight = parseDeepLink(`https://json4u.com/?rightText=${tooLong}`);
    expect(tooLongRight.errors.length).toBeGreaterThan(0);
    expect(tooLongRight.config.rightText).toBeUndefined();
  });
});

describe("buildDeepLink", () => {
  it("builds links in stable order and roundtrips through parseDeepLink", () => {
    const config = {
      rightTextUrl: "https://example.com/right.json",
      autoFormat: true,
      command: "yq",
      text: '{"msg":"你好 + world"}\nline2',
      jsonpath: "$.a",
      rightText: "right",
      yq: ".a",
      lang: "yaml",
      ui: "viewer" as const,
      nest: false,
    };
    const url = buildDeepLink(config, "https://json4u.com/editor");
    const parsed = parseDeepLink(url);
    expect(parsed.errors).toEqual([]);
    expect(parsed.config).toEqual(config);

    const query = url.slice(url.indexOf("?") + 1);
    const order = ["text=", "rightText=", "rightTextUrl=", "lang=", "ui=", "command=", "yq=", "jsonpath=", "nest=", "autoFormat="];
    const positions = order.map((key) => query.indexOf(key));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(query).toContain("nest=0");
    expect(query).toContain("autoFormat=1");
  });

  it("respects existing query strings and hash fragments on the base URL", () => {
    expect(buildDeepLink({ text: "hi" })).toBe("https://json4u.com/editor?text=hi");
    expect(buildDeepLink({ text: "hi" }, "https://json4u.com/editor?foo=1#frag")).toBe(
      "https://json4u.com/editor?foo=1&text=hi#frag",
    );
    expect(buildDeepLink({ text: "hi" }, "https://json4u.com/editor?foo=1")).toBe(
      "https://json4u.com/editor?foo=1&text=hi",
    );
    expect(buildDeepLink({ text: "hi" }, "https://json4u.com/editor?")).toBe("https://json4u.com/editor?text=hi");
    expect(buildDeepLink({}, "https://json4u.com/editor")).toBe("https://json4u.com/editor");
    expect(buildDeepLink({ text: "", lang: undefined }, "https://json4u.com/editor")).toBe("https://json4u.com/editor");
  });
});

describe("normalizeDeepLinkLanguage", () => {
  it("maps supported aliases and returns undefined for unknown languages", () => {
    expect(normalizeDeepLinkLanguage("JSON")).toBe("json");
    expect(normalizeDeepLinkLanguage("jsonc")).toBe("json");
    expect(normalizeDeepLinkLanguage("yml")).toBe("yaml");
    expect(normalizeDeepLinkLanguage("toml")).toBe("toml");
    expect(normalizeDeepLinkLanguage("csv")).toBe("csv");
    expect(normalizeDeepLinkLanguage("ndjson")).toBe("jsonl");
    expect(normalizeDeepLinkLanguage("py")).toBe("python");
    expect(normalizeDeepLinkLanguage("python-dict")).toBe("python");
    expect(normalizeDeepLinkLanguage("js")).toBe("javascript");
    expect(normalizeDeepLinkLanguage("js-object")).toBe("javascript");
    expect(normalizeDeepLinkLanguage("text")).toBe("plaintext");
    expect(normalizeDeepLinkLanguage("txt")).toBe("plaintext");
    expect(normalizeDeepLinkLanguage("plaintext")).toBe("plaintext");
    expect(normalizeDeepLinkLanguage("brainfuck")).toBeUndefined();
    expect(normalizeDeepLinkLanguage(undefined)).toBeUndefined();
  });
});

describe("resolveDeepLinkSession", () => {
  it("prefers text over textUrl and does not fetch when inline text exists", async () => {
    const fetcher = vi.fn(async () => "fetched");
    const parsed = parseDeepLink("https://json4u.com/?text=inline&textUrl=https://example.com/a.json&lang=yml");
    const session = await resolveDeepLinkSession(parsed, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    expect(session.leftText).toBe("inline");
    expect(session.language).toBe("yaml");
    expect(session.errors).toEqual([]);
    expect(session.viewerMode).toBe(false);
    expect(session.shouldCompare).toBe(false);
    expect(session.ui).toBe("editor");
  });

  it("prefers rightText over rightTextUrl and detects compare mode", async () => {
    const fetcher = vi.fn(async () => "fetched");
    const parsed = parseDeepLink(
      "https://json4u.com/?text=left&rightText=right&rightTextUrl=https://example.com/r.json",
    );
    const session = await resolveDeepLinkSession(parsed, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    expect(session.leftText).toBe("left");
    expect(session.rightText).toBe("right");
    expect(session.shouldCompare).toBe(true);
    expect(session.commands.compare).toBeUndefined();
  });

  it("fetches textUrl and rightTextUrl with the injected fetcher", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      calls.push(url);
      return url.includes("left") ? '{"left":true}' : '{"right":true}';
    });
    const parsed = parseDeepLink(
      "https://json4u.com/?command=compare&textUrl=https%3A%2F%2Fexample.com%2Fleft.json&rightTextUrl=https%3A%2F%2Fexample.com%2Fright.json",
    );
    const session = await resolveDeepLinkSession(parsed, fetcher);
    expect(calls).toEqual(["https://example.com/left.json", "https://example.com/right.json"]);
    expect(session.leftText).toBe('{"left":true}');
    expect(session.rightText).toBe('{"right":true}');
    expect(session.shouldCompare).toBe(true);
    expect(session.commands.compare).toBe(true);
    expect(session.errors).toEqual([]);
  });

  it("captures fetch failures without throwing", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("left")) throw new Error("network down");
      return "right ok";
    });
    const parsed = parseDeepLink(
      "https://json4u.com/?textUrl=https%3A%2F%2Fexample.com%2Fleft.json&rightTextUrl=https%3A%2F%2Fexample.com%2Fright.json",
    );
    const session = await resolveDeepLinkSession(parsed, fetcher);
    expect(session.leftText).toBeUndefined();
    expect(session.rightText).toBe("right ok");
    expect(session.errors.some((error) => error.includes("network down"))).toBe(true);
    expect(session.shouldCompare).toBe(true);
  });

  it("treats non-text fetch results as errors", async () => {
    const fetcher = vi.fn(async () => 42 as unknown as string);
    const parsed = parseDeepLink("https://json4u.com/?textUrl=https%3A%2F%2Fexample.com%2Fa.json");
    const session = await resolveDeepLinkSession(parsed, fetcher);
    expect(session.leftText).toBeUndefined();
    expect(session.errors.length).toBeGreaterThan(0);
  });

  it("handles viewer mode, commands and yq/jsonpath expressions", async () => {
    const parsed = parseDeepLink(
      "https://json4u.com/?ui=viewer&command=format&yq=.services&jsonpath=$.a&nest=1&autoFormat=true",
    );
    const session = await resolveDeepLinkSession(parsed, async () => "");
    expect(session.viewerMode).toBe(true);
    expect(session.ui).toBe("viewer");
    expect(session.commands).toEqual({ format: true, yq: ".services", jsonpath: "$.a" });
    expect(session.nest).toBe(true);
    expect(session.autoFormat).toBe(true);

    const editorDefault = await resolveDeepLinkSession(
      parseDeepLink("https://json4u.com/?command=minify"),
      async () => "",
    );
    expect(editorDefault.viewerMode).toBe(false);
    expect(editorDefault.commands).toEqual({ minify: true });

    const compare = await resolveDeepLinkSession(
      parseDeepLink("https://json4u.com/?command=compare"),
      async () => "",
    );
    expect(compare.commands.compare).toBe(true);
    expect(compare.shouldCompare).toBe(true);

    const missingYq = await resolveDeepLinkSession(
      parseDeepLink("https://json4u.com/?command=yq"),
      async () => "",
    );
    expect(missingYq.warnings.some((warning) => /yq/i.test(warning))).toBe(true);
  });

  it("normalizes languages and warns for unsupported ones", async () => {
    const py = await resolveDeepLinkSession(parseDeepLink("https://json4u.com/?lang=py"), async () => "");
    expect(py.language).toBe("python");
    expect(py.warnings).toEqual([]);

    const unknown = await resolveDeepLinkSession(
      parseDeepLink("https://json4u.com/?lang=cobol"),
      async () => "",
    );
    expect(unknown.language).toBeUndefined();
    expect(unknown.warnings.some((warning) => /language/i.test(warning))).toBe(true);
  });

  it("guards inline and fetched text sizes with truncation warnings", async () => {
    const fetcher = vi.fn(async () => "abcdefghij");
    const parsed = parseDeepLink("https://json4u.com/?textUrl=https%3A%2F%2Fexample.com%2Fa.json");
    const session = await resolveDeepLinkSession(parsed, fetcher, { maxTextChars: 5 });
    expect(session.leftText).toBe("abcde");
    expect(session.warnings.some((warning) => /truncat/i.test(warning))).toBe(true);

    const inline = await resolveDeepLinkSession(
      { config: { text: "0123456789", rightText: "abcdef" }, errors: [], warnings: [] },
      async () => "",
      { maxTextChars: 4 },
    );
    expect(inline.leftText).toBe("0123");
    expect(inline.rightText).toBe("abcd");
    expect(inline.warnings.filter((warning) => /truncat/i.test(warning)).length).toBe(2);
  });

  it("propagates parse errors and warnings", async () => {
    const parsed = parseDeepLink(
      `https://json4u.com/?text=${"a".repeat(MAX_DEEP_LINK_TEXT_CHARS + 1)}&mystery=1`,
    );
    const session = await resolveDeepLinkSession(parsed, async () => "");
    expect(session.errors.length).toBeGreaterThan(0);
    expect(session.warnings.some((warning) => warning.includes("mystery"))).toBe(true);
    expect(session.leftText).toBeUndefined();
  });
});
