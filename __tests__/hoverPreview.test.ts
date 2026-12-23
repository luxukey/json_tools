import { afterEach, describe, expect, it, vi } from "vitest";
import { HoverProvider, HOVER_LANGUAGE_IDS } from "../src/lib/editor/handler/hoverProvider";
import {
  colorPreviewer,
  formatPreviewColor,
  parsePreviewColor,
} from "../src/lib/preview/color";
import { decodePreviewBase64 } from "../src/lib/preview/base64";
import { parsePreviewDate, datePreviewer, formatRelativeDuration } from "../src/lib/preview/date";
import { imagePreviewer } from "../src/lib/preview/image";
import {
  generatePreview,
  generatePreviewFromLine,
  generatePreviewFromToken,
  previewValueString,
} from "../src/lib/preview/index";
import { JWT_SIGNATURE_WARNING, decodePreviewJwt, jwtPreviewer } from "../src/lib/preview/jwt";
import { decodePreviewToken, decodeUnicodeEscapes, extractPreviewToken } from "../src/lib/preview/token";
import { unicodePreviewer } from "../src/lib/preview/unicode";
import { parsePreviewUrl, urlPreviewer } from "../src/lib/preview/url";

describe("color previews", () => {
  it("parses hex, rgb, hsl, modern syntax and named colors", () => {
    expect(parsePreviewColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parsePreviewColor("#336699")).toEqual({ r: 51, g: 102, b: 153, a: 1 });
    expect(parsePreviewColor("#33669980")).toMatchObject({ r: 51, g: 102, b: 153, a: 0.5 });
    expect(parsePreviewColor("#abcd")).toMatchObject({ r: 170, g: 187, b: 204, a: 0.87 });
    expect(parsePreviewColor("rgb(51, 102, 153)")).toEqual({ r: 51, g: 102, b: 153, a: 1 });
    expect(parsePreviewColor("rgba(51, 102, 153, 0.5)")).toEqual({ r: 51, g: 102, b: 153, a: 0.5 });
    expect(parsePreviewColor("rgb(51 102 153 / 50%)")).toEqual({ r: 51, g: 102, b: 153, a: 0.5 });
    expect(parsePreviewColor("hsl(210, 50%, 40%)")).toEqual({ r: 51, g: 102, b: 153, a: 1 });
    expect(parsePreviewColor("hsla(210, 50%, 40%, 0.5)")).toEqual({ r: 51, g: 102, b: 153, a: 0.5 });
    expect(parsePreviewColor("hsl(210 50% 40% / 50%)")).toEqual({ r: 51, g: 102, b: 153, a: 0.5 });
    expect(parsePreviewColor("hsl(0.5turn 100% 50%)")).toEqual({ r: 0, g: 255, b: 255, a: 1 });
    expect(parsePreviewColor("red")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parsePreviewColor("RebeccaPurple")).toEqual({ r: 102, g: 51, b: 153, a: 1 });
    expect(parsePreviewColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it("rejects invalid color strings", () => {
    for (const invalid of [
      "",
      "notacolor",
      "#12",
      "#12345",
      "rgb(1,2)",
      "rgb(1, 2, 3, 4, 5)",
      "rgb(1 2 3 4)",
      "rgb(1 2 3 / )",
      "hsl(210, 50, 40)",
      "hsl(abc, 50%, 40%)",
      "rgb(a, b, c)",
    ]) {
      expect(parsePreviewColor(invalid), invalid).toBeUndefined();
    }
  });

  it("formats colors and renders swatch table", async () => {
    const parsed = parsePreviewColor("hsl(210, 50%, 40%)")!;
    expect(formatPreviewColor(parsed)).toEqual({
      hex: "#336699",
      rgb: "rgb(51, 102, 153)",
      hsl: "hsl(210, 50%, 40%)",
    });
    expect(formatPreviewColor(parsePreviewColor("rgba(51, 102, 153, 0.5)")!)).toEqual({
      hex: "#33669980",
      rgb: "rgba(51, 102, 153, 0.5)",
      hsl: "hsla(210, 50%, 40%, 0.5)",
    });
    expect(formatPreviewColor(parsePreviewColor("transparent")!)).toEqual({
      hex: "#00000000",
      rgb: "rgba(0, 0, 0, 0)",
      hsl: "hsla(0, 0%, 0%, 0)",
    });
    expect(await colorPreviewer.detector("hsl(210, 50%, 40%)")).toBe(true);
    expect(await colorPreviewer.detector("nope")).toBe(false);
    const html = await colorPreviewer.generator("hsl(210, 50%, 40%)");
    const joined = Array.isArray(html) ? html.join("") : html;
    expect(joined).toContain("background-color:#336699;");
    expect(joined).toContain("#336699");
    expect(joined).toContain("rgb(51, 102, 153)");
    expect(joined).toContain("hsl(210, 50%, 40%)");
  });
});

describe("url previews", () => {
  it("parses http(s) and mailto URLs and rejects unsupported schemes", () => {
    const parts = parsePreviewUrl("https://example.com:8443/path/to?x=1&x=2&name=Ada#section");
    expect(parts).toEqual({
      protocol: "https:",
      host: "example.com",
      port: "8443",
      path: "/path/to",
      hash: "#section",
      params: [
        ["x", "1"],
        ["x", "2"],
        ["name", "Ada"],
      ],
    });
    expect(parsePreviewUrl("http://localhost:3000/")?.host).toBe("localhost");
    const mailto = parsePreviewUrl("mailto:ada@example.com?subject=Hello");
    expect(mailto?.protocol).toBe("mailto:");
    expect(mailto?.host).toBe("ada@example.com");
    expect(mailto?.params).toEqual([["subject", "Hello"]]);
    expect(parsePreviewUrl("ftp://example.com/file")).toBeUndefined();
    expect(parsePreviewUrl("javascript:alert(1)")).toBeUndefined();
    expect(parsePreviewUrl("http://")).toBeUndefined();
  });

  it("generates preview tables with query params", async () => {
    expect(await urlPreviewer.detector("https://example.com/a?x=1")).toBe(true);
    expect(await urlPreviewer.detector("not a url")).toBe(false);
    const html = await urlPreviewer.generator("https://example.com/a?x=1&y=two");
    const joined = Array.isArray(html) ? html.join("\n") : html;
    expect(joined).toContain("example.com");
    expect(joined).toContain("https:");
    expect(joined).toContain("Query");
    expect(joined).toContain("two");
    const mailHtml = await urlPreviewer.generator("mailto:ada@example.com?subject=Hello");
    expect(Array.isArray(mailHtml) ? mailHtml.join("") : mailHtml).toContain("ada@example.com");
  });
});

describe("date previews", () => {
  it("parses ISO dates, offsets and epoch timestamps", () => {
    expect(parsePreviewDate("2024-01-02")?.date.toISOString()).toBe("2024-01-02T00:00:00.000Z");
    expect(parsePreviewDate("2024-01-02T03:04:05Z")?.date.toISOString()).toBe("2024-01-02T03:04:05.000Z");
    expect(parsePreviewDate("2024-01-02T03:04:05.123+02:00")?.date.toISOString()).toBe(
      "2024-01-02T01:04:05.123Z",
    );
    expect(parsePreviewDate("2024-01-02 03:04:05")?.date.toISOString()).toBe("2024-01-02T03:04:05.000Z");
    expect(parsePreviewDate("2024-02-29")?.date.toISOString()).toBe("2024-02-29T00:00:00.000Z");
    expect(parsePreviewDate("1718703000")).toMatchObject({
      source: "timestamp",
      timestampSeconds: 1718703000,
    });
    expect(parsePreviewDate("1718703000")?.date.toISOString()).toBe(new Date(1718703000 * 1000).toISOString());
    expect(parsePreviewDate("1718703000000")?.date.getTime()).toBe(1718703000000);
    expect(parsePreviewDate("1718703000000")?.timestampSeconds).toBe(1718703000);
  });

  it("rejects invalid dates and out-of-range timestamps", () => {
    for (const invalid of [
      "",
      "2024-02-30",
      "2023-02-29",
      "2024-13-01",
      "2024-00-10",
      "2024-01-02T25:00:00Z",
      "2024-01-02T03:04:05+25:00",
      "4102444800001",
      "9999999999999",
      "171870300",
      "not a date",
    ]) {
      expect(parsePreviewDate(invalid), invalid).toBeUndefined();
    }
  });

  it("detects and generates date preview tables", async () => {
    expect(await datePreviewer.detector("2024-01-02T03:04:05Z")).toBe(true);
    expect(await datePreviewer.detector("1718703000")).toBe(true);
    expect(await datePreviewer.detector("hello")).toBe(false);
    const html = await datePreviewer.generator("2024-01-02T03:04:05Z");
    const joined = Array.isArray(html) ? html.join("") : html;
    expect(joined).toContain("2024-01-02T03:04:05.000Z");
    expect(joined).toContain(String(Math.floor(Date.UTC(2024, 0, 2, 3, 4, 5) / 1000)));
    expect(formatRelativeDuration(0)).toEqual({ past: true, duration: "0s" });
    expect(formatRelativeDuration(-90_000)).toEqual({ past: false, duration: "1m30s" });
  });
});

describe("base64 previews", () => {
  it("decodes valid UTF-8 base64 and base64url text", () => {
    expect(decodePreviewBase64("SGVsbG8sIOS4lueVjA==")).toBe("Hello, 世界");
    expect(decodePreviewBase64("5L2g5aW9")).toBe("你好");
    expect(decodePreviewBase64("dGVzdA==")).toBe("test");
    expect(decodePreviewBase64("SGVsbG8")).toBe("Hello");
  });

  it("rejects invalid base64, binary payloads and plain numbers", () => {
    for (const invalid of ["", "not-base64!", "12345", "////", "A", "abc", "===="]) {
      expect(decodePreviewBase64(invalid), invalid).toBeUndefined();
    }
  });

  it("generates decoded base64 previews", async () => {
    const detector = await import("../src/lib/preview/base64").then((m) => m.base64Previewer);
    expect(await detector.detector("SGVsbG8sIOS4lueVjA==")).toBe(true);
    expect(await detector.detector("not-base64!")).toBe(false);
    const html = await detector.generator("SGVsbG8sIOS4lueVjA==");
    const joined = Array.isArray(html) ? html.join("\n") : html;
    expect(joined).toContain("Hello, 世界");
    expect(joined.toLowerCase()).toContain("base64");
  });
});

describe("jwt previews", () => {
  const token =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiYWRtaW4iOnRydWUsImlhdCI6MTUxNjIzOTAyMn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

  it("decodes header, payload and signature", () => {
    const decoded = decodePreviewJwt(token);
    expect(decoded?.header).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decoded?.payload).toMatchObject({ sub: "1234567890", name: "John Doe", admin: true, iat: 1516239022 });
    expect(decoded?.signature).toBe("SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c");
  });

  it("rejects malformed tokens", () => {
    expect(decodePreviewJwt("not.a.jwt")).toBeUndefined();
    expect(decodePreviewJwt("eyJhbGciOiJIUzI1NiJ9.notjson.sig")).toBeUndefined();
    expect(decodePreviewJwt("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0")).toBeUndefined();
    // Payload is a JSON array, not an object
    const arrayPayload = btoa("[]").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(decodePreviewJwt(`eyJhbGciOiJIUzI1NiJ9.${arrayPayload}.sig`)).toBeUndefined();
  });

  it("generates preview with the signature warning", async () => {
    expect(await jwtPreviewer.detector(token)).toBe(true);
    expect(await jwtPreviewer.detector("hello")).toBe(false);
    const raw = await jwtPreviewer.generator(token);
    const joined = Array.isArray(raw) ? raw.join("\n") : raw;
    expect(joined).toContain(JWT_SIGNATURE_WARNING);
    expect(joined).toContain("签名未验证 (Signature not verified)");
    expect(joined).toContain("HS256");
    expect(joined).toContain("John Doe");
  });
});

describe("image data URI previews", () => {
  const pngDataUri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  it("accepts safe raster data URIs and escapes HTML attributes", async () => {
    expect(await imagePreviewer.detector(pngDataUri)).toBe(true);
    const html = await imagePreviewer.generator(pngDataUri);
    expect(html).toBe(`<img src="${pngDataUri}">`);

    const escaped = await imagePreviewer.generator('https://example.com/a.png?x=" onerror="alert(1)');
    expect(escaped).toContain("&quot;");
    expect(escaped).not.toContain('onerror="');
  });

  it("rejects SVG data URIs, other data URIs and unsafe URLs", async () => {
    const svgDataUri =
      "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(await imagePreviewer.detector(svgDataUri)).toBe(false);
    expect(await imagePreviewer.detector("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(await imagePreviewer.detector("https://example.com/page")).toBe(false);
    expect(await imagePreviewer.detector("javascript:alert(1)")).toBe(false);
    expect(await imagePreviewer.detector("data:image/png;base64,")).toBe(false);
  });

  it("accepts http(s) image extension URLs without network requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await imagePreviewer.detector("https://example.com/cat.png?size=2")).toBe(true);
    expect(await imagePreviewer.detector("http://localhost:3000/pic.WEBP")).toBe(true);
    expect(await imagePreviewer.detector("https://example.com/image")).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("unicode escape previews", () => {
  it("decodes escape sequences when raw source has them", async () => {
    expect(decodeUnicodeEscapes("\\u4e2d\\u6587")).toBe("中文");
    expect(decodeUnicodeEscapes("\\u{1F600}")).toBe("😀");
    expect(await unicodePreviewer.detector("中文", '"\\u4e2d\\u6587"')).toBe(true);
    expect(await unicodePreviewer.generator("中文", '"\\u4e2d\\u6587"')).toBe("中文");
    expect(await unicodePreviewer.detector("中文", "中文")).toBe(false);
    expect(await unicodePreviewer.detector("\\u4e2d\\u6587")).toBe(true);
    expect(await unicodePreviewer.generator("\\u4e2d\\u6587")).toBe("中文");
    expect(await unicodePreviewer.detector("\\u12", "\\u12")).toBe(false);
  });

  it("routes escaped strings through generatePreview", async () => {
    const html = await generatePreview("中文", '"\\u4e2d\\u6587"');
    expect(html).toBe("中文");
    const colorPreview = await previewValueString("#336699");
    const colorText = Array.isArray(colorPreview) ? colorPreview.join("") : colorPreview;
    expect(colorText).toContain("#336699");
    expect(await previewValueString("plain words")).toBeNull();
  });
});

describe("token extraction and line previews", () => {
  it("extracts quoted tokens with escapes", () => {
    const line = '  "hsl(210, 50%, 40%)"';
    const token = extractPreviewToken(line, 4);
    expect(token).toEqual({
      raw: '"hsl(210, 50%, 40%)"',
      value: "hsl(210, 50%, 40%)",
      startColumn: 3,
      endColumn: 3 + '"hsl(210, 50%, 40%)"'.length,
      quoted: true,
    });

    const doubleEscaped = 'const msg = "a\\"b";';
    const msgToken = extractPreviewToken(doubleEscaped, doubleEscaped.indexOf('\\"') + 1);
    expect(msgToken?.raw).toBe('"a\\"b"');
    expect(msgToken?.value).toBe('a"b');
    expect(msgToken?.quoted).toBe(true);

    const singleEscaped = "const s = 'it\\'s';";
    const singleToken = extractPreviewToken(singleEscaped, singleEscaped.indexOf("it"));
    expect(singleToken?.raw).toBe("'it\\'s'");
    expect(singleToken?.value).toBe("it's");
  });

  it("decodes unicode escapes inside quoted strings while retaining raw text", () => {
    const line = '"\\u4e2d\\u6587"';
    const token = extractPreviewToken(line, 2);
    expect(token?.raw).toBe(line);
    expect(token?.value).toBe("中文");
    expect(token?.quoted).toBe(true);
    expect(decodePreviewToken(line).value).toBe("中文");
  });

  it("extracts bare tokens and trims trailing punctuation", () => {
    const line = "visit https://example.com/a?b=1&c=2.";
    const token = extractPreviewToken(line, line.indexOf("https") + 1);
    expect(token?.raw).toBe("https://example.com/a?b=1&c=2");
    expect(token?.quoted).toBe(false);
    expect(token?.startColumn).toBe(line.indexOf("https") + 1);
    expect(token?.endColumn).toBe(line.indexOf("https") + 1 + "https://example.com/a?b=1&c=2".length);
    // Cursor on the trimmed trailing punctuation yields no token.
    expect(extractPreviewToken(line, line.length)).toBeNull();

    const jsonPair = '  "color": "#ff0000",';
    const colorToken = extractPreviewToken(jsonPair, jsonPair.indexOf("#") + 1);
    expect(colorToken?.raw).toBe('"#ff0000"');
    expect(colorToken?.value).toBe("#ff0000");

    const hslLine = "color: hsl(210, 50%, 40%);";
    const hslToken = extractPreviewToken(hslLine, hslLine.indexOf("50%") + 1);
    expect(hslToken?.raw).toBe("hsl(210, 50%, 40%)");
    expect(hslToken?.value).toBe("hsl(210, 50%, 40%)");
    expect(hslToken?.startColumn).toBe(hslLine.indexOf("hsl") + 1);

    const bareEscapeLine = "msg=\\u4e2d\\u6587";
    const escapeToken = extractPreviewToken(bareEscapeLine, bareEscapeLine.indexOf("\\u") + 1);
    expect(escapeToken?.raw).toBe("\\u4e2d\\u6587");
    expect(escapeToken?.value).toBe("中文");
  });

  it("extracts bare image data URIs containing commas", () => {
    const line = "img data:image/png;base64,aGVsbG8= done";
    const token = extractPreviewToken(line, line.indexOf("base64") + 1);
    expect(token?.raw).toBe("data:image/png;base64,aGVsbG8=");
  });

  it("returns null for empty lines, whitespace and delimiters", () => {
    expect(extractPreviewToken("", 1)).toBeNull();
    expect(extractPreviewToken("   ", 2)).toBeNull();
    expect(extractPreviewToken("a, b", 2)).toBeNull();
    expect(extractPreviewToken("plain words", 1)).not.toBeNull();
  });

  it("generates previews from tokens and lines with hover ranges", async () => {
    const hsl = await generatePreviewFromToken('"hsl(210, 50%, 40%)"');
    const hslText = Array.isArray(hsl) ? hsl.join("") : hsl;
    expect(hslText).toContain("#336699");

    const unicode = await generatePreviewFromToken('"\\u4e2d\\u6587"');
    expect(unicode).toBe("中文");

    const line = "request url=https://example.com/path?q=1 color=#336699";
    const urlResult = await generatePreviewFromLine(line, line.indexOf("https") + 1);
    expect(urlResult?.token.raw).toBe("https://example.com/path?q=1");
    const urlText = Array.isArray(urlResult?.preview) ? urlResult!.preview.join("") : urlResult?.preview;
    expect(urlText).toContain("example.com");

    const colorResult = await generatePreviewFromLine(line, line.indexOf("#336699") + 1);
    expect(colorResult?.token.raw).toBe("#336699");
    const colorText = Array.isArray(colorResult?.preview) ? colorResult!.preview.join("") : colorResult?.preview;
    expect(colorText).toContain("background-color:#336699;");

    const base64Line = 'payload = "aGVsbG8="';
    const b64Result = await generatePreviewFromLine(base64Line, base64Line.indexOf("aGVsbG8") + 1);
    const b64Text = Array.isArray(b64Result?.preview) ? b64Result!.preview.join("\n") : b64Result?.preview;
    expect(b64Text).toContain("hello");

    expect(await generatePreviewFromLine("    ", 2)).toBeNull();
  });
});

describe("HoverProvider", () => {
  afterEach(() => {
    delete (window as unknown as { monacoApi?: unknown }).monacoApi;
    vi.restoreAllMocks();
  });

  function installMonacoMock() {
    const providers = new Map<string, Array<{ provideHover: (...args: any[]) => Promise<any> }>>();
    const disposed: string[] = [];
    const registerHoverProvider = vi.fn((languageId: string, provider: { provideHover: (...args: any[]) => Promise<any> }) => {
      const list = providers.get(languageId) ?? [];
      list.push(provider);
      providers.set(languageId, list);
      return {
        dispose: () => {
          disposed.push(languageId);
        },
      };
    });
    (window as unknown as { monacoApi: unknown }).monacoApi = {
      Raw: {
        languages: { registerHoverProvider },
      },
    };
    return { providers, disposed, registerHoverProvider };
  }

  it("registers for all supported language ids by default", () => {
    const mock = installMonacoMock();
    const wrapper = { getNodeAtPosition: () => undefined } as any;
    const hover = new HoverProvider(wrapper);
    expect(mock.registerHoverProvider.mock.calls.map((call) => call[0])).toEqual([...HOVER_LANGUAGE_IDS]);
    expect(HOVER_LANGUAGE_IDS).toContain("json");
    expect(HOVER_LANGUAGE_IDS).toContain("plaintext");
    hover.dispose();
    expect(mock.disposed.sort()).toEqual([...HOVER_LANGUAGE_IDS].sort());
  });

  it("previews tree nodes and ignores keys", async () => {
    const mock = installMonacoMock();
    const nodeWrapper = {
      getNodeAtPosition: () => ({
        target: "value",
        node: { type: "string", value: "#ff0000", rawValue: '"#ff0000"' },
      }),
    } as any;
    new HoverProvider(nodeWrapper, { languages: ["json"] });
    const provider = mock.providers.get("json")![0];
    const result = await provider.provideHover({} as any, { lineNumber: 1, column: 2 });
    expect(result.contents[0].value).toContain("#ff0000");
    expect(result.range).toBeUndefined();

    const keyWrapper = {
      getNodeAtPosition: () => ({
        target: "key",
        node: { type: "string", value: "color", rawValue: '"color"' },
      }),
    } as any;
    new HoverProvider(keyWrapper, { languages: ["json"] });
    const keyProvider = mock.providers.get("json")![1];
    expect(await keyProvider.provideHover({} as any, { lineNumber: 1, column: 2 })).toBeUndefined();
  });

  it("falls back to line token extraction for non-JSON models and returns a range", async () => {
    const mock = installMonacoMock();
    const wrapper = { getNodeAtPosition: () => undefined } as any;
    new HoverProvider(wrapper, { languages: ["plaintext"] });
    const provider = mock.providers.get("plaintext")![0];
    const line = "color: hsl(210, 50%, 40%);";
    const column = line.indexOf("50%") + 1;
    const model = { getLineContent: (lineNumber: number) => (lineNumber === 1 ? line : "") } as any;
    const result = await provider.provideHover(model, { lineNumber: 1, column });
    const joined = result.contents.map((item: any) => item.value).join("").replace(/<[^>]+>/g, " ");
    expect(joined).toContain("#336699");
    expect(result.range).toEqual({
      startLineNumber: 1,
      startColumn: line.indexOf("hsl") + 1,
      endLineNumber: 1,
      endColumn: line.indexOf("hsl") + 1 + "hsl(210, 50%, 40%)".length,
    });
    expect(await provider.provideHover(model, { lineNumber: 1, column: 1 })).toBeUndefined();
  });

  it("is idempotent for the same editor wrapper", () => {
    const mock = installMonacoMock();
    const wrapper = { getNodeAtPosition: () => undefined } as any;
    new HoverProvider(wrapper, { languages: ["json", "plaintext"] });
    new HoverProvider(wrapper, { languages: ["json", "plaintext"] });
    expect(mock.registerHoverProvider).toHaveBeenCalledTimes(4);
    expect(mock.disposed).toEqual(["json", "plaintext"]);
  });
});
