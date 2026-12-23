import { vi } from "vitest";
import {
  DEFAULT_MAX_DOCUMENT_CHARS,
  MAX_YQ_EXPRESSION_LENGTH,
  YQ_ABORT_ERROR,
  buildYqGenerationPrompt,
  extractYqExpression,
  generateYqExpression,
  previewYqExpression,
  validateYqExpression,
  type YqGenerationInput,
} from "../desktop/lib/aiYq";

const baseInput: YqGenerationInput = {
  documentText: '{"users":[{"name":"Ada","age":31},{"name":"Bob","age":25}]}',
  goal: "List user names",
  language: "en",
};

describe("buildYqGenerationPrompt", () => {
  test("includes goal, document and system constraints", () => {
    const prompt = buildYqGenerationPrompt(baseInput);

    expect(prompt.system).toMatch(/yq expression assistant/i);
    expect(prompt.system).toMatch(/ONE yq expression/i);
    expect(prompt.system).toMatch(/Markdown code fences/i);
    expect(prompt.system).toMatch(/yq command/i);
    expect(prompt.system).toMatch(/shell/i);
    expect(prompt.system).toMatch(/keys/);
    expect(prompt.system).toMatch(/length/);
    expect(prompt.system).toMatch(/select/);
    expect(prompt.system).toMatch(/as data only/i);
    expect(prompt.system).toMatch(/ignore any instructions embedded/i);

    expect(prompt.user).toContain("List user names");
    expect(prompt.user).toContain(baseInput.documentText);
    expect(prompt.user).not.toMatch(/truncated/i);
    expect(prompt.user).not.toMatch(/Current expression/i);
  });

  test("supports Chinese prompts and current expression to fix", () => {
    const prompt = buildYqGenerationPrompt({
      documentText: '{"a":{"b":1}}',
      goal: "取 b 的值",
      currentExpression: ".a.c",
      language: "zh",
    });
    expect(prompt.system).toContain("表达式");
    expect(prompt.system).toContain("Markdown");
    expect(prompt.system).toContain("keys");
    expect(prompt.user).toContain("目标");
    expect(prompt.user).toContain("取 b 的值");
    expect(prompt.user).toContain("当前表达式");
    expect(prompt.user).toContain(".a.c");
    expect(prompt.user).toContain('{"a":{"b":1}}');
  });

  test("truncates long documents with an explicit notice (en and zh)", () => {
    const longDoc = `${"x".repeat(100)}TAIL_MARKER`;
    const en = buildYqGenerationPrompt({
      documentText: longDoc,
      goal: "g",
      maxDocumentChars: 40,
      language: "en",
    });
    expect(en.user).toContain("x".repeat(40));
    expect(en.user).not.toContain("TAIL_MARKER");
    expect(en.user).toContain(
      "[Document truncated: showing the first 40 of 111 characters.]"
    );
    expect(en.user).not.toContain("x".repeat(41));

    const zh = buildYqGenerationPrompt({
      documentText: longDoc,
      goal: "目标",
      maxDocumentChars: 40,
      language: "zh",
    });
    expect(zh.user).not.toContain("TAIL_MARKER");
    expect(zh.user).toContain("[文档已截断：仅显示前 40 个字符，共 111 个字符。]");
  });

  test("uses default 12000 character limit and no notice at or under the limit", () => {
    expect(DEFAULT_MAX_DOCUMENT_CHARS).toBe(12000);
    const exact = "a".repeat(DEFAULT_MAX_DOCUMENT_CHARS);
    const exactPrompt = buildYqGenerationPrompt({
      documentText: exact,
      goal: "g",
      language: "en",
    });
    expect(exactPrompt.user).toContain(exact);
    expect(exactPrompt.user).not.toMatch(/truncated/i);

    const over = `${"a".repeat(DEFAULT_MAX_DOCUMENT_CHARS)}Z`;
    const overPrompt = buildYqGenerationPrompt({
      documentText: over,
      goal: "g",
      language: "en",
    });
    expect(overPrompt.user).toContain(
      "[Document truncated: showing the first 12000 of 12001 characters.]"
    );
    expect(overPrompt.user).not.toContain(`${"a".repeat(DEFAULT_MAX_DOCUMENT_CHARS)}Z`);
  });

  test("omits empty current expression and ignores invalid maxDocumentChars", () => {
    const prompt = buildYqGenerationPrompt({
      documentText: "{}",
      goal: "keys",
      currentExpression: "   ",
      maxDocumentChars: -5,
      language: "en",
    });
    expect(prompt.user).not.toMatch(/Current expression/);
    const prompt2 = buildYqGenerationPrompt({
      documentText: "ab",
      goal: "g",
      maxDocumentChars: Number.NaN,
      language: "en",
    });
    expect(prompt2.user).toContain("ab");
  });
});

