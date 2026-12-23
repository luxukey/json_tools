import { describe, expect, it } from "vitest";
import {
  EXAMPLE_DOCUMENTS,
  EXAMPLE_PREVIEW_CHARS,
  TUTORIAL_STEPS,
  examplesByCategory,
  findExample,
  getTutorialSteps,
  previewExampleText,
} from "../desktop/lib/examples";

describe("EXAMPLE_DOCUMENTS", () => {
  it("has unique ids, bilingual fields and at least 8 examples plus tutorials", () => {
    expect(EXAMPLE_DOCUMENTS.length).toBeGreaterThanOrEqual(12);
    const ids = new Set<string>();
    for (const example of EXAMPLE_DOCUMENTS) {
      expect(example.id.trim().length).toBeGreaterThan(0);
      expect(ids.has(example.id)).toBe(false);
      ids.add(example.id);
      expect(example.fileName.trim().length).toBeGreaterThan(0);
      expect(example.language.trim().length).toBeGreaterThan(0);
      expect(example.title.trim().length).toBeGreaterThan(0);
      expect(example.titleZh.trim().length).toBeGreaterThan(0);
      expect(example.description.trim().length).toBeGreaterThan(0);
      expect(example.descriptionZh.trim().length).toBeGreaterThan(0);
      expect(example.text.trim().length).toBeGreaterThan(0);
      expect(["examples", "tutorial"]).toContain(example.category);
    }
    expect(examplesByCategory("examples").length).toBeGreaterThanOrEqual(8);
    expect(examplesByCategory("tutorial").length).toBeGreaterThanOrEqual(3);
  });

  it("keeps claimed valid JSON and JSONL examples parseable", () => {
    const jsonExamples = EXAMPLE_DOCUMENTS.filter(
      (example) => example.language === "json" && example.id !== "tutorial-repair",
    );
    expect(jsonExamples.length).toBeGreaterThanOrEqual(3);
    for (const example of jsonExamples) {
      expect(example.fileName.endsWith(".json")).toBe(true);
      expect(() => JSON.parse(example.text), example.id).not.toThrow();
    }

    const jsonlExamples = EXAMPLE_DOCUMENTS.filter((example) => example.language === "jsonl");
    expect(jsonlExamples.length).toBeGreaterThanOrEqual(1);
    for (const example of jsonlExamples) {
      const lines = example.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      expect(lines.length).toBeGreaterThanOrEqual(3);
      for (const line of lines) {
        expect(() => JSON.parse(line), example.id).not.toThrow();
      }
    }

    // Tutorial repair example is intentionally invalid JSON.
    const repair = findExample("tutorial-repair");
    expect(repair).toBeDefined();
    expect(() => JSON.parse(repair!.text)).toThrow();
  });

  it("contains rich value-preview material in the API response example", () => {
    const api = findExample("api-response");
    expect(api).toBeDefined();
    const text = api!.text;
    // color hex, ISO date, URL, null/boolean/number, data URI, JWT-like token, unicode escape
    expect(text).toMatch(/#[0-9a-fA-F]{6}/);
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(text).toMatch(/https?:\/\//);
    expect(text).toContain("null");
    expect(text).toContain("true");
    expect(text).toMatch(/data:image\/png;base64,/);
    expect(text).toContain("eyJ");
    expect(text).toMatch(/\\u[0-9a-fA-F]{4}/);
  });

  it("has sensible YAML, TOML, CSV, log, Python and JavaScript examples", () => {
    const yaml = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".yaml") && example.category === "examples");
    expect(yaml).toBeDefined();
    expect(yaml!.text).toContain("#");
    expect(yaml!.text).toMatch(/^\s+-\s+/m);

    const toml = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".toml"));
    expect(toml).toBeDefined();
    expect(toml!.text).toMatch(/^\[[A-Za-z0-9_.-]+\]/m);
    expect(toml!.text).toMatch(/=\s*\[/);

    const csv = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".csv") && example.category === "examples");
    expect(csv).toBeDefined();
    expect(csv!.text).toContain('"');

    const log = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".log"));
    expect(log).toBeDefined();
    const logLines = log!.text.split(/\r?\n/).filter((line) => line.includes("{") && line.includes("}"));
    expect(logLines.length).toBeGreaterThanOrEqual(1);
    for (const line of logLines) {
      const jsonPart = line.slice(line.indexOf("{"));
      expect(() => JSON.parse(jsonPart)).not.toThrow();
    }

    const python = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".py"));
    expect(python).toBeDefined();
    expect(python!.text).toContain("True");
    expect(python!.text).toContain("None");
    expect(python!.text).toContain("'");

    const js = EXAMPLE_DOCUMENTS.find((example) => example.fileName.endsWith(".js"));
    expect(js).toBeDefined();
    expect(js!.text).toContain("'");
    expect(js!.text).toMatch(/\b[a-zA-Z_$][\w$]*\s*:/);
  });

  it("provides guided tutorial steps for tutorial examples", () => {
    const tutorials = examplesByCategory("tutorial");
    for (const tutorial of tutorials) {
      expect(tutorial.tutorialSteps).toBeDefined();
      expect(tutorial.tutorialSteps!.length).toBeGreaterThan(0);
      for (const step of tutorial.tutorialSteps!) {
        expect(step.title.trim().length).toBeGreaterThan(0);
        expect(step.titleZh.trim().length).toBeGreaterThan(0);
        expect(step.body.trim().length).toBeGreaterThan(0);
        expect(step.bodyZh.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe("example helpers", () => {
  it("findExample returns matching example or undefined", () => {
    const first = EXAMPLE_DOCUMENTS[0];
    expect(findExample(first.id)).toBe(first);
    expect(findExample("missing-id")).toBeUndefined();
  });

  it("getTutorialSteps returns global or example-specific steps", () => {
    expect(TUTORIAL_STEPS.length).toBeGreaterThanOrEqual(4);
    for (const step of TUTORIAL_STEPS) {
      expect(step.title).toBeTruthy();
      expect(step.titleZh).toBeTruthy();
      expect(step.body).toBeTruthy();
      expect(step.bodyZh).toBeTruthy();
    }
    expect(getTutorialSteps()).toBe(TUTORIAL_STEPS);
    expect(getTutorialSteps("tutorial-repair")).toBe(findExample("tutorial-repair")!.tutorialSteps);
    expect(getTutorialSteps("missing-id")).toBe(TUTORIAL_STEPS);
    expect(getTutorialSteps("api-response")).toBe(TUTORIAL_STEPS);
  });

  it("previewExampleText truncates long text", () => {
    expect(previewExampleText("short", 100)).toEqual({ text: "short", truncated: false });
    const long = "x".repeat(EXAMPLE_PREVIEW_CHARS + 50);
    const preview = previewExampleText(long);
    expect(preview.truncated).toBe(true);
    expect(preview.text.startsWith("x".repeat(EXAMPLE_PREVIEW_CHARS))).toBe(true);
    expect(preview.text).toContain("…");
    expect(previewExampleText("abcdef", 3)).toEqual({ text: "abc\n…", truncated: true });
  });
});
