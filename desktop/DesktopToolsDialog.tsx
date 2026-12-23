import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { convertText, type ConvertFormat } from "./lib/converters";
import { saveExportText } from "./lib/nativeWorkspace";
import {
  extractJsonAtCursor,
  findNestedJsonStrings,
  parseJsonLines,
  recordToJsonText,
  runYq,
} from "./lib/structured";
import { generateTypes, type TypeTarget } from "./lib/typegen";
import { toast } from "sonner";

type Tool = "convert" | "logs" | "types" | "yq" | "nested";
type LogMode = "jsonl" | "mixed";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isChinese: boolean;
  documentText: string;
  documentName: string;
  documentVersion: number;
  cursorOffset: number;
  onApply: (text: string) => boolean;
  onOpenInView: (text: string, view: "graph" | "text") => Promise<void>;
}

const TYPE_EXT: Record<TypeTarget, string> = {
  typescript: "ts",
  go: "go",
  rust: "rs",
  python: "py",
  java: "java",
  kotlin: "kt",
  csharp: "cs",
  swift: "swift",
  dart: "dart",
  ruby: "rb",
  php: "php",
};

function baseName(name: string) {
  const trimmed = name.trim() || "export";
  return trimmed.replace(/\.[^.]+$/, "");
}

export default function DesktopToolsDialog({
  open,
  onOpenChange,
  isChinese,
  documentText,
  documentName,
  documentVersion,
  cursorOffset,
  onApply,
  onOpenInView,
}: Props) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [tool, setTool] = useState<Tool>("convert");

  const [from, setFrom] = useState<ConvertFormat>("json");
  const [to, setTo] = useState<ConvertFormat>("yaml");
  const [csvHeader, setCsvHeader] = useState(true);
  const [withHeader, setWithHeader] = useState(true);
  const [convertInput, setConvertInput] = useState(documentText);

  const [logMode, setLogMode] = useState<LogMode>("jsonl");
  const [logInput, setLogInput] = useState(documentText);
  const [logCursor, setLogCursor] = useState(cursorOffset);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);

  const [typesText, setTypesText] = useState(documentText);
  const [target, setTarget] = useState<TypeTarget>("typescript");
  const [rootName, setRootName] = useState("Root");

  const [yqInput, setYqInput] = useState(documentText);
  const [yqExpression, setYqExpression] = useState(".");

  const [nestedInput, setNestedInput] = useState(documentText);
  const [nestedIndex, setNestedIndex] = useState(0);

  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setConvertInput(documentText);
    setLogInput(documentText);
    setLogCursor(Math.min(cursorOffset, documentText.length));
    setTypesText(documentText);
    setYqInput(documentText);
    setNestedInput(documentText);
    setNestedIndex(0);
    setSelectedLine(null);
    // Only refresh the document-backed source when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const conversion = useMemo(() => {
    if (!convertInput.trim()) return { text: "", error: t("请输入要转换的内容。", "Enter content to convert."), warnings: [] as string[] };
    return convertText(convertInput, from, to, { csvHeader, withHeader });
  }, [convertInput, from, to, csvHeader, withHeader, isChinese]);

  const jsonl = useMemo(() => parseJsonLines(logInput), [logInput]);

  const selectedRecord = useMemo(() => {
    if (selectedLine === null) return null;
    return jsonl.records.find((record) => record.line === selectedLine) ?? null;
  }, [jsonl, selectedLine]);

  const extraction = useMemo(() => extractJsonAtCursor(logInput, Math.min(logCursor, logInput.length)), [logInput, logCursor]);

  const typesResult = useMemo(() => {
    if (!typesText.trim()) return { code: "", warnings: [] as string[], error: t("请输入 JSON。", "Enter JSON.") };
    try {
      return { ...generateTypes(JSON.parse(typesText), { target, rootName }), error: "" };
    } catch (error) {
      return { code: "", warnings: [] as string[], error: error instanceof Error ? error.message : String(error) };
    }
  }, [typesText, target, rootName, isChinese]);

  const yqResult = useMemo(() => {
    if (!yqInput.trim()) return { text: "", error: t("请输入 YAML。", "Enter YAML.") };
    try {
      return runYq(yqInput, yqExpression);
    } catch (error) {
      return { text: "", error: error instanceof Error ? error.message : String(error) };
    }
  }, [yqInput, yqExpression, isChinese]);

  const nestedResult = useMemo(() => findNestedJsonStrings(nestedInput), [nestedInput]);
  const nestedEntry = nestedResult.entries[Math.min(nestedIndex, Math.max(0, nestedResult.entries.length - 1))] ?? null;

  const sourceLabel = `${t("来源文档", "Source")}: ${documentName} · v${documentVersion}`;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t(`已复制${label}`, `${label} copied`));
    } catch (error) {
      toast.error(String(error));
    }
  }

  async function save(name: string, text: string, format: string) {
    try {
      const outcome = await saveExportText(name, text, format);
      if (outcome.saved) toast.success(t("已另存输出", "Output saved"));
    } catch (error) {
      toast.error(String(error));
    }
  }

  function applyOutput(text: string) {
    if (onApply(text)) onOpenChange(false);
  }

  function loadFile(event: React.ChangeEvent<HTMLInputElement>, setter: (text: string) => void) {
    const file = event.target.files?.[0];
    if (!file) return;
    void file.text().then((text) => setter(text)).catch((error) => toast.error(String(error)));
    event.target.value = "";
  }

  const tabButton = (id: Tool, zh: string, en: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setTool(id)}
      className={`rounded px-2.5 py-1 text-xs font-medium ${
        tool === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
      }`}
    >
      {t(zh, en)}
    </button>
  );

  const outputActions = (
    text: string,
    label: string,
    name: string,
    format: string,
    allowApply = true,
    graphView = format === "json",
  ) => (
    <div className="flex flex-wrap gap-1.5">
      <Button size="xs" variant="outline" disabled={!text} onClick={() => void copy(text, label)}>
        {t("复制", "Copy")}
      </Button>
      <Button size="xs" variant="outline" disabled={!text} onClick={() => void save(name, text, format)}>
        {t("另存…", "Save As…")}
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={!text}
        onClick={() =>
          void onOpenInView(text, graphView ? "graph" : "text").catch((error) => toast.error(String(error)))
        }
      >
        {graphView ? t("在图表查看", "View in graph") : t("在新标签打开", "Open in new tab")}
      </Button>
      {allowApply && format === "json" && (
        <Button size="xs" disabled={!text} onClick={() => applyOutput(text)}>
          {t("应用到当前文档", "Apply to current document")}
        </Button>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[94vw] max-w-6xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("转换与工具", "Convert & tools")}</DialogTitle>
          <DialogDescription>
            {t(
              "转换结果在独立预览中展示；应用回当前文档前会校验 JSON 并由你确认。",
              "Results appear in a separate preview. Applying to the current document validates JSON and requires your confirmation.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1 rounded-md border p-1">
            {tabButton("convert", "转换与输出", "Convert & export")}
            {tabButton("logs", "JSONL / 日志", "JSONL / Logs")}
            {tabButton("types", "类型生成", "Type generation")}
            {tabButton("yq", "yq (YAML)", "yq (YAML)")}
            {tabButton("nested", "嵌套字符串", "Nested strings")}
          </div>
          <span className="text-xs text-muted-foreground" data-testid="tools-source-version">
            {sourceLabel}
          </span>
        </div>

        {tool === "convert" && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-32 space-y-1">
                <Label className="text-xs">{t("来源格式", "From")}</Label>
                <Select value={from} onValueChange={(value) => setFrom(value as ConvertFormat)}>
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="json">JSON</SelectItem>
                    <SelectItem value="csv">CSV</SelectItem>
                    <SelectItem value="yaml">YAML</SelectItem>
                    <SelectItem value="toml">TOML</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="w-32 space-y-1">
                <Label className="text-xs">{t("输出格式", "To")}</Label>
                <Select value={to} onValueChange={(value) => setTo(value as ConvertFormat)}>
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="json">JSON</SelectItem>
                    <SelectItem value="csv">CSV</SelectItem>
                    <SelectItem value="yaml">YAML</SelectItem>
                    <SelectItem value="toml">TOML</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {from === "csv" && (
                <label className="flex items-center gap-2 pb-1 text-xs">
                  <Switch checked={csvHeader} onCheckedChange={setCsvHeader} />
                  {t("首行为表头", "First row is header")}
                </label>
              )}
              {to === "csv" && (
                <label className="flex items-center gap-2 pb-1 text-xs">
                  <Switch checked={withHeader} onCheckedChange={setWithHeader} />
                  {t("导出表头行", "Include header row")}
                </label>
              )}
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => setConvertInput(documentText)}>
                {t("使用当前文档", "Use current document")}
              </Button>
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => fileInput.current?.click()}>
                {t("导入文件…", "Import file…")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept=".json,.csv,.yaml,.yml,.toml,.txt"
                onChange={(event) => loadFile(event, setConvertInput)}
              />
            </div>
            <div className="grid min-h-[320px] gap-3 lg:grid-cols-2">
              <div className="flex min-h-0 flex-col gap-1">
                <Label className="text-xs">{t("输入", "Input")}</Label>
                <textarea
                  className="h-64 w-full resize-y rounded border bg-background p-2 font-mono text-xs"
                  spellCheck={false}
                  value={convertInput}
                  onChange={(event) => setConvertInput(event.target.value)}
                />
              </div>
              <div className="flex min-h-0 flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">{t("输出预览", "Output preview")}</Label>
                  {outputActions(
                    outputActionsSafe(conversion),
                    t("转换结果", "conversion result"),
                    `${baseName(documentName)}.${to === "yaml" ? "yaml" : to}`,
                    to,
                    to === "json",
                    to === "json",
                  )}
                </div>
                <pre className="h-64 w-full overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                  {conversion.error ? conversion.error : conversion.text}
                </pre>
                {conversion.warnings.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-amber-600">
                    {conversion.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {tool === "logs" && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex gap-1 rounded border p-1">
                <button
                  type="button"
                  className={`rounded px-2 py-1 text-xs ${logMode === "jsonl" ? "bg-muted font-medium" : "text-muted-foreground"}`}
                  onClick={() => setLogMode("jsonl")}
                >
                  JSONL / NDJSON
                </button>
                <button
                  type="button"
                  className={`rounded px-2 py-1 text-xs ${logMode === "mixed" ? "bg-muted font-medium" : "text-muted-foreground"}`}
                  onClick={() => setLogMode("mixed")}
                >
                  {t("混合日志提取", "Mixed log extraction")}
                </button>
              </div>
              <Button size="xs" variant="outline" onClick={() => setLogInput(documentText)}>
                {t("使用当前文档", "Use current document")}
              </Button>
              <Button size="xs" variant="outline" onClick={() => fileInput.current?.click()}>
                {t("导入文件…", "Import file…")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept=".jsonl,.ndjson,.log,.txt,.json"
                onChange={(event) => loadFile(event, setLogInput)}
              />
            </div>
            <Label className="text-xs">{t("日志 / JSONL 输入", "Log / JSONL input")}</Label>
            <textarea
              className="h-36 w-full resize-y rounded border bg-background p-2 font-mono text-xs"
              spellCheck={false}
              value={logInput}
              onChange={(event) => setLogInput(event.target.value)}
              onClick={(event) => setLogCursor(event.currentTarget.selectionStart)}
              onKeyUp={(event) => setLogCursor(event.currentTarget.selectionStart)}
            />

            {logMode === "jsonl" ? (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {t(
                      `共 ${jsonl.records.length} 行：${jsonl.validCount} 行有效，${jsonl.invalidCount} 行错误。`,
                      `${jsonl.records.length} lines: ${jsonl.validCount} valid, ${jsonl.invalidCount} invalid.`,
                    )}
                  </p>
                  <div className="max-h-72 space-y-1 overflow-y-auto rounded border p-1">
                    {jsonl.records.map((record) => (
                      <button
                        key={record.line}
                        type="button"
                        onClick={() => setSelectedLine(record.line)}
                        className={`block w-full rounded px-2 py-1 text-left font-mono text-xs ${
                          selectedLine === record.line ? "bg-muted" : "hover:bg-muted/50"
                        } ${record.valid ? "" : "text-destructive"}`}
                      >
                        <span className="mr-2 inline-block w-10 text-muted-foreground">L{record.line}</span>
                        {record.valid ? record.text.slice(0, 140) : record.error ?? t("无效 JSON", "Invalid JSON")}
                      </button>
                    ))}
                    {jsonl.records.length === 0 && (
                      <p className="p-3 text-center text-xs text-muted-foreground">
                        {t("请输入每行一条 JSON 的记录。", "Enter one JSON value per line.")}
                      </p>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">
                    {t("记录预览", "Record preview")}
                    {selectedRecord ? ` · L${selectedRecord.line}` : ""}
                  </Label>
                  <pre className="max-h-64 min-h-40 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                    {selectedRecord
                      ? selectedRecord.valid
                        ? (() => {
                            try {
                              return recordToJsonText(selectedRecord);
                            } catch (error) {
                              return String(error);
                            }
                          })()
                        : (selectedRecord.error ?? t("该行不是有效 JSON。", "This line is not valid JSON."))
                      : t("选择一行查看解析结果。", "Select a line to inspect its parsed record.")}
                  </pre>
                  {selectedRecord?.valid && (
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          try {
                            void copy(recordToJsonText(selectedRecord), t("记录 JSON", "record JSON"));
                          } catch (error) {
                            toast.error(String(error));
                          }
                        }}
                      >
                        {t("复制记录", "Copy record")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          try {
                            void save(
                              `${baseName(documentName)}-line-${selectedRecord.line}.json`,
                              recordToJsonText(selectedRecord),
                              "json",
                            );
                          } catch (error) {
                            toast.error(String(error));
                          }
                        }}
                      >
                        {t("另存记录…", "Save record…")}
                      </Button>
                      <Button
                        size="xs"
                        onClick={() => {
                          try {
                            void onOpenInView(recordToJsonText(selectedRecord), "graph").catch((error) =>
                              toast.error(String(error)),
                            );
                          } catch (error) {
                            toast.error(String(error));
                          }
                        }}
                      >
                        {t("在图表查看", "View in graph")}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">{t("源文上下文（光标位置）", "Source context (cursor position)")}</Label>
                  <pre className="h-56 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap break-all">
                    {extraction.ok ? (
                      <>
                        {logInput.slice(Math.max(0, extraction.json.start - 160), extraction.json.start)}
                        <mark className="bg-amber-200 px-0.5 text-foreground dark:bg-amber-700">
                          {extraction.json.text}
                        </mark>
                        {logInput.slice(
                          extraction.json.end,
                          Math.min(logInput.length, extraction.json.end + 160),
                        )}
                      </>
                    ) : (
                      logInput.slice(Math.max(0, logCursor - 160), Math.min(logInput.length, logCursor + 160)) || logInput
                    )}
                  </pre>
                  <p className="text-xs text-muted-foreground">
                    {extraction.ok
                      ? t(
                          `偏移 ${extraction.json.start}–${extraction.json.end}`,
                          `Offsets ${extraction.json.start}–${extraction.json.end}`,
                        )
                      : extraction.error}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">{t("提取的 JSON 预览", "Extracted JSON preview")}</Label>
                  <pre className="h-56 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                    {extraction.ok
                      ? JSON.stringify(extraction.json.value, null, 2)
                      : t("将光标放在日志中的 JSON 对象或数组附近。", "Place the cursor near a JSON object or array in the log.")}
                  </pre>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!extraction.ok}
                      onClick={() => {
                        if (extraction.ok) void copy(JSON.stringify(extraction.json.value, null, 2), t("提取结果", "extracted JSON"));
                      }}
                    >
                      {t("复制", "Copy")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!extraction.ok}
                      onClick={() => {
                        if (extraction.ok) {
                          void save(
                            `${baseName(documentName)}-fragment.json`,
                            JSON.stringify(extraction.json.value, null, 2),
                            "json",
                          );
                        }
                      }}
                    >
                      {t("另存…", "Save As…")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={!extraction.ok}
                      onClick={() => {
                        if (extraction.ok) {
                          void onOpenInView(JSON.stringify(extraction.json.value, null, 2), "graph").catch((error) =>
                            toast.error(String(error)),
                          );
                        }
                      }}
                    >
                      {t("在图表查看", "View in graph")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={!extraction.ok}
                      onClick={() => {
                        if (extraction.ok) applyOutput(JSON.stringify(extraction.json.value, null, 2));
                      }}
                    >
                      {t("应用到当前文档", "Apply to current document")}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tool === "types" && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-36 space-y-1">
                <Label className="text-xs">{t("目标语言", "Target language")}</Label>
                <Select value={target} onValueChange={(value) => setTarget(value as TypeTarget)}>
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="typescript">TypeScript</SelectItem>
                    <SelectItem value="go">Go</SelectItem>
                    <SelectItem value="rust">Rust</SelectItem>
                    <SelectItem value="python">Python</SelectItem>
                    <SelectItem value="java">Java</SelectItem>
                    <SelectItem value="kotlin">Kotlin</SelectItem>
                    <SelectItem value="csharp">C#</SelectItem>
                    <SelectItem value="swift">Swift</SelectItem>
                    <SelectItem value="dart">Dart</SelectItem>
                    <SelectItem value="ruby">Ruby</SelectItem>
                    <SelectItem value="php">PHP</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="w-44 space-y-1">
                <Label className="text-xs">{t("根类型名", "Root type name")}</Label>
                <input
                  className="h-8 w-full rounded border bg-background px-2 text-xs"
                  value={rootName}
                  onChange={(event) => setRootName(event.target.value)}
                />
              </div>
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => setTypesText(documentText)}>
                {t("使用当前文档", "Use current document")}
              </Button>
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => fileInput.current?.click()}>
                {t("导入 JSON…", "Import JSON…")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept=".json"
                onChange={(event) => loadFile(event, setTypesText)}
              />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">{t("JSON 样本", "JSON sample")}</Label>
                <textarea
                  className="h-72 w-full resize-y rounded border bg-background p-2 font-mono text-xs"
                  spellCheck={false}
                  value={typesText}
                  onChange={(event) => setTypesText(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">{t("类型预览", "Types preview")}</Label>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="xs" variant="outline" disabled={!typesResult.code} onClick={() => void copy(typesResult.code, t("类型代码", "type code"))}>
                      {t("复制", "Copy")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!typesResult.code}
                      onClick={() =>
                        void save(
                          `${rootName || "Root"}.${TYPE_EXT[target]}`,
                          typesResult.code,
                          TYPE_EXT[target],
                        )
                      }
                    >
                      {t("另存…", "Save As…")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!typesResult.code}
                      onClick={() =>
                        void onOpenInView(typesResult.code, "text").catch((error) => toast.error(String(error)))
                      }
                    >
                      {t("在新标签打开", "Open in new tab")}
                    </Button>
                  </div>
                </div>
                <pre className="h-72 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                  {typesResult.error ? typesResult.error : typesResult.code}
                </pre>
                {typesResult.warnings.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-amber-600">
                    {typesResult.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {tool === "yq" && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground">
              {t(
                "本地 yq 子集：支持 .a.b、[0]、.[]、管道 |、keys、length；不修改源文档。",
                "Local yq subset: supports .a.b, [0], .[], pipe |, keys and length. The source document is never modified.",
              )}
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-56 flex-1 space-y-1">
                <Label className="text-xs">{t("表达式", "Expression")}</Label>
                <input
                  className="h-8 w-full rounded border bg-background px-2 font-mono text-xs"
                  spellCheck={false}
                  value={yqExpression}
                  onChange={(event) => setYqExpression(event.target.value)}
                />
              </div>
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => setYqInput(documentText)}>
                {t("使用当前文档", "Use current document")}
              </Button>
              <Button size="xs" variant="outline" className="mb-0.5" onClick={() => fileInput.current?.click()}>
                {t("导入 YAML…", "Import YAML…")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept=".yaml,.yml,.json,.txt"
                onChange={(event) => loadFile(event, setYqInput)}
              />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">{t("源 YAML / JSON", "Source YAML / JSON")}</Label>
                <textarea
                  className="h-72 w-full resize-y rounded border bg-background p-2 font-mono text-xs"
                  spellCheck={false}
                  value={yqInput}
                  onChange={(event) => setYqInput(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">{t("结果预览", "Result preview")}</Label>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="xs" variant="outline" disabled={!!yqResult.error || !yqResult.text} onClick={() => void copy(yqResult.text, t("查询结果", "query result"))}>
                      {t("复制", "Copy")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!!yqResult.error || !yqResult.text}
                      onClick={() => void save(`${baseName(documentName)}-yq.yaml`, yqResult.text, "yaml")}
                    >
                      {t("另存…", "Save As…")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!!yqResult.error || !yqResult.text}
                      onClick={() => void onOpenInView(yqResult.text, "text").catch((error) => toast.error(String(error)))}
                    >
                      {t("在新标签打开", "Open in new tab")}
                    </Button>
                    <Button
                      size="xs"
                      disabled={!!yqResult.error || !yqResult.text}
                      onClick={() => applyOutput(yqResult.text)}
                    >
                      {t("应用到当前文档", "Apply to current document")}
                    </Button>
                  </div>
                </div>
                <pre className="h-72 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                  {yqResult.error ? yqResult.error : yqResult.text}
                </pre>
              </div>
            </div>
          </div>
        )}

        {tool === "nested" && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span data-testid="nested-source-version">
                {t("来源文档", "Source")}: {documentName} · {t("版本", "version")} v{documentVersion}
              </span>
              <Button size="xs" variant="outline" onClick={() => setNestedInput(documentText)}>
                {t("重新载入当前文档", "Reload current document")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void copy(nestedInput, t("当前文档文本", "current document text"))
                }
              >
                {t("复制源文", "Copy source")}
              </Button>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">{t("包含嵌套 JSON 字符串的文档", "Document with nested JSON strings")}</Label>
                  <Select
                    value={nestedResult.entries.length > 0 ? String(Math.min(nestedIndex, nestedResult.entries.length - 1)) : ""}
                    onValueChange={(value) => setNestedIndex(Number(value))}
                    disabled={nestedResult.entries.length === 0}
                  >
                    <SelectTrigger className="h-8 w-56">
                      <SelectValue placeholder={t("选择字符串字段", "Select a string field")} />
                    </SelectTrigger>
                    <SelectContent>
                      {nestedResult.entries.map((entry, index) => (
                        <SelectItem key={`${entry.pointer}-${index}`} value={String(index)}>
                          {entry.path}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <textarea
                  className="h-72 w-full resize-y rounded border bg-background p-2 font-mono text-xs"
                  spellCheck={false}
                  value={nestedInput}
                  onChange={(event) => {
                    setNestedInput(event.target.value);
                    setNestedIndex(0);
                  }}
                />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-xs">
                    {nestedEntry
                      ? `${t("解析预览", "Parsed preview")}: ${nestedEntry.path}`
                      : t("解析预览", "Parsed preview")}
                  </Label>
                  {nestedEntry && (
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void copy(nestedEntry.text, t("嵌套字符串结果", "nested string result"))}
                      >
                        {t("复制", "Copy")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void save(
                            `${baseName(documentName)}-nested.json`,
                            nestedEntry.text,
                            "json",
                          )
                        }
                      >
                        {t("另存…", "Save As…")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void onOpenInView(nestedEntry.text, "graph").catch((error) => toast.error(String(error)))
                        }
                      >
                        {t("在图表查看", "View in graph")}
                      </Button>
                      <Button size="xs" onClick={() => applyOutput(nestedEntry.text)}>
                        {t("应用到当前文档", "Apply to current document")}
                      </Button>
                    </div>
                  )}
                </div>
                <pre className="h-72 overflow-auto rounded border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
                  {nestedResult.error
                    ? nestedResult.error
                    : nestedEntry
                      ? nestedEntry.text
                      : t("未找到可解析的嵌套 JSON 字符串。", "No nested JSON strings were found.")}
                </pre>
                {nestedResult.truncated && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    {t(
                      "嵌套字符串较多，仅列出前 200 项。",
                      "Too many nested strings; only the first 200 are listed.",
                    )}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function outputActionsSafe(result: { text: string; error?: string }) {
  return result.error ? "" : result.text;
}
