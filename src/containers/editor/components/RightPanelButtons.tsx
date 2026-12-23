import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import ViewSearchInput from "@/components/ui/search/ViewSearchInput";
import { Switch } from "@/components/ui/switch";
import SwapButton from "@/containers/editor/mode/SwapButton";
import { ViewMode } from "@/lib/db/config";
import { isDesktop } from "@/lib/editor/platform";
import { useEditorStore } from "@/stores/editorStore";
import { useConfigFromCookies } from "@/stores/hook";
import { useStatusStore } from "@/stores/statusStore";
import { includes } from "lodash-es";
import { useTranslations, useLocale } from "next-intl";
import { getEditorState } from "@/stores/editorStore";
import { toast } from "sonner";
import { saveExportText } from "../../../../desktop/lib/nativeWorkspace";
import { ClipboardCopy, FileDown, ArrowLeftToLine } from "lucide-react";
import { useShallow } from "zustand/shallow";
import { useState } from "react";
import FullScreenButton from "./FullScreenButton";

export default function RightPanelButtons({ viewMode }: { viewMode: ViewMode }) {
  const cc = useConfigFromCookies();
  const t = useTranslations();
  const runCommand = useEditorStore((state) => state.runCommand);
  const { enableTextCompare, setEnableTextCompare } = useStatusStore(
    useShallow((state) => ({
      enableTextCompare: state._hasHydrated ? state.enableTextCompare : cc.enableTextCompare,
      setEnableTextCompare: state.setEnableTextCompare,
    })),
  );

  return (
    <div className="flex items-center pl-2 ml-auto space-x-2">
      {viewMode === ViewMode.Text && (
        <>
          <div className="flex items-center rounded-md pl-1 bg-muted text-zinc-600">
            <Switch checked={enableTextCompare} onCheckedChange={setEnableTextCompare} />
            <Button className="px-2" onClick={() => runCommand("compare")}>
              {t(enableTextCompare ? "TextCompare" : "compare")}
            </Button>
          </div>
          {!isDesktop && <SwapButton variant="icon-outline" className="px-2" />}
          {isDesktop && <QueryResultActions />}
        </>
      )}
      {includes<ViewMode>([ViewMode.Graph, ViewMode.Table, ViewMode.Columns], viewMode) && <ViewSearchInput />}
      <FullScreenButton />
    </div>
  );
}


