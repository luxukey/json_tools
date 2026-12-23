/// <reference types="vite/client" />
import { loader } from "@monaco-editor/react";
import "monaco-editor/esm/vs/editor/editor.all.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import "monaco-editor/esm/vs/language/json/monaco.contribution.js";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js";
import "monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js";
import "monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js";

monaco.languages.register({ id: "toml" });
monaco.languages.setLanguageConfiguration("toml", {
  comments: { lineComment: "#" },
  brackets: [
    ["[", "]"],
    ["{", "}"],
  ],
  autoClosingPairs: [
    { open: "[", close: "]" },
    { open: "{", close: "}" },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
});
monaco.languages.setMonarchTokensProvider("toml", {
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      [/^\s*\[{1,2}[^\]]+\]{1,2}/, "type"],
      [/^\s*[A-Za-z0-9_.-]+(?=\s*=)/, "key"],
      [/"""[\s\S]*?"""/, "string"],
      [/'''[\s\S]*?'''/, "string"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/'[^']*'/, "string"],
      [/\b(true|false)\b/, "keyword"],
      [/\b\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?\b/, "number"],
      [/[+-]?(?:0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/, "number"],
      [/[=,\[\]{}]/, "delimiter"],
    ],
  },
});

monaco.languages.register({ id: "csv" });
monaco.languages.setMonarchTokensProvider("csv", {
  tokenizer: {
    root: [
      [/^[^,\t\r\n]+(?=,|\t)/, "key"],
      [/"(?:[^"]|"")*"/, "string"],
      [/[+-]?\d+(?:\.\d+)?/, "number"],
      [/,/, "delimiter"],
      [/\t/, "delimiter"],
      [/[^,\t\r\n"]+/, "identifier"],
    ],
  },
});

monaco.languages.register({ id: "jsonl" });
monaco.languages.setMonarchTokensProvider("jsonl", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "key"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/[{}[\],:]/, "delimiter"],
    ],
  },
});

monaco.languages.register({ id: "log" });
monaco.languages.setMonarchTokensProvider("log", {
  tokenizer: {
    root: [
      [/\b(?:ERROR|FATAL|CRITICAL|SEVERE)\b/, "invalid"],
      [/\b(?:WARN|WARNING)\b/, "type"],
      [/\b(?:INFO|DEBUG|TRACE)\b/, "keyword"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/, "number"],
      [/\b\d+(?:\.\d+)?\b/, "number"],
    ],
  },
});

self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    return label === "json" ? new JsonWorker() : new EditorWorker();
  },
};

monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  enableSchemaRequest: false,
  allowComments: false,
  trailingCommas: "error",
});

loader.config({ monaco });