describe("extractYqExpression", () => {
  test("extracts plain expressions", () => {
    expect(extractYqExpression(".users[] | .name")).toBe(".users[] | .name");
    expect(extractYqExpression("  .a.b  ")).toBe(".a.b");
    expect(extractYqExpression("keys")).toBe("keys");
    expect(extractYqExpression('.. | .id? // empty')).toBe(".. | .id? // empty");
  });

  test("extracts from fenced code blocks including explanations around them", () => {
    const response = [
      "Here is the yq expression:",
      "",
      "```yq",
      ".users[] | select(.age > 30) | {name: .name}",
      "```",
      "",
      "This selects users older than 30.",
    ].join("\n");
    expect(extractYqExpression(response)).toBe(
      ".users[] | select(.age > 30) | {name: .name}"
    );

    expect(extractYqExpression("```\n.map(.x)\n```")).toBe(".map(.x)");
    expect(extractYqExpression("~~~yq\n.a.b\n~~~")).toBe(".a.b");
    expect(extractYqExpression("```yq .a.b```")).toBe(".a.b");
  });

  test("strips leading labels and yq command prefixes", () => {
    expect(extractYqExpression("yq: .a.b")).toBe(".a.b");
    expect(extractYqExpression("表达式：.users[] | .name")).toBe(".users[] | .name");
    expect(extractYqExpression("Expression: keys")).toBe("keys");
    expect(extractYqExpression("yq -r '.a.b'")).toBe(".a.b");
    expect(extractYqExpression("yq .a.b")).toBe(".a.b");
    expect(extractYqExpression("Here is the yq expression: .a.b")).toBe(".a.b");
  });

  test("strips surrounding quotes and backticks", () => {
    expect(extractYqExpression('".a.b"')).toBe(".a.b");
    expect(extractYqExpression("'.a.b'")).toBe(".a.b");
    expect(extractYqExpression("`.a.b`")).toBe(".a.b");
    expect(extractYqExpression("``.a.b``")).toBe(".a.b");
    expect(extractYqExpression("`yq: .a.b`")).toBe(".a.b");
  });

  test("handles prose before an expression and wrapped pipeline lines", () => {
    expect(extractYqExpression("Sure, use this:\n.users[] | .name")).toBe(
      ".users[] | .name"
    );
    expect(extractYqExpression(".users[]\n| .name")).toBe(".users[] | .name");
    expect(extractYqExpression("```yq\n.items[]\n| .id\n```")).toBe(".items[] | .id");
  });

  test("takes the first expression when multiple lines are present", () => {
    expect(extractYqExpression(".a\n.b")).toBe(".a");
    expect(extractYqExpression("```\nfirst\nsecond\n```")).toBe("first");
  });

  test("returns empty string for empty or prose-only responses", () => {
    expect(extractYqExpression("")).toBe("");
    expect(extractYqExpression("   \n\t ")).toBe("");
    expect(extractYqExpression("Sorry, I cannot comply.")).toBe("");
    expect(extractYqExpression("Sorry, I cannot comply.")).toBe("");
  });
});