function QueryResultActions() {
  const locale = useLocale();
  const isChinese = locale.startsWith("zh");
  const main = useEditorStore((state) => state.main);
  const secondary = useEditorStore((state) => state.secondary);
  const resultSourceName = useStatusStore((state) => state.resultSourceName);
  const resultSourceVersion = useStatusStore((state) => state.resultSourceVersion);
  const resultSourceTabId = useStatusStore((state) => state.resultSourceTabId);
  const sourceDocumentName = useStatusStore((state) => state.sourceDocumentName);
  const sourceDocumentVersion = useStatusStore((state) => state.sourceDocumentVersion);
  const sourceDocumentTabId = useStatusStore((state) => state.sourceDocumentTabId);
  const [confirmStaleApply, setConfirmStaleApply] = useState(false);

  if (!main || !secondary) return null;

  const readResult = () => secondary.text() ?? "";
  const fromOtherDocument = !!resultSourceTabId && !!sourceDocumentTabId && resultSourceTabId !== sourceDocumentTabId;
  const staleVersion = !fromOtherDocument && resultSourceVersion > 0 && resultSourceVersion !== sourceDocumentVersion;
  const provenanceLabel = isChinese
    ? `结果来源：${resultSourceName} · v${resultSourceVersion}`
    : `Result source: ${resultSourceName} · v${resultSourceVersion}`;

  const copyResult = async () => {
    const text = readResult();
    if (!text) {
      toast.error(isChinese ? "右侧没有可复制的结果。" : "There is no result on the right to copy.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(isChinese ? "已复制对比结果" : "Result copied");
    } catch (error) {
      toast.error(String(error));
    }
  };

  const saveResult = async () => {
    const text = readResult();
    if (!text) {
      toast.error(isChinese ? "右侧没有可另存的结果。" : "There is no result on the right to save.");
      return;
    }
    try {
      const name = (getStateName() || "query").replace(/\.[^.]+$/, "") + "-result.json";
      const outcome = await saveExportText(name, text, "json");
      if (outcome.saved) toast.success(isChinese ? "已另存结果" : "Result saved");
    } catch (error) {
      toast.error(String(error));
    }
  };

  const applyResult = (confirmed = false) => {
    const text = readResult();
    if (!text) {
      toast.error(isChinese ? "右侧没有可应用的结果。" : "There is no result on the right to apply.");
      return;
    }
    if (fromOtherDocument) {
      toast.error(
        isChinese
          ? `该结果来自 ${resultSourceName}，请先切回来源文档再应用。`
          : `This result came from ${resultSourceName}; switch back to the source document before applying.`,
      );
      return;
    }
    try {
      JSON.parse(text);
    } catch (error) {
      toast.error(isChinese ? `结果不是有效 JSON：${String(error)}` : `Result is not valid JSON: ${String(error)}`);
      return;
    }
    if (staleVersion && !confirmed) {
      setConfirmStaleApply(true);
      return;
    }
    const model = main.model();
    if (!model) return;
    main.editor.pushUndoStop();
    main.editor.executeEdits("apply-query-result", [
      { range: model.getFullModelRange(), text, forceMoveMarkers: true },
    ]);
    main.editor.pushUndoStop();
    main.editor.focus();
    setConfirmStaleApply(false);
    toast.success(isChinese ? "已应用到源文档，可撤销" : "Applied to the source document; undo is available");
  };

  return (
    <>
    <div className="flex items-center gap-0.5" data-testid="query-result-actions">
      <span
        className="mr-1 max-w-44 truncate text-[11px] text-muted-foreground"
        data-testid="query-result-provenance"
        data-stale={staleVersion ? "true" : "false"}
        title={
          fromOtherDocument
            ? isChinese
              ? `${provenanceLabel}（当前文档：${sourceDocumentName}）`
              : `${provenanceLabel} (current document: ${sourceDocumentName})`
            : staleVersion
              ? isChinese
                ? `${provenanceLabel}（当前文档已更新到 v${sourceDocumentVersion}）`
                : `${provenanceLabel} (current document is now v${sourceDocumentVersion})`
              : provenanceLabel
        }
      >
        {isChinese ? "来源" : "Source"} {resultSourceName} · v{resultSourceVersion}
        {staleVersion ? (isChinese ? "（已过期）" : " (stale)") : ""}
      </span>
      <Button size="xs" variant="ghost" className="h-7 px-1.5 text-xs" onClick={() => void copyResult()} title={isChinese ? "复制右侧结果" : "Copy result"}>
        <ClipboardCopy className="mr-1 h-3.5 w-3.5" />
        {isChinese ? "复制" : "Copy"}
      </Button>
      <Button size="xs" variant="ghost" className="h-7 px-1.5 text-xs" onClick={() => void saveResult()} title={isChinese ? "另存右侧结果" : "Save result"}>
        <FileDown className="mr-1 h-3.5 w-3.5" />
        {isChinese ? "另存" : "Save"}
      </Button>
      <Button
        size="xs"
        variant="ghost"
        className="h-7 px-1.5 text-xs"
        onClick={() => applyResult()}
        disabled={fromOtherDocument}
        title={
          fromOtherDocument
            ? isChinese
              ? `请先切回来源文档 ${resultSourceName}`
              : `Switch back to source document ${resultSourceName} first`
            : isChinese
              ? "应用到源文档"
              : "Apply to source"
        }
      >
        <ArrowLeftToLine className="mr-1 h-3.5 w-3.5" />
        {isChinese ? "应用" : "Apply"}
      </Button>
    </div>
    <Dialog open={confirmStaleApply} onOpenChange={setConfirmStaleApply}>
      <DialogContent data-testid="stale-apply-confirm">
        <DialogHeader>
          <DialogTitle>{isChinese ? "应用过期结果？" : "Apply stale result?"}</DialogTitle>
          <DialogDescription>
            {isChinese
              ? `结果基于 ${resultSourceName} 的 v${resultSourceVersion} 生成，当前文档已是 v${sourceDocumentVersion}。继续应用会用旧结果覆盖当前内容，是否继续？`
              : `This result was generated from ${resultSourceName} at v${resultSourceVersion}, but the current document is now v${sourceDocumentVersion}. Applying will overwrite the current content with the stale result. Continue?`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={() => setConfirmStaleApply(false)}>
            {isChinese ? "取消" : "Cancel"}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => applyResult(true)}>
            {isChinese ? "仍然应用" : "Apply anyway"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

function getStateName() {
  const state = useStatusStore.getState();
  return state.sourceDocumentName;
}
