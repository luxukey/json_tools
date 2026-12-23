import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseJSON } from "@/lib/parser";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Bot, Braces, ListTree, Send, Settings2, Sparkles, X } from "lucide-react";
import { generateYqExpression, previewYqExpression } from "./lib/aiYq";
import { parseStructuredDocument } from "./lib/multiFormat";

type Scope = "none" | "selection" | "document";
type UiTask = "ask" | "json" | "yq";
type Task = "check" | UiTask;

interface Status {
  endpoint: string | null;
  model: string | null;
  hasKey: boolean;
  revision: number;
}

interface Turn {
  id: string;
  instruction: string;
  scope: Scope;
  reply?: {
    text: string;
    validJson: boolean;
    yq?: {
      expression: string;
      preview: { ok: boolean; output: string; error?: string; changed: boolean };
      applyText: string;
    };
  };
}

let nextRequest = 0;
const maxInstructionBytes = 4 * 1024;
export const maxAiContextBytes = 32 * 1024;
const byteLength = (value: string) => new TextEncoder().encode(value).length;

function isValidResult(value: string) {
  try {
    JSON.parse(value);
    const tree = parseJSON(value);
    return tree.valid() && !tree.duplicateKeys?.length;
  } catch {
    return false;
  }
}

export default function AiAssistant({
  isChinese,
  sourceId,
  getContext,
  onOpenResult,
  onApplyResult,
  onClose,
}: {
  isChinese: boolean;
  sourceId?: number;
  getContext: (scope: "selection" | "document") => string;
  onOpenResult: (text: string) => Promise<void>;
  onApplyResult?: (text: string) => boolean | Promise<boolean>;
  onClose: () => void;
}) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [status, setStatus] = useState<Status>();
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [attachment, setAttachment] = useState<{ sourceId?: number; scope: Scope }>({ scope: "none" });
  const [task, setTask] = useState<UiTask>("ask");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const request = useRef<{ id: string; cancelled: boolean }>();
  const mounted = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    composer.current?.focus();
    void invoke<Status>("ai_status")
      .then((saved) => {
        if (!mounted.current) return;
        updateStatus(saved);
      })
      .catch((error) => {
        if (mounted.current) setError(String(error));
      });
    return () => {
      mounted.current = false;
      if (request.current) {
        void invoke("ai_cancel", { requestId: request.current.id }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => setAttachment({ sourceId, scope: "none" }), [sourceId]);

  useEffect(() => {
    if (content.current) content.current.scrollTop = configurationOpen ? 0 : content.current.scrollHeight;
  }, [turns, configurationOpen, error, notice]);

  const hasSettings = !!status?.endpoint && !!status.model;
  const unsaved = baseUrl !== (status?.endpoint ?? "") || model !== (status?.model ?? "") || !!key;
  const scope = sourceId !== undefined && sourceId === attachment.sourceId ? attachment.scope : "none";

  function updateStatus(saved: Status) {
    setStatus(saved);
    setBaseUrl(saved.endpoint ?? "");
    setModel(saved.model ?? "");
    setKey("");
    if (saved.endpoint) setConfigurationOpen(false);
  }

  async function configure(clear: boolean) {
    setError(undefined);
    setNotice(undefined);
    setConfiguring(true);
    try {
      const status = await invoke<Status>(
        clear ? "ai_clear" : "ai_configure",
        clear
          ? undefined
          : {
              config: { baseUrl, model, apiKey: key },
            },
      );
      if (!mounted.current) return;
      updateStatus(status);
      setNotice(
        clear
          ? t("已清除会话配置。", "Session configuration cleared.")
          : t("已保存会话配置。", "Session configuration saved."),
      );
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      if (mounted.current) setConfiguring(false);
    }
  }

  function submit() {
    if (!status?.endpoint || !status.model || unsaved || configurationOpen || configuring || request.current) return;
    setError(undefined);
    setNotice(undefined);
    if (!instruction.trim() || byteLength(instruction) > maxInstructionBytes) {
      setError(t("请输入不超过 4 KiB 的指令。", "Enter an instruction up to 4 KiB."));
      return;
    }
    try {
      if (task === "yq" && sourceId === undefined) {
        throw new Error(t("请先打开一个文档再生成 yq 表达式。", "Open a document before generating a yq expression."));
      }
      const effectiveScope: Scope = task === "yq" ? "document" : scope;
      const context = effectiveScope === "none" ? null : getContext(effectiveScope);
      if (context !== null && byteLength(context) > maxAiContextBytes) {
        setError(t("上下文超过 32 KiB，请缩小选区。", "Context exceeds 32 KiB. Select a smaller range."));
        return;
      }
      void send(task, { instruction, context, scope: effectiveScope });
    } catch (error) {
      setError(String(error));
    }
  }

  async function send(task: Task, payload?: { instruction: string; context: string | null; scope: Scope }) {
    if (!status?.endpoint || unsaved || request.current) return;
    const revision = status.revision;
    const current = { id: `${Date.now()}-${++nextRequest}`, cancelled: false };
    request.current = current;
    setWorking(true);
    setError(undefined);
    setNotice(undefined);
    if (payload) {
      setTurns((previous) => [
        ...previous.slice(-19),
        { id: current.id, instruction: payload.instruction, scope: payload.scope },
      ]);
      setInstruction("");
    }
    let replied = false;
    try {
      if (task === "yq") {
        const documentText = payload?.context ?? "";
        const generated = await generateYqExpression(
          { documentText, goal: payload?.instruction ?? "", language: isChinese ? "zh" : "en" },
          async () =>
            invoke<string>("ai_generate", {
              request: {
                requestId: current.id,
                revision,
                task: "yq",
                instruction: payload?.instruction ?? "",
                context: documentText,
              },
            }),
        );
        if (!mounted.current || current.cancelled) return;
        if (!generated.ok || !generated.expression) {
          throw new Error(
            generated.error ?? t("AI 未返回有效的 yq 表达式。", "The AI response did not contain a valid yq expression."),
          );
        }
        const expression = generated.expression;
        const preview = previewYqExpression(documentText, expression);
        let applyText = preview.output;
        if (preview.ok) {
          try {
            JSON.parse(documentText);
            const converted = parseStructuredDocument(preview.output, { format: "yaml" });
            if (converted.ok && converted.json !== undefined) applyText = converted.json;
          } catch {
            // Non-JSON documents keep the local evaluator output as-is.
          }
        }
        const reply = {
          text: expression,
          validJson: false,
          yq: { expression, preview, applyText },
        };
        replied = true;
        setTurns((previous) => previous.map((turn) => (turn.id === current.id ? { ...turn, reply } : turn)));
        return;
      }
      const text = await invoke<string>("ai_generate", {
        request: {
          requestId: current.id,
          revision,
          task,
          instruction: payload?.instruction ?? "",
          context: payload?.context ?? null,
        },
      });
      if (!mounted.current || current.cancelled) return;
      if (task === "check") {
        setNotice(t("连接成功，接口返回了文本。", "Connected. The API returned text."));
      } else {
        const reply = { text, validJson: isValidResult(text) };
        replied = true;
        setTurns((previous) => previous.map((turn) => (turn.id === current.id ? { ...turn, reply } : turn)));
      }
    } catch (error) {
      if (mounted.current && !current.cancelled) setError(String(error));
    } finally {
      if (request.current === current) request.current = undefined;
      if (mounted.current) {
        setWorking(false);
        setCancelling(false);
        if (payload && !replied) setInstruction(payload.instruction);
      }
    }
  }

  async function cancel() {
    const current = request.current;
    if (!current || current.cancelled) return;
    current.cancelled = true;
    setCancelling(true);
    setNotice(t("本地已取消等待。", "Stopped waiting for the response."));
    try {
      await invoke("ai_cancel", { requestId: current.id });
    } catch (error) {
      if (mounted.current) setError(String(error));
    }
  }

  function scopeLabel(value: Scope) {
    switch (value) {
      case "selection":
        return t("当前选区", "Current selection");
      case "document":
        return t("当前文档", "Current document");
      default:
        return t("不附加文档", "No document");
    }
  }

  async function applyResult(text: string) {
    if (!onApplyResult) return;
    setError(undefined);
    setNotice(undefined);
    try {
      const applied = await onApplyResult(text);
      if (!mounted.current) return;
      if (applied) setNotice(t("已将 yq 结果应用到当前文档。", "Applied the yq result to the current document."));
      else setError(t("无法应用 yq 结果：当前文档不可编辑或内容未变化。", "Could not apply the yq result: the document is not editable or unchanged."));
    } catch (error) {
      if (mounted.current) setError(String(error));
    }
  }

  const suggestions = [
    {
      icon: ListTree,
      task: "ask",
      label: t("解释 JSON 结构", "Explain JSON structure"),
      prompt: t(
        "解释附加的 JSON，概述主要字段和数据之间的关系。",
        "Explain the attached JSON. Summarize the main fields and how they relate.",
      ),
    },
    {
      icon: Braces,
      task: "json",
      label: t("生成 JSON 示例", "Generate a JSON example"),
      prompt: t(
        "生成一个描述任务列表的 JSON 示例，包含标题、完成状态和标签。",
        "Generate a JSON example for a task list with titles, completion status, and tags.",
      ),
    },
    {
      icon: Sparkles,
      task: "json",
      scope: "document" as const,
      label: t("基于当前文档生成 JSON 示例", "Generate JSON from current document"),
      prompt: t(
        "根据附加文档的字段结构生成一个字段类型一致、内容不同的 JSON 示例。",
        "Generate a JSON example that matches the attached document's structure and field types with different values.",
      ),
    },
    {
      icon: Sparkles,
      task: "yq",
      label: t("生成 yq 表达式", "Generate a yq expression"),
      prompt: t(
        "提取数组中每个元素的名称字段，输出名称列表。",
        "Extract the name field from each item in the array and output a list of names.",
      ),
    },
  ] as const;

  return (
    <aside
      id="desktop-ai-workspace"
      aria-labelledby="desktop-ai-title"
      className="flex h-full min-h-0 w-full shrink-0 flex-col border-l bg-slate-50 text-foreground"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (configurationOpen) {
          if (!working && !configuring) {
            setConfigurationOpen(false);
            settingsButton.current?.focus();
          }
        } else onClose();
      }}
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b bg-background px-3">
        <Bot className="h-4 w-4 text-slate-600" aria-hidden="true" />
        <h2 id="desktop-ai-title" className="min-w-0 flex-1 truncate text-sm font-semibold">
          {t("AI 助手", "AI assistant")}
        </h2>
        <Button
          ref={settingsButton}
          size="xs"
          variant={configurationOpen ? "secondary" : "ghost"}
          className="h-7 w-7 p-0"
          aria-label={t("API 设置", "API settings")}
          title={t("API 设置", "API settings")}
          aria-expanded={configurationOpen}
          aria-controls={configurationOpen ? "desktop-ai-settings" : undefined}
          disabled={working || configuring}
          onClick={() => setConfigurationOpen(!configurationOpen)}
        >
          <Settings2 className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          size="xs"
          className="h-7 w-7 p-0"
          aria-label={t("关闭 AI 助手", "Close AI assistant")}
          title={t("关闭 AI 助手", "Close AI assistant")}
          onClick={onClose}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </header>
      <div
        ref={content}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3"
        data-testid="desktop-ai-content"
      >
        {configurationOpen && (
          <form
            id="desktop-ai-settings"
            className="grid gap-2 rounded-lg border bg-background p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void configure(false);
            }}
          >
            <label className="grid gap-1 text-xs">
              {t("API 地址", "API base URL")}
              <Input
                type="url"
                required
                maxLength={2048}
                value={baseUrl}
                placeholder="https://api.example.com/v1"
                onChange={(event) => setBaseUrl(event.target.value)}
                disabled={!status || working || configuring}
              />
            </label>
            <label className="grid gap-1 text-xs">
              {t("模型 ID", "Model ID")}
              <Input
                required
                maxLength={256}
                value={model}
                placeholder="model-id"
                onChange={(event) => setModel(event.target.value)}
                disabled={!status || working || configuring}
              />
            </label>
            <label className="grid gap-1 text-xs">
              {t("API 密钥", "API key")}
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                value={key}
                placeholder={
                  status?.hasKey
                    ? t("同一地址留空可沿用", "Leave blank to keep for the same URL")
                    : t("可选", "Optional")
                }
                onChange={(event) => setKey(event.target.value)}
                disabled={!status || working || configuring}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {t("配置和密钥只保留到本次应用退出。", "Settings and key are kept for this app session.")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                "测试会发送固定指令，可能计入服务商用量。",
                "The connection test sends a fixed prompt and may count toward provider usage.",
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" disabled={!status || working || configuring}>
                {t("保存 API 配置", "Save API configuration")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!hasSettings || unsaved || working || configuring}
                onClick={() => void send("check")}
              >
                {t("测试连接", "Test connection")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!hasSettings || working || configuring}
                onClick={() => void configure(true)}
              >
                {t("清除配置", "Clear configuration")}
              </Button>
            </div>
          </form>
        )}

        {!configurationOpen && turns.length === 0 && !working && (
          <div className="mx-auto mt-[min(10vh,4rem)] grid max-w-96 gap-3">
            <div className="mb-1 flex flex-col items-center gap-2 text-center">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-slate-200/70 text-slate-700">
                <Bot className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="text-sm font-semibold">
                {t("你想怎样处理 JSON？", "What would you like to do with JSON?")}
              </p>
            </div>
            {suggestions.map((suggestion) => {
              const { icon: Icon, task, label, prompt } = suggestion;
              const suggestedScope = "scope" in suggestion ? suggestion.scope : undefined;
              return (
              <Button
                key={label}
                variant="outline"
                className="h-auto min-w-0 justify-start gap-2 whitespace-normal px-3 py-2.5 text-left"
                onClick={() => {
                  setInstruction(prompt);
                  setTask(task);
                  if (suggestedScope === "document" && sourceId !== undefined) {
                    setAttachment({ sourceId, scope: "document" });
                  }
                  composer.current?.focus();
                }}
              >
                <Icon className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
                <span className="flex-1">{label}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Button>
              );
            })}
          </div>
        )}

        {!configurationOpen &&
          turns.map((turn) => (
            <div key={turn.id} className="mb-3 grid gap-2">
              <section
                aria-label={t("已发送指令", "Sent instruction")}
                className="ml-6 rounded-lg bg-blue-50 p-3 text-sm"
              >
                <p className="mb-1 text-xs text-muted-foreground">{scopeLabel(turn.scope)}</p>
                <p className="whitespace-pre-wrap break-words">{turn.instruction}</p>
              </section>
              {turn.reply && (
                <section
                  className="grid gap-2 rounded-lg border bg-background p-3"
                  aria-label={t("AI 结果", "AI result")}
                >
                  <h3 className="text-sm font-medium">
                    {turn.reply.yq ? t("yq 表达式", "yq expression") : t("AI 回复", "AI response")}
                  </h3>
                  <pre className="whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{turn.reply.text}</pre>
                  {turn.reply.yq && (
                    <div className="grid gap-1.5" data-testid="desktop-ai-yq-preview">
                      <p className="text-xs font-medium text-muted-foreground">
                        {t("本地预览", "Local preview")}
                      </p>
                      {turn.reply.yq.preview.ok ? (
                        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded border bg-slate-50 p-2 text-xs">
                          {turn.reply.yq.preview.output.length > 6000
                            ? `${turn.reply.yq.preview.output.slice(0, 6000)}\n…`
                            : turn.reply.yq.preview.output}
                        </pre>
                      ) : (
                        <p className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                          {t(
                            `无法在本地预览：${turn.reply.yq.preview.error ?? "yq 子集不支持该表达式"}`,
                            `Cannot preview locally: ${turn.reply.yq.preview.error ?? "unsupported by the local yq subset"}`,
                          )}
                        </p>
                      )}
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          "预览由本地 yq 子集计算，仅用于核对结果。",
                          "Preview is computed by the local yq subset for verification only.",
                        )}
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (turn.reply)
                          void navigator.clipboard.writeText(turn.reply.text).catch((error) => setError(String(error)));
                      }}
                    >
                      {turn.reply.yq ? t("复制表达式", "Copy expression") : t("复制结果", "Copy result")}
                    </Button>
                    {turn.reply.yq?.preview.ok && onApplyResult && (
                      <Button
                        size="sm"
                        onClick={() => {
                          if (turn.reply?.yq) void applyResult(turn.reply.yq.applyText);
                        }}
                      >
                        {t("应用到当前文档", "Apply to current document")}
                      </Button>
                    )}
                    {turn.reply.yq?.preview.ok && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (turn.reply?.yq) void onOpenResult(turn.reply.yq.applyText);
                        }}
                      >
                        {t("在新标签打开结果", "Open result in a new tab")}
                      </Button>
                    )}
                    {turn.reply.validJson && (
                      <Button
                        size="sm"
                        onClick={() => {
                          if (turn.reply) void onOpenResult(turn.reply.text);
                        }}
                      >
                        {t("在新标签打开 JSON", "Open JSON in a new tab")}
                      </Button>
                    )}
                  </div>
                </section>
              )}
            </div>
          ))}
        {error && (
          <p className="my-2 break-words text-xs text-red-700" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="my-2 break-words text-xs text-muted-foreground" role="status">
            {notice}
          </p>
        )}
      </div>
      <footer className="shrink-0 border-t bg-background p-2.5">
        {working && (
          <div className="mb-2 flex items-center justify-between gap-2">
            <p role="status" className="text-xs text-muted-foreground">
              {cancelling ? t("正在取消…", "Cancelling…") : t("等待 API 回复…", "Waiting for the API…")}
            </p>
            <Button size="xs" variant="outline" disabled={cancelling} onClick={() => void cancel()}>
              {t("取消请求", "Cancel request")}
            </Button>
          </div>
        )}
        <div className="rounded-lg border bg-slate-50 p-2 focus-within:border-slate-400">
          <textarea
            ref={composer}
            aria-label={t("AI 指令", "AI instruction")}
            placeholder={t("输入关于 JSON 的问题或生成指令…", "Ask about JSON or describe what to generate…")}
            className="block h-[clamp(48px,12vh,116px)] w-full resize-none bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
            value={instruction}
            maxLength={maxInstructionBytes}
            disabled={working || configuring}
            onChange={(event) => setInstruction(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              event.preventDefault();
              if (instruction.trim()) submit();
            }}
          />
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
            <select
              className="h-7 max-w-full rounded border bg-background px-1.5 text-xs"
              aria-label={t("AI 任务", "AI task")}
              value={task}
              onChange={(event) => setTask(event.target.value as UiTask)}
              disabled={working || configuring}
            >
              <option value="ask">{t("问答", "Ask")}</option>
              <option value="json">{t("生成 JSON", "Generate JSON")}</option>
              <option value="yq">{t("生成 yq", "Generate yq")}</option>
            </select>
            <select
              className="h-7 max-w-full rounded border bg-background px-1.5 text-xs"
              aria-label={t("发送范围", "Context scope")}
              value={task === "yq" ? "document" : scope}
              onChange={(event) => setAttachment({ sourceId, scope: event.target.value as Scope })}
              disabled={working || configuring || sourceId === undefined || task === "yq"}
            >
              <option value="none">{scopeLabel("none")}</option>
              {sourceId !== undefined && <option value="selection">{scopeLabel("selection")}</option>}
              {sourceId !== undefined && <option value="document">{scopeLabel("document")}</option>}
            </select>
            <Button
              size="sm"
              className="ml-auto gap-1 px-2"
              disabled={!hasSettings || unsaved || configurationOpen || !instruction.trim() || working || configuring}
              onClick={submit}
              aria-label={t("发送", "Send")}
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              {t("发送", "Send")}
            </Button>
          </div>
        </div>
        <p className="mt-1.5 truncate px-0.5 text-xs text-muted-foreground" title={status?.endpoint ?? undefined}>
          {unsaved
            ? t("API 设置有未保存的更改", "Unsaved API settings")
            : (status?.model ?? t("请通过 API 设置连接服务", "Connect a service in API settings"))}
        </p>
      </footer>
    </aside>
  );
}
