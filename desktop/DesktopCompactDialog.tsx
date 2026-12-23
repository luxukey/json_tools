import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { parseStructuredDocument } from "./lib/multiFormat";
import {
  DEFAULT_COMPACT_OPTIONS,
  compactStructuredText,
  type CompactChangeKind,
  type CompactOptions,
} from "./lib/recursiveCompact";

type CompactDialogProps = {
  open: boolean;
  isChinese: boolean;
  documentText: string;
  documentName: string;
  onApply: (text: string) => boolean | Promise<boolean>;
  onClose: () => void;
};

function encodePreserveKeys(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

export default function DesktopCompactDialog({
  open,
  isChinese,
  documentText,
  documentName,
  onApply,
  onClose,
}: CompactDialogProps) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [removeEmpty, setRemoveEmpty] = useState(DEFAULT_COMPACT_OPTIONS.removeEmpty);
  const [unwrapSingleKey, setUnwrapSingleKey] = useState(DEFAULT_COMPACT_OPTIONS.unwrapSingleKey);
  const [unwrapSingleItemArray, setUnwrapSingleItemArray] = useState(DEFAULT_COMPACT_OPTIONS.unwrapSingleItemArray);
  const [dropNull, setDropNull] = useState(DEFAULT_COMPACT_OPTIONS.dropNull);
  const [preserveRaw, setPreserveRaw] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRemoveEmpty(DEFAULT_COMPACT_OPTIONS.removeEmpty);
    setUnwrapSingleKey(DEFAULT_COMPACT_OPTIONS.unwrapSingleKey);
    setUnwrapSingleItemArray(DEFAULT_COMPACT_OPTIONS.unwrapSingleItemArray);
    setDropNull(DEFAULT_COMPACT_OPTIONS.dropNull);
    setPreserveRaw("");
    setBusy(false);
  }, [open]);

  const source = useMemo(() => {
    let json = documentText;
    let alreadyJson = false;
    try {
      JSON.parse(documentText);
      alreadyJson = true;
    } catch {
      alreadyJson = false;
    }
    if (!alreadyJson) {
      const parsed = parseStructuredDocument(documentText, { fileName: documentName });
      if (!parsed.ok || parsed.json === undefined) {
        return {
          ok: false as const,
          message:
            parsed.diagnostics[0]?.message ??
            t("当前文档不是可解析的结构化格式。", "The current document is not a parsable structured format."),
        };
      }
      json = parsed.json;
    }
    return { ok: true as const, json };
  }, [documentName, documentText, isChinese]);

  const result = useMemo(() => {
    if (!source.ok) return null;
    const options: CompactOptions = {
      removeEmpty,
      unwrapSingleKey,
      unwrapSingleItemArray,
      dropNull,
      preserveKeys: encodePreserveKeys(preserveRaw),
    };
    return compactStructuredText(source.json, options);
  }, [source, removeEmpty, unwrapSingleKey, unwrapSingleItemArray, dropNull, preserveRaw]);

  const kindLabel = (kind: CompactChangeKind) => {
    switch (kind) {
      case "empty-object":
        return t("移除空对象", "Remove empty object");
      case "empty-array":
        return t("移除空数组", "Remove empty array");
      case "dropped-null":
        return t("移除 null", "Drop null");
      case "unwrapped-key":
        return t("解开单键包装", "Unwrap single key");
      case "unwrapped-array":
        return t("解开单元素数组", "Unwrap single-item array");
    }
  };

  const hasChanges = !!result && result.ok && result.changed;

  async function apply() {
    if (!result || !result.ok || !result.changed || busy) return;
    setBusy(true);
    try {
      const applied = await onApply(result.text);
      if (applied) onClose();
    } finally {
      setBusy(false);
    }
  }

  const toggles: { label: string; checked: boolean; set: (value: boolean) => void }[] = [
    {
      label: t("移除空对象和空数组", "Remove empty objects and arrays"),
      checked: removeEmpty,
      set: setRemoveEmpty,
    },
    {
      label: t("解开只含一个键的对象", "Unwrap objects with a single key"),
      checked: unwrapSingleKey,
      set: setUnwrapSingleKey,
    },
    {
      label: t("解开只含一个元素的数组", "Unwrap single-item arrays"),
      checked: unwrapSingleItemArray,
      set: setUnwrapSingleItemArray,
    },
    {
      label: t("移除 null 值", "Drop null values"),
      checked: dropNull,
      set: setDropNull,
    },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent className="w-[94vw] max-w-3xl" data-testid="desktop-compact-dialog">
        <DialogHeader>
          <DialogTitle>{t("递归精简", "Recursive compact")}</DialogTitle>
          <DialogDescription>
            {t(
              "预览递归精简后的结构和变更明细，确认后应用到当前文档（可撤销）。",
              "Preview the recursively compacted structure and its changes before applying them to the current document (undoable).",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-2 rounded border p-3 sm:grid-cols-2">
            {toggles.map(({ label, checked, set }) => (
              <label key={label} className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-slate-900"
                  checked={checked}
                  onChange={(event) => set(event.target.checked)}
                />
                <span>{label}</span>
              </label>
            ))}
            <label className="grid gap-1 text-xs sm:col-span-2">
              <span>{t("保留的键（逗号分隔）", "Preserve keys (comma separated)")}</span>
              <Input
                className="h-7 text-xs"
                value={preserveRaw}
                placeholder={t("例如 id, version", "e.g. id, version")}
                onChange={(event) => setPreserveRaw(event.target.value)}
              />
            </label>
          </div>

          {!source.ok && (
            <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" role="alert">
              {source.message}
            </p>
          )}

          {result && !result.ok && (
            <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700" role="alert">
              {result.diagnostics[0]?.message ?? t("无法精简当前文档。", "Unable to compact the current document.")}
            </p>
          )}

          {result && result.ok && (
            <>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium">
                  {result.changed
                    ? t(`共 ${result.changes.length} 处变更`, `${result.changes.length} change(s)`)
                    : t("没有可精简的内容", "Nothing to compact")}
                </span>
                <span className="text-muted-foreground">
                  {t(`原 ${(source.json ?? documentText).length} 字符 → 精简后 ${result.text.length} 字符`, `${(source.json ?? documentText).length} → ${result.text.length} chars`)}
                </span>
              </div>

              {result.changes.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded border">
                  <table className="w-full table-fixed text-left text-xs">
                    <tbody>
                      {result.changes.map((change, index) => (
                        <tr key={`${change.path}-${change.kind}-${index}`} className="border-b last:border-b-0">
                          <td className="w-44 truncate px-2 py-1 font-mono text-[11px]" title={change.path}>
                            {change.path}
                          </td>
                          <td className="w-32 px-2 py-1 text-muted-foreground">{kindLabel(change.kind)}</td>
                          <td className="truncate px-2 py-1 font-mono text-[11px]" title={`${change.before} → ${change.after}`}>
                            {change.before} → {change.after}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div>
                <p className="mb-1 text-xs font-medium">{t("结果预览", "Result preview")}</p>
                <pre className="max-h-64 overflow-auto rounded border bg-muted/40 p-2 text-xs whitespace-pre">
                  {result.text.length > 12000 ? `${result.text.slice(0, 12000)}\n…` : result.text}
                </pre>
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button disabled={!hasChanges || busy} onClick={() => void apply()}>
            {busy ? t("正在应用…", "Applying…") : t("应用到当前文档", "Apply to document")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