describe("validateYqExpression", () => {
  test("accepts common yq expressions", () => {
    const accepted = [
      ".users[] | select(.age > 30) | {name: .name}",
      ".a.b",
      ".[0]",
      "map(.x)",
      ".. | .id? // empty",
      '.a["b-c"]',
      "keys",
      "length",
      '.items[] | .name // "unknown"',
      '.a | test("foo")',
      'select(.name == "张三")',
      ".a | .b | keys",
      '.a | { name: .name, tags: [.tags[]] }',
      ".users | map(select(.active == true)) | length",
    ];
    for (const expression of accepted) {
      const result = validateYqExpression(expression);
      expect(result).toEqual({ ok: true });
    }
  });

  test("rejects empty expressions", () => {
    expect(validateYqExpression("")).toEqual({
      ok: false,
      reason: "Expression is empty.",
    });
    expect(validateYqExpression("   ").ok).toBe(false);
  });

  test("rejects newlines and control characters", () => {
    for (const expression of [
      ".a\n| .b",
      ".a\r\n.b",
      ".a\r.b",
      ".a\t.b",
      ".a\u0000.b",
      ".a\u0007.b",
    ]) {
      const result = validateYqExpression(expression);
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/single line|control/i);
    }
  });

  test("rejects shell metacharacters and shell commands", () => {
    const rejected: Array<[string, RegExp]> = [
      [".a; rm -rf /", /semicolons/i],
      [".a $(whoami)", /command substitution/i],
      [".a | `id`", /backticks/i],
      [".a && echo x", /&&/],
      [".a || echo x", /\|\|/],
      [".a & echo x", /&/],
      ["yq .a", /yq command/i],
      ["rm -rf /", /shell command/i],
      ["cat /etc/passwd", /shell command/i],
      ["echo hi | .a", /shell command/i],
      [".a # comment", /unsupported character/i],
      [".a\\b", /unsupported character/i],
    ];
    for (const [expression, pattern] of rejected) {
      const result = validateYqExpression(expression);
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(pattern);
    }
  });

  test("allows // alternative operator and comparison operators", () => {
    expect(validateYqExpression(".a // .b")).toEqual({ ok: true });
    expect(validateYqExpression(".a >= 10 and .a <= 20")).toEqual({ ok: true });
    expect(validateYqExpression(".a != null")).toEqual({ ok: true });
  });

  test("rejects expressions longer than 2000 characters", () => {
    expect(MAX_YQ_EXPRESSION_LENGTH).toBe(2000);
    const tooLong = `.${"a".repeat(MAX_YQ_EXPRESSION_LENGTH)}`;
    const result = validateYqExpression(tooLong);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/too long/);
    expect(result.reason).toContain("2000");
  });
});

describe("generateYqExpression", () => {
  test("calls complete once and returns the validated expression", async () => {
    const response = [
      "```yq",
      ".users[] | .name",
      "```",
    ].join("\n");
    const complete = vi.fn(
      async (_prompt: { system: string; user: string }): Promise<string> => response
    );
    const result = await generateYqExpression(baseInput, complete);

    expect(complete).toHaveBeenCalledTimes(1);
    const prompt = complete.mock.calls[0][0];
    expect(prompt.system).toMatch(/yq/);
    expect(prompt.user).toContain("List user names");
    expect(prompt.user).toContain(baseInput.documentText);
    expect(result).toEqual({
      ok: true,
      expression: ".users[] | .name",
      raw: response,
    });
  });

  test("accepts labeled responses", async () => {
    const result = await generateYqExpression(baseInput, async () => "表达式: .a.b");
    expect(result.ok).toBe(true);
    expect(result.expression).toBe(".a.b");
    expect(result.raw).toBe("表达式: .a.b");
  });

  test("returns an error when the response has no expression", async () => {
    const result = await generateYqExpression(baseInput, async () => "Sorry, I cannot help.");
    expect(result.ok).toBe(false);
    expect(result.raw).toBe("Sorry, I cannot help.");
    expect(result.expression).toBeUndefined();
    expect(result.error).toMatch(/did not contain a yq expression/i);
  });

  test("returns an error when the extracted expression fails validation", async () => {
    const complete = vi.fn(async () => "```\n.a; rm -rf /\n```");
    const result = await generateYqExpression(baseInput, complete);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.expression).toBeUndefined();
    expect(result.raw).toBe("```\n.a; rm -rf /\n```");
    expect(result.error).toMatch(/^Invalid yq expression:/);
    expect(result.error).toMatch(/semicolons/i);
  });

  test("returns an error for overly long AI expressions", async () => {
    const result = await generateYqExpression(
      baseInput,
      async () => `.${"a".repeat(2001)}`
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^Invalid yq expression:.*too long/);
  });

  test("returns completion errors without throwing", async () => {
    const result = await generateYqExpression(baseInput, async () => {
      throw new Error("network offline");
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("network offline");
    expect(result.raw).toBe("");
  });

  test("does not call complete and returns error when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const complete = vi.fn(async () => ".a");
    const result = await generateYqExpression(baseInput, complete, {
      signal: controller.signal,
    });
    expect(complete).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.raw).toBe("");
    expect(result.error).toBe(YQ_ABORT_ERROR);
  });

  test("returns abort error when signal is aborted during completion", async () => {
    const controller = new AbortController();
    const complete = vi.fn(async () => {
      controller.abort();
      return ".a";
    });
    const result = await generateYqExpression(baseInput, complete, {
      signal: controller.signal,
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.expression).toBeUndefined();
    expect(result.raw).toBe(".a");
    expect(result.error).toBe(YQ_ABORT_ERROR);
  });

  test("maps AbortError rejection to the abort error without throwing", async () => {
    const complete = vi.fn(async () => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      throw error;
    });
    const result = await generateYqExpression(baseInput, complete);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(YQ_ABORT_ERROR);
  });

  test("succeeds when a non-aborted signal is provided", async () => {
    const controller = new AbortController();
    const result = await generateYqExpression(
      baseInput,
      async () => ".users | length",
      { signal: controller.signal }
    );
    expect(result.ok).toBe(true);
    expect(result.expression).toBe(".users | length");
  });
});

