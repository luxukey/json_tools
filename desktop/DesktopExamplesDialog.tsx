import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  EXAMPLE_PREVIEW_CHARS,
  examplesByCategory,
  previewExampleText,
  type ExampleCategory,
  type ExampleDocument,
} from "./lib/examples";

export interface DesktopExamplesDialogProps {
  open: boolean;
  isChinese: boolean;
  onSelect: (example: ExampleDocument) => void;
  onClose: () => void;
}

export default function DesktopExamplesDialog({ open, isChinese, onSelect, onClose }: DesktopExamplesDialogProps) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [tab, setTab] = useState<ExampleCategory>("examples");
  const items = useMemo(() => examplesByCategory(tab), [tab]);
  const [selectedId, setSelectedId] = useState<string>(() => examplesByCategory("examples")[0]?.id ?? "");

  useEffect(() => {
    if (!open) return;
    setTab("examples");
    setSelectedId(examplesByCategory("examples")[0]?.id ?? "");
  }, [open]);

  const selected = items.find((item) => item.id === selectedId) ?? items[0];

  function switchTab(next: ExampleCategory) {
    setTab(next);
    setSelectedId(examplesByCategory(next)[0]?.id ?? "");
  }

  const preview = selected ? previewExampleText(selected.text, EXAMPLE_PREVIEW_CHARS) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90vh] w-[94vw] max-w-5xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("示例与教程", "Examples & tutorials")}</DialogTitle>
          <DialogDescription>
            {t(
              "打开内置示例到新标签，原文和现有文件不受影响。",
              "Open a built-in example in a new tab without changing your current file.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-md border p-1" role="tablist" aria-label={t("示例分类", "Example categories")}>
            <button
              type="button"
              role="tab"
              id="examples-tab-examples"
              aria-selected={tab === "examples"}
              aria-controls="examples-panel"
              data-testid="examples-tab-examples"
              onClick={() => switchTab("examples")}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                tab === "examples" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              {t("示例", "Examples")}
            </button>
            <button
              type="button"
              role="tab"
              id="examples-tab-tutorial"
              aria-selected={tab === "tutorial"}
              aria-controls="examples-panel"
              data-testid="examples-tab-tutorial"
              onClick={() => switchTab("tutorial")}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                tab === "tutorial" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              {t("教程", "Tutorial")}
            </button>
          </div>
          <span className="text-xs text-muted-foreground">
            {t(`${items.length} 个条目`, `${items.length} items`)}
          </span>
        </div>

        <div
          id="examples-panel"
          role="tabpanel"
          aria-labelledby={tab === "examples" ? "examples-tab-examples" : "examples-tab-tutorial"}
          className="grid min-h-0 flex-1 gap-3 overflow-hidden lg:grid-cols-[minmax(220px,280px)_1fr]"
        >
          <div className="min-h-0 space-y-1.5 overflow-y-auto pr-1" role="listbox" aria-label={t("选择示例", "Choose an example")}>
            {items.map((example) => {
              const active = selected?.id === example.id;
              return (
                <button
                  key={example.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid={`example-card-${example.id}`}
                  onClick={() => setSelectedId(example.id)}
                  className={`block w-full rounded-md border p-2 text-left transition-colors ${
                    active ? "border-primary bg-muted" : "border-border hover:bg-muted/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{isChinese ? example.titleZh : example.title}</span>
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                      {example.language}
                    </span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                    {isChinese ? example.descriptionZh : example.description}
                  </p>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        example.category === "tutorial"
                          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {example.category === "tutorial" ? t("教程", "Tutorial") : t("示例", "Example")}
                    </span>
                    <span className="truncate font-mono text-[10px] text-muted-foreground">{example.fileName}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {selected && preview ? (
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto pr-1">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{isChinese ? selected.titleZh : selected.title}</h3>
                  <p className="text-xs text-muted-foreground">{isChinese ? selected.descriptionZh : selected.description}</p>
                </div>
                <Button
                  size="sm"
                  data-testid="examples-open"
                  onClick={() => onSelect(selected)}
                  aria-label={`${t("打开示例", "Open example")}: ${isChinese ? selected.titleZh : selected.title}`}
                >
                  {t("打开示例", "Open example")}
                </Button>
              </div>

              <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                <span>{selected.fileName}</span>
                <span>·</span>
                <span>{selected.language}</span>
                <span>·</span>
                <span>{selected.text.length} chars</span>
              </div>

              {selected.tutorialSteps && selected.tutorialSteps.length > 0 && (
                <div className="space-y-2" data-testid="tutorial-steps">
                  {selected.tutorialSteps.map((step, index) => (
                    <div key={`${index}-${step.title}`} className="rounded-md border p-2.5" data-testid={`tutorial-step-${index}`}>
                      <div className="text-xs font-semibold">
                        {index + 1}. {isChinese ? step.titleZh : step.title}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {isChinese ? step.bodyZh : step.body}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="min-h-0 rounded-md border bg-muted/30">
                <pre
                  data-testid="example-preview"
                  className="max-h-72 overflow-auto p-2 font-mono text-xs whitespace-pre"
                >
                  {preview.text}
                </pre>
                {preview.truncated && (
                  <div className="border-t px-2 py-1 text-[11px] text-muted-foreground">
                    {t(
                      `预览已截断，仅显示前 ${EXAMPLE_PREVIEW_CHARS} 个字符。`,
                      `Preview truncated to the first ${EXAMPLE_PREVIEW_CHARS} characters.`,
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center rounded-md border text-xs text-muted-foreground">
              {t("暂无示例", "No examples available")}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onClose} aria-label={t("关闭示例对话框", "Close examples dialog")}>
            {t("关闭", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
