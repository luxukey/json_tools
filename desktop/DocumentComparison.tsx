import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { EditorWrapper } from "@/lib/editor/editor";
import type { editorApi } from "@/lib/editor/types";
import {
  comparisonTextLimit,
  type CompareMode,
  type DocumentDifference,
  type compareDocuments,
} from "@/lib/worker/command/compareDocuments";
import { DocumentWorkCancelled } from "@/lib/worker/desktopWorker";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";

type Input = { name: string; text: string; fromFile?: boolean };
type Result = ReturnType<typeof compareDocuments> & { version: number; input: Input; reversed: boolean };
export interface ComparisonSession {
  input?: Input;
  result?: Result;
  mode: CompareMode;
  reversed: boolean;
  autoCompare?: boolean;
}

export default function DocumentComparison({
  id,
  name,
  model,
  editor,
  peers,
  session,
  inputLimit,
  onChange,
  onClose,
  isChinese,
  autoCompare,
}: {
  id: number;
  name: string;
  model: editorApi.ITextModel;
  editor: EditorWrapper;
  peers: { id: number; name: string; model: editorApi.ITextModel }[];
  session: ComparisonSession;
  inputLimit: () => number;
  onChange: (value: ComparisonSession) => void;
  onClose: () => void;
  isChinese: boolean;
  autoCompare?: boolean;
}) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [state, setState] = useState(session);
  const current = state.input;
  const result = state.result;
  const [version, setVersion] = useState(model.getVersionId());
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<DocumentDifference>();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const listener = model.onDidChangeContent(() => {
      setVersion(model.getVersionId());
      setSelected(undefined);
    });
    return () => {
      mounted.current = false;
      listener.dispose();
    };
  }, [model]);

  const autoCompared = useRef(false);
  useEffect(() => {
    if (!autoCompare || autoCompared.current || !current || result) return;
    autoCompared.current = true;
    void compare();
    // Auto-compare runs once when a deep link opens the comparison dialog with an input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCompare, current, result]);

  function update(next: ComparisonSession) {
    if (!mounted.current) return;
    const limit = Math.min(comparisonTextLimit, inputLimit());
    const length = next.input?.text.length ?? 0;
    if (length > limit && length > (current?.text.length ?? 0)) {
      toast.error(t("工作区剩余容量不足。", "The workspace has insufficient text capacity."));
      return;
    }
    if (next.result && next.result.input !== next.input && length + next.result.input.text.length > limit) {
      next = { ...next, result: undefined };
    }
    setState(next);
    onChange(next);
    setSelected(undefined);
  }

  async function load(reload: boolean) {
    setBusy(true);
    try {
      const file = await invoke<Input | null>("read_comparison_file", { documentId: id, reload });
      if (file) update({ ...state, input: { ...file, fromFile: true } });
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  }

  function selectPeer(peerId: string) {
    const peer = peers.find(({ id }) => String(id) === peerId);
    if (!peer) return;
    if (peer.model.getValueLength() > comparisonTextLimit) {
      toast.error(t("所选文档超出比较容量。", "The selected document is too large to compare."));
      return;
    }
    update({ ...state, input: { name: peer.name, text: peer.model.getValue() } });
  }

  async function compare() {
    if (!current) return;
    if (model.getValueLength() > comparisonTextLimit) {
      toast.error(t("当前文档超出比较容量。", "The current document is too large to compare."));
      return;
    }
    const version = model.getVersionId();
    const source = model.getValue();
    const [left, right] = state.reversed ? [current.text, source] : [source, current.text];
    setBusy(true);
    try {
      const answer = await editor.worker().compareDocuments(left, right, state.mode);
      update({ ...state, result: { ...answer, version, input: current, reversed: state.reversed } });
    } catch (error) {
      if (!(error instanceof DocumentWorkCancelled)) toast.error(String(error));
    } finally {
      setBusy(false);
    }
  }

  const stale =
    !!result &&
    (result.version !== version ||
      result.input !== current ||
      result.reversed !== state.reversed ||
      (result.mode !== state.mode && !result.fallback) ||
      (!!result.fallback && state.mode !== "structure"));
  const changeLabel = (entry: DocumentDifference) =>
    entry.left && entry.right ? t("变更", "Changed") : entry.left ? t("删除", "Removed") : t("新增", "Added");

  function excerpt(left: boolean) {
    const range = left ? selected?.left : selected?.right;
    if (!range || !current) return null;
    const sourceSide = left !== state.reversed;
    const value = sourceSide ? model.getValue() : current.text;
    const start = Math.max(0, range.offset - 45);
    const end = Math.min(value.length, range.offset + Math.min(range.length, 100) + 45);
    const before = value.slice(start, range.offset);
    const change = value.slice(range.offset, range.offset + Math.min(range.length, 100));
    const after = value.slice(range.offset + Math.min(range.length, 100), end);
    return (
      <div className="min-w-0">
        <p className="px-2 text-xs text-muted-foreground">
          {sourceSide ? name : current.name} · {range.offset}
        </p>
        <pre className="whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">
          {before}
          <mark>{change}</mark>
          {after}
        </pre>
        {sourceSide && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              onClose();
              editor.revealOffset(range.offset);
            }}
          >
            {t("定位到源码", "Reveal in source")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[92vh] w-[92vw] max-w-4xl overflow-auto">
        <DialogHeader>
          <DialogTitle>{t("比较本地文档", "Compare local documents")}</DialogTitle>
          <DialogDescription>
            {state.reversed ? `${current?.name ?? "—"} → ${name}` : `${name} → ${current?.name ?? "—"}`}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void load(false)}>
            {t("选择对比文件", "Choose comparison file")}
          </Button>
          {current?.fromFile && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void load(true)}>
              {t("重新载入", "Reload")}
            </Button>
          )}
          {peers.length > 0 && (
            <select
              aria-label={t("选择标签快照", "Choose tab snapshot")}
              className="rounded border px-2 text-sm"
              value=""
              disabled={busy}
              onChange={(event) => selectPeer(event.target.value)}
            >
              <option value="">{t("选择标签快照", "Choose tab snapshot")}</option>
              {peers.map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.name}
                </option>
              ))}
            </select>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => update({ ...state, input: { name: t("示例", "Example"), text: '{"example":true}\n' } })}
          >
            {t("加载示例", "Load comparison example")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => update({ ...state, input: { name: t("空白文本", "Empty text"), text: "" } })}
          >
            {t("使用空白文本", "Use empty text")}
          </Button>
        </div>
        <textarea
          aria-label={t("对比文本", "Comparison text")}
          placeholder={t("粘贴对比文本", "Paste comparison text")}
          value={current?.text ?? ""}
          disabled={busy}
          maxLength={comparisonTextLimit}
          className="min-h-24 w-full rounded border p-2 font-mono text-sm"
          onChange={(event) =>
            update({ ...state, input: { name: t("粘贴文本", "Pasted text"), text: event.target.value } })
          }
        />
        <div className="flex flex-wrap gap-2">
          <select
            aria-label={t("比较方式", "Comparison mode")}
            value={state.mode}
            disabled={busy}
            className="rounded border px-2 text-sm"
            onChange={(event) => update({ ...state, mode: event.target.value as CompareMode })}
          >
            <option value="structure">{t("结构比较", "Structural")}</option>
            <option value="text">{t("文本比较", "Text")}</option>
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !current}
            onClick={() => update({ ...state, reversed: !state.reversed })}
          >
            {t("交换比较方向", "Reverse comparison direction")}
          </Button>
          <Button size="sm" disabled={busy || !current} onClick={() => void compare()}>
            {t("开始比较", "Run comparison")}
          </Button>
        </div>
        <p role="status" className="text-sm text-muted-foreground">
          {busy
            ? t("正在处理…", "Working…")
            : !current
              ? t("尚未载入对比内容", "Comparison input is empty")
              : stale
                ? t("结果已过期，请重新比较", "Result is outdated. Run comparison again.")
                : result
                  ? result.total
                    ? t(`${result.total} 处差异`, `${result.total} differences`)
                    : t("无差异", "No differences")
                  : ""}
        </p>
        {result?.fallback && !stale && (
          <p className="text-xs text-muted-foreground">
            {result.fallback === "invalid"
              ? t("输入不是有效 JSON，已使用文本比较。", "Invalid JSON. Showing text differences.")
              : result.fallback === "duplicate"
                ? t("存在重复键，已使用文本比较。", "Duplicate keys. Showing text differences.")
                : t("结构预算已用完，已使用文本比较。", "Structure exceeds the budget. Showing text differences.")}
          </p>
        )}
        {result && !stale && result.differences.length > 0 && (
          <ul className="max-h-36 overflow-auto rounded border">
            {result.differences.map((entry, index) => (
              <li key={index}>
                <button
                  className="block w-full truncate px-2 py-1 text-left text-sm hover:bg-muted"
                  onClick={() => setSelected(entry)}
                >
                  {changeLabel(entry)} · {entry.path === undefined ? index + 1 : entry.path || "$"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && !stale && (
          <div className="grid grid-cols-2 gap-2">
            {excerpt(true)}
            {excerpt(false)}
            {selected.path !== undefined && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(selected.path!).catch((error) => toast.error(String(error)));
                }}
              >
                {t("复制 JSON Pointer", "Copy JSON Pointer")}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