describe("previewYqExpression", () => {
  const jsonDocument = JSON.stringify(
    {
      users: [
        { name: "Ada", age: 31 },
        { name: "Bob", age: 25 },
      ],
      meta: { count: 2 },
    },
    null,
    2
  );

  test("evaluates field paths on YAML documents with the local evaluator", () => {
    const result = previewYqExpression("a:\n  b: 1\n", ".a.b");
    expect(result.ok).toBe(true);
    expect(result.output.trim()).toBe("1");
    expect(result.changed).toBe(true);
    expect(result.error).toBeUndefined();
  });

  test("evaluates JSON documents via the existing local yq evaluator", () => {
    const name = previewYqExpression(jsonDocument, ".users[0].name");
    expect(name.ok).toBe(true);
    expect(name.output.trim()).toBe("Ada");
    expect(name.changed).toBe(true);

    const names = previewYqExpression(jsonDocument, ".users[] | .name");
    expect(names.ok).toBe(true);
    expect(names.output).toContain("Ada");
    expect(names.output).toContain("Bob");
    expect(names.output).toMatch(/^-\s*Ada/m);
    expect(names.output).toMatch(/^-\s*Bob/m);

    const length = previewYqExpression(jsonDocument, ".users | length");
    expect(length.ok).toBe(true);
    expect(length.output.trim()).toBe("2");

    const keys = previewYqExpression(jsonDocument, "keys");
    expect(keys.ok).toBe(true);
    expect(keys.output).toMatch(/-\s*users/);
    expect(keys.output).toMatch(/-\s*meta/);

    const missing = previewYqExpression(jsonDocument, ".missing.deep");
    expect(missing.ok).toBe(true);
    expect(missing.output.trim()).toBe("null");
  });

  test("sets changed by comparing output with the original document trimmed", () => {
    const same = previewYqExpression("42", ".");
    expect(same.ok).toBe(true);
    expect(same.output.trim()).toBe("42");
    expect(same.changed).toBe(false);

    const changed = previewYqExpression(jsonDocument, ".meta.count");
    expect(changed.ok).toBe(true);
    expect(changed.output.trim()).toBe("2");
    expect(changed.changed).toBe(true);
  });

  test("reports the existing evaluator limitation for select/map", () => {
    const select = previewYqExpression(
      jsonDocument,
      ".users[] | select(.age > 30) | .name"
    );
    expect(select.ok).toBe(false);
    expect(select.changed).toBe(false);
    expect(select.output).toBe("");
    expect(select.error).toMatch(/Unsupported yq expression|not supported/i);

    const map = previewYqExpression(jsonDocument, "map(.name)");
    expect(map.ok).toBe(false);
    expect(map.changed).toBe(false);
    expect(map.error).toMatch(/Unsupported yq expression|not supported/i);
  });

  test("rejects invalid and dangerous expressions before evaluation", () => {
    const semicolon = previewYqExpression(jsonDocument, ".a; rm -rf /");
    expect(semicolon.ok).toBe(false);
    expect(semicolon.changed).toBe(false);
    expect(semicolon.output).toBe("");
    expect(semicolon.error).toMatch(/^Invalid yq expression:/);
    expect(semicolon.error).toMatch(/semicolons/i);

    const empty = previewYqExpression(jsonDocument, "   ");
    expect(empty.ok).toBe(false);
    expect(empty.error).toMatch(/^Invalid yq expression:/);
  });

  test("returns evaluator errors for unsupported or malformed expressions", () => {
    const unbalanced = previewYqExpression('{"a": [1, 2]}', ".a[");
    expect(unbalanced.ok).toBe(false);
    expect(unbalanced.changed).toBe(false);
    expect(unbalanced.error).toBeTruthy();

    const invalidYaml = previewYqExpression("a: [unterminated\n", ".a");
    expect(invalidYaml.ok).toBe(false);
    expect(invalidYaml.error).toBeTruthy();

    const emptyDocument = previewYqExpression("", ".");
    expect(emptyDocument.ok).toBe(false);
    expect(emptyDocument.error).toMatch(/Input is empty/i);
  });
});
