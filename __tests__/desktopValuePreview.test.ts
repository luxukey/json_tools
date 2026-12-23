import {
  JWT_WARNING,
  MAX_PREVIEW_IMAGE_BYTES,
  inspectValue,
  isSafeImageDataUri,
} from "../desktop/lib/valuePreview";

function base64Url(input: string | object): string {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function previewOf(value: string, kind: string) {
  return inspectValue(value).find((preview) => preview.kind === kind);
}

describe("desktop value preview", () => {
  test("decodes JWT header/payload and always warns signatures are not verified", () => {
    const header = { alg: "HS256", typ: "JWT" };
    const payload = { sub: "123", name: "测试", admin: true };
    const token = `${base64Url(header)}.${base64Url(payload)}.c2lnbmF0dXJl`;

    const previews = inspectValue(token);
    const jwt = previewOf(token, "jwt");
    expect(jwt).toBeDefined();
    expect(jwt!.warning).toBe(JWT_WARNING);
    expect(jwt!.warning).toBe("签名未验证 (Signature not verified)");
    expect(jwt!.kind).toBe("jwt");
    expect(jwt!.label.length).toBeGreaterThan(0);
    expect(jwt!.rendered).toContain("HS256");
    expect(jwt!.rendered).toContain("123");
    expect(jwt!.details).toMatchObject({
      alg: "HS256",
      header: JSON.stringify(header),
      payload: JSON.stringify(payload),
    });
    expect(previews.filter((preview) => preview.kind === "jwt")).toHaveLength(1);
    // JWT payloads should not also trigger base64.
    expect(previews.some((preview) => preview.kind === "base64")).toBe(false);

    // Warning applies even when the signature segment is empty.
    const unsigned = `${base64Url({ alg: "none", typ: "JWT" })}.${base64Url({ a: 1 })}.`;
    const unsignedPreview = previewOf(unsigned, "jwt");
    expect(unsignedPreview?.warning).toBe(JWT_WARNING);
    expect(unsignedPreview?.details).toMatchObject({
      alg: "none",
      header: JSON.stringify({ alg: "none", typ: "JWT" }),
      payload: JSON.stringify({ a: 1 }),
    });

    // Non-JWT dotted strings or non-object JSON payloads are ignored.
    expect(previewOf("a.b.c", "jwt")).toBeUndefined();
    expect(
      previewOf(`${base64Url({ typ: "JWT" })}.${base64Url({ sub: "1" })}`, "jwt"),
    ).toBeUndefined();
    expect(
      previewOf(
        `${base64Url(header)}.${base64Url("[1,2]")}.c2ln`,
        "jwt",
      ),
    ).toBeUndefined();
    expect(previewOf(`${base64Url("not json")}.${base64Url({ a: 1 })}.c2ln`, "jwt")).toBeUndefined();
  });

  test("previews base64 only when it decodes to printable text", () => {
    const hello = previewOf("aGVsbG8gd29ybGQ=", "base64");
    expect(hello).toMatchObject({
      kind: "base64",
      rendered: "hello world",
      details: { bytes: "11", chars: "11" },
    });
    expect(hello?.warning).toBeUndefined();

    const chinese = previewOf("5L2g5aW95LiW55WM", "base64");
    expect(chinese?.rendered).toBe("你好世界");

    // No false positives on plain text, short tokens or binary-looking base64.
    expect(inspectValue("short")).toEqual([]);
    expect(inspectValue("abcdefghijklmnop")).toEqual([]);
    expect(inspectValue("application/json")).toEqual([]);
    expect(inspectValue("AAAAAAAAAAAA")).toEqual([]);
    expect(previewOf("aGVsbG8", "base64")).toBeUndefined(); // too short
    expect(previewOf("!!!!not-base64!!!!", "base64")).toBeUndefined();

    // Long decoded text is capped and marked truncated.
    const longText = "x".repeat(5000);
    const longBase64 = previewOf(btoa(longText), "base64");
    expect(longBase64?.truncated).toBe(true);
    expect(longBase64?.rendered.length).toBeLessThan(5000);
    expect(longBase64?.details?.chars).toBe("5000");
  });

  test("previews URLs with decoded query parameters", () => {
    const url = "https://example.com/path?name=%E6%B5%8B%E8%AF%95&x=1&x=2&empty=";
    const preview = previewOf(url, "url");
    expect(preview).toMatchObject({
      kind: "url",
      rendered: url,
      details: {
        name: "测试",
        x: "1, 2",
        empty: "",
      },
    });

    const plainUrl = "https://example.com/just/a/path";
    expect(previewOf(plainUrl, "url")).toMatchObject({
      kind: "url",
      rendered: plainUrl,
    });
    expect(previewOf(plainUrl, "url")?.details).toEqual({});

    expect(previewOf("not a url at all", "url")).toBeUndefined();
    expect(previewOf("example.com/path", "url")).toBeUndefined();
    expect(previewOf("javascript://alert(1)", "url")).toBeUndefined();
  });

  test("decodes unicode escapes", () => {
    const escapes = "\\u4f60\\u597d\\uff0c\\u4e16\\u754c";
    expect(previewOf(escapes, "unicode")).toMatchObject({
      kind: "unicode",
      rendered: "你好，世界",
      details: { escapes: "5" },
    });

    const emoji = "\\uD83D\\uDE00";
    expect(previewOf(emoji, "unicode")).toMatchObject({
      rendered: "😀",
      details: { escapes: "2" },
    });

    expect(previewOf("hello world", "unicode")).toBeUndefined();
    expect(previewOf("\\u12", "unicode")).toBeUndefined();
  });

  test("previews reasonable 10-digit and 13-digit timestamps", () => {
    expect(previewOf("1700000000", "timestamp")).toMatchObject({
      kind: "timestamp",
      rendered: "2023-11-14T22:13:20.000Z",
      details: {
        unit: "seconds",
        unix: "1700000000",
        iso: "2023-11-14T22:13:20.000Z",
      },
    });
    expect(previewOf("1700000000123", "timestamp")).toMatchObject({
      rendered: "2023-11-14T22:13:20.123Z",
      details: { unit: "milliseconds", unix: "1700000000123" },
    });

    // Out of range or wrong digit counts are ignored.
    expect(previewOf("0000000001", "timestamp")).toBeUndefined();
    expect(previewOf("9999999999999", "timestamp")).toBeUndefined();
    expect(previewOf("170000000", "timestamp")).toBeUndefined();
    expect(previewOf("17000000001234", "timestamp")).toBeUndefined();
    expect(previewOf("17000000000", "timestamp")).toBeUndefined();
  });

  test("normalizes hex, rgb/rgba and hsl/hsla colors", () => {
    expect(previewOf("#abc", "color")).toMatchObject({
      kind: "color",
      rendered: "#aabbcc",
      details: {
        hex: "#aabbcc",
        swatch: "#aabbcc",
        rgb: "rgb(170, 187, 204)",
        alpha: "1",
      },
    });

    expect(previewOf("#FF000080", "color")).toMatchObject({
      rendered: "#ff000080",
      details: { alpha: "0.502" },
    });

    expect(previewOf("rgb(255, 0, 0)", "color")).toMatchObject({
      rendered: "#ff0000",
      details: { rgb: "rgb(255, 0, 0)" },
    });
    expect(previewOf("rgba(255, 0, 0, 0.5)", "color")).toMatchObject({
      rendered: "#ff000080",
      details: { alpha: "0.5", rgba: "rgba(255, 0, 0, 0.5)" },
    });
    expect(previewOf("rgb(50%, 0%, 100%)", "color")?.rendered).toBe("#8000ff");

    expect(previewOf("hsl(0, 100%, 50%)", "color")).toMatchObject({
      rendered: "#ff0000",
      details: { hex: "#ff0000" },
    });
    expect(previewOf("hsl(120 100% 50% / 50%)", "color")).toMatchObject({
      rendered: "#00ff0080",
      details: { alpha: "0.5" },
    });
    expect(previewOf("hsla(240, 100%, 50%, 1)", "color")?.rendered).toBe("#0000ff");

    // Invalid colors produce no preview.
    expect(previewOf("rgb(300, 0, 0)", "color")).toBeUndefined();
    expect(previewOf("rgba(0, 0, 0, 2)", "color")).toBeUndefined();
    expect(previewOf("#ggg", "color")).toBeUndefined();
    expect(previewOf("#12345", "color")).toBeUndefined();
    expect(previewOf("hsl(0, 200%, 50%)", "color")).toBeUndefined();
  });

  test("renders data image URIs under the cap and flags oversized ones", () => {
    const tiny = "data:image/png;base64,iVBORw0KGgo=";
    const preview = previewOf(tiny, "dataImage");
    expect(preview).toMatchObject({
      kind: "dataImage",
      rendered: tiny,
      details: { mime: "image/png", bytes: "8" },
    });
    expect(preview?.truncated).toBeUndefined();
    expect(preview?.warning).toBeUndefined();

    const atCap = `data:image/png;base64,${btoa("A".repeat(MAX_PREVIEW_IMAGE_BYTES))}`;
    const atCapPreview = previewOf(atCap, "dataImage");
    expect(atCapPreview).toMatchObject({
      rendered: atCap,
      details: { mime: "image/png", bytes: String(MAX_PREVIEW_IMAGE_BYTES) },
    });
    expect(atCapPreview?.truncated).toBeUndefined();
    expect(isSafeImageDataUri(atCap)).toBe(true);

    const overCap = `data:image/png;base64,${btoa(
      "A".repeat(MAX_PREVIEW_IMAGE_BYTES + 1),
    )}`;
    const overPreview = previewOf(overCap, "dataImage");
    expect(overPreview).toMatchObject({
      kind: "dataImage",
      rendered: "",
      truncated: true,
      details: { mime: "image/png", bytes: String(MAX_PREVIEW_IMAGE_BYTES + 1) },
    });
    expect(overPreview?.warning).toBeTruthy();
    expect(isSafeImageDataUri(overCap)).toBe(false);

    // Invalid data URIs are warned about and not rendered.
    const invalid = previewOf("data:image/png;base64,***", "dataImage");
    expect(invalid).toMatchObject({ kind: "dataImage", rendered: "" });
    expect(invalid?.warning).toBeTruthy();
    expect(isSafeImageDataUri("data:image/png;base64,***")).toBe(false);
    expect(isSafeImageDataUri("data:image/png;base64,")).toBe(false);
    expect(previewOf("data:text/plain;base64,aGVsbG8gd29ybGQ=", "dataImage")).toBeUndefined();
    // data:image values should not fall through to generic base64 preview.
    expect(inspectValue(tiny).some((entry) => entry.kind === "base64")).toBe(false);
  });

  test("isSafeImageDataUri allows http(s) and safe data images only", () => {
    expect(isSafeImageDataUri("https://example.com/image.png")).toBe(true);
    expect(isSafeImageDataUri("http://example.com/image.png")).toBe(true);
    expect(isSafeImageDataUri("  https://example.com/image.png  ")).toBe(true);
    expect(isSafeImageDataUri("data:image/jpeg;base64,/9j/4AAQSkZJRg==")).toBe(true);

    expect(isSafeImageDataUri("javascript:alert(1)")).toBe(false);
    expect(isSafeImageDataUri("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeImageDataUri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(false);
    expect(isSafeImageDataUri("file:///tmp/image.png")).toBe(false);
    expect(isSafeImageDataUri("//example.com/image.png")).toBe(false);
    expect(isSafeImageDataUri("example.com/image.png")).toBe(false);
    expect(isSafeImageDataUri("not a url")).toBe(false);
    expect(isSafeImageDataUri("")).toBe(false);
  });

  test("returns no previews for plain text and blank values", () => {
    expect(inspectValue("this is just plain text")).toEqual([]);
    expect(inspectValue("")).toEqual([]);
    expect(inspectValue("   \n\t ")).toEqual([]);
    expect(inspectValue("null")).toEqual([]);
    expect(inspectValue("true")).toEqual([]);
    expect(inspectValue("42")).toEqual([]);
  });
});
