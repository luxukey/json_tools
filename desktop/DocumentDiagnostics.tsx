import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import StatusBar from "@/containers/editor/components/StatusBar";
import type { EditorWrapper } from "@/lib/editor/editor";
import type { editorApi } from "@/lib/editor/types";
import { useTree } from "@/stores/treeStore";
import { printParseErrorCode } from "jsonc-parser";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

const chineseErrors: Record<string, string> = {
  InvalidSymbol: "无效的符号",
  InvalidNumberFormat: "数字格式无效",
  PropertyNameExpected: "缺少属性名或属性名引号",
  ValueExpected: "缺少 JSON 值",
  ColonExpected: "缺少冒号",
  CommaExpected: "缺少逗号",
  CloseBraceExpected: "缺少右花括号",
  CloseBracketExpected: "缺少右方括号",
  EndOfFileExpected: "根值后有多余内容",
  InvalidCommentToken: "严格 JSON 中不能使用注释",
  UnexpectedEndOfComment: "注释未闭合",
  UnexpectedEndOfString: "字符串未闭合",
  UnexpectedEndOfNumber: "数字不完整",
  InvalidUnicode: "无效的 Unicode 转义",
  InvalidEscapeCharacter: "无效的转义字符",
  InvalidCharacter: "无效字符",
};

export default function DocumentDiagnostics({
  editor,
  model,
  isChinese,
  textOnly = false,
  onRepair,
}: {
  editor: EditorWrapper;
  model: editorApi.ITextModel;
  isChinese: boolean;
  textOnly?: boolean;
  onRepair: () => void;
}) {
  const tree = useTree("main");
  const [version, setVersion] = useState(() => model.getVersionId());
  const [opened, setOpened] = useState(false);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    const observer = model.onDidChangeContent(() => {
      setVersion(model.getVersionId());
      setSelected(0);
    });
    return () => observer.dispose();
  }, [model]);

  const native = editor.model() === model && editor.isNativeFormat;
  const formatLabel = editor.formatLabel;
  const parsed = !textOnly && editor.model() === model && editor.parsedVersion === version;
  const errors = !native && parsed ? (tree.errors ?? []) : [];
  const warnings = !native && parsed ? (tree.duplicateKeys ?? []) : [];
  const errorCount = native
    ? parsed
      ? editor.formatDiagnostics.length
      : 0
    : errors.length
      ? (tree.errorCount ?? errors.length)
      : 0;
  const diagnostics = native
    ? (parsed ? editor.formatDiagnostics : []).map((issue) => ({
        offset: issue.offset,
        length: issue.length,
        message: issue.message,
        excerpt: issue.excerpt ?? "",
      }))
    : [
        ...errors.map((issue) => {
          const code = issue.error === undefined ? "" : printParseErrorCode(issue.error);
          const name = code ? code.replace(/([a-z])([A-Z])/g, "$1 $2") : "Invalid JSON";
          return {
            offset: issue.offset,
            length: issue.length,
            message: (isChinese ? chineseErrors[code] : name) ?? "JSON 语法错误",
            excerpt: issue.context.join("").replace(/\s+/g, " ").trim(),
          };
        }),
        ...warnings.map((issue) => ({
          offset: issue.offset,
          length: issue.length,
          message: isChinese ? `重复键 ${JSON.stringify(issue.key)}` : `Duplicate key ${JSON.stringify(issue.key)}`,
          excerpt: "",
        })),
      ].sort((a, b) => a.offset - b.offset);

  function reveal(index: number) {
    const item = diagnostics[index];
    if (!item || editor.model() !== model || model.getVersionId() !== version) return;
    setSelected(index);
    const range = editor.range(item.offset, Math.max(1, item.length));
    editor.revealPosition(range.startLineNumber, range.startColumn);
    editor.editor.setSelection(range);
  }

  const summary = textOnly
    ? isChinese
      ? "轻量文本状态"
      : "Lightweight text status"
    : model.getValueLength() === 0
      ? isChinese
        ? "空白文档"
        : "Empty document"
      : !parsed
        ? isChinese
          ? "正在校验…"
          : "Validating…"
        : errorCount
          ? isChinese
            ? `${errorCount} 处语法错误`
            : `${errorCount} syntax error${errorCount === 1 ? "" : "s"}`
          : warnings.length
            ? isChinese
              ? "存在重复键"
              : "Duplicate keys"
            : isChinese
              ? native
                ? `有效的 ${formatLabel}`
                : "有效 JSON"
              : `Valid ${formatLabel}`;
  const current = Math.min(selected, diagnostics.length - 1);
  const Icon = diagnostics.length ? CircleAlert : parsed && model.getValueLength() ? CircleCheck : Info;
  return (
    <Popover open={opened} onOpenChange={setOpened}>
      <PopoverTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className={`h-7 w-7 shrink-0 p-0 ${errorCount ? "text-red-600" : warnings.length ? "text-amber-600" : ""}`}
          aria-label={summary}
          title={summary}
          data-testid={diagnostics.length > 0 ? "document-diagnostics" : "document-status"}
        >
          <Icon className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverContent
          align="end"
          className="w-[min(25rem,calc(100vw-1rem))] p-2"
          onOpenAutoFocus={(event) => {
            if (diagnostics.length) {
              event.preventDefault();
              reveal(0);
            }
          }}
          onFocusOutside={(event) => event.preventDefault()}
        >
          <div role="status" className="px-1 text-xs font-medium">
            {summary}
          </div>
          <StatusBar compact />
          {diagnostics.length > 0 && (
            <section aria-label={isChinese ? "错误诊断" : "Diagnostics"} className="border-t">
              <div className="flex items-center gap-1 py-1">
                <Button size="xs" variant="outline" disabled={current <= 0} onClick={() => reveal(current - 1)}>
                  {isChinese ? "上一处" : "Previous issue"}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={current >= diagnostics.length - 1}
                  onClick={() => reveal(current + 1)}
                >
                  {isChinese ? "下一处" : "Next issue"}
                </Button>
                {!native && !!errorCount && (
                  <Button size="xs" variant="outline" onClick={onRepair}>
                    {isChinese ? "预览修复" : "Preview repair"}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  aria-label={isChinese ? "关闭错误面板" : "Close diagnostics"}
                  onClick={() => {
                    setOpened(false);
                    editor.editor.focus();
                  }}
                >
                  <X className="h-3 w-3" />
                </Button>
              </div>
              <ul className="max-h-32 overflow-auto">
                {diagnostics.map((item, index) => {
                  const { lineNumber, column } = model.getPositionAt(item.offset);
                  return (
                    <li key={`${item.offset}-${index}`}>
                      <button
                        className="block w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-muted aria-[current=true]:bg-muted"
                        aria-current={index === current}
                        onClick={() => reveal(index)}
                      >
                        <span className="me-2 font-mono">
                          {lineNumber}:{column}
                        </span>
                        {item.message}
                        {item.excerpt && <span className="ms-2 font-mono text-muted-foreground">{item.excerpt}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
}
