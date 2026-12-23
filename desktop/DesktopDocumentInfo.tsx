import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatBytes, type DocumentInfo } from "./lib/docInfo";

export interface DesktopDocumentInfoProps {
  open: boolean;
  isChinese: boolean;
  info: DocumentInfo;
  fileName?: string;
  onClose: () => void;
}

export default function DesktopDocumentInfo({ open, isChinese, info, fileName, onClose }: DesktopDocumentInfoProps) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);

  const stats: { label: string; value: string; testId?: string }[] = [
    { label: t("字节大小", "Size"), value: formatBytes(info.bytes), testId: "docinfo-bytes" },
    { label: t("字符数", "Characters"), value: String(info.chars), testId: "docinfo-chars" },
    { label: t("行数", "Lines"), value: String(info.lines), testId: "docinfo-lines" },
    { label: t("格式", "Format"), value: info.format, testId: "docinfo-format" },
    { label: t("根类型", "Root type"), value: info.rootType, testId: "docinfo-root" },
    { label: t("节点数", "Nodes"), value: String(info.nodes), testId: "docinfo-nodes" },
    { label: t("最大深度", "Max depth"), value: String(info.maxDepth), testId: "docinfo-depth" },
    { label: t("唯一键数", "Unique keys"), value: String(info.keys), testId: "docinfo-keys" },
  ];

  const typeCounts: { key: string; label: string; count: number }[] = [
    { key: "objects", label: t("对象", "Objects"), count: info.objects },
    { key: "arrays", label: t("数组", "Arrays"), count: info.arrays },
    { key: "strings", label: t("字符串", "Strings"), count: info.strings },
    { key: "numbers", label: t("数字", "Numbers"), count: info.numbers },
    { key: "booleans", label: t("布尔值", "Booleans"), count: info.booleans },
    { key: "nulls", label: t("空值", "Nulls"), count: info.nulls },
  ];
  const maxTypeCount = Math.max(1, ...typeCounts.map((item) => item.count));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90vh] w-[94vw] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <DialogTitle>{t("文档信息", "Document info")}</DialogTitle>
            <span
              data-testid="docinfo-validity"
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                info.valid
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
              }`}
            >
              {info.valid ? t("有效", "Valid") : t("无效 / 非 JSON", "Invalid / not JSON")}
            </span>
          </div>
          <DialogDescription className="truncate font-mono text-xs" title={fileName}>
            {fileName ? `${fileName} · ${info.format} · ${formatBytes(info.bytes)}` : `${info.format} · ${formatBytes(info.bytes)}`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto py-1 pr-1">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.label} className="rounded border bg-muted/30 p-2">
                <div className="text-[11px] text-muted-foreground">{stat.label}</div>
                <div className="truncate font-mono text-sm font-medium" data-testid={stat.testId} title={stat.value}>
                  {stat.value}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2 rounded border p-3">
            <div className="text-xs font-medium text-muted-foreground">{t("值类型统计", "Value counts")}</div>
            <div className="space-y-1.5">
              {typeCounts.map((item) => (
                <div key={item.key} className="flex items-center gap-2 text-xs" data-testid={`docinfo-count-${item.key}`}>
                  <span className="w-20 shrink-0 text-muted-foreground">{item.label}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded bg-muted">
                    <div
                      className="h-full rounded bg-primary"
                      style={{ width: `${info.nodes > 0 ? (item.count / maxTypeCount) * 100 : 0}%` }}
                    />
                  </div>
                  <span className="w-10 shrink-0 text-right font-mono">{item.count}</span>
                </div>
              ))}
            </div>
          </div>

          {info.rootType === "object" && info.topLevelKeys !== null && (
            <div className="space-y-2 rounded border p-3">
              <div className="text-xs font-medium text-muted-foreground">
                {t("顶层键", "Top-level keys")} ({info.topLevelKeys.length})
              </div>
              {info.topLevelKeys.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("空对象", "Empty object")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5" data-testid="docinfo-top-keys">
                  {info.topLevelKeys.map((key) => (
                    <span key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                      {key}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {typeof info.arrayLength === "number" && (
            <div className="flex items-center justify-between rounded border p-3 text-xs">
              <span className="text-muted-foreground">{t("数组长度", "Array length")}</span>
              <span className="font-mono font-medium" data-testid="docinfo-array-length">
                {info.arrayLength}
              </span>
            </div>
          )}

          {typeof info.firstLine === "string" && (
            <div className="space-y-1 rounded border p-3">
              <div className="text-xs font-medium text-muted-foreground">{t("首行", "First line")}</div>
              <pre className="overflow-x-auto whitespace-pre rounded bg-muted/30 p-1.5 font-mono text-xs">{info.firstLine}</pre>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onClose} aria-label={t("关闭文档信息", "Close document info")}>
            {t("关闭", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
