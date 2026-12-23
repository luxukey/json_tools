import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { draftDirectory } from "./lib/nativeWorkspace";
import { loadAppVersion } from "./lib/appVersion";
import {
  MAX_ASSISTANT_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_ASSISTANT_WIDTH,
  MIN_SIDEBAR_WIDTH,
} from "./lib/drafts";
import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  saveDesktopSettings,
  validateDesktopSettings,
  type DesktopSettings,
} from "./lib/settings";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isChinese: boolean;
  onApplied?: (settings: DesktopSettings) => void;
}

export function DesktopSettingsDialog({ open, onOpenChange, isChinese, onApplied }: Props) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [draft, setDraft] = useState<DesktopSettings | null>(null);
  const [committed, setCommitted] = useState<DesktopSettings | null>(null);
  const [directory, setDirectory] = useState<string | null>(null);
  const [version, setVersion] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setConfirmReset(false);
    setError(null);
    const loaded = loadDesktopSettings();
    setCommitted(loaded);
    setDraft(loaded);
    void loadAppVersion().then((value) => active && setVersion(value));
    void draftDirectory().then((value) => active && setDirectory(value));
    return () => {
      active = false;
    };
  }, [open]);

  const update = (patch: Partial<DesktopSettings>) => {
    setError(null);
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const apply = () => {
    if (!draft) return;
    const checked = validateDesktopSettings(draft);
    if (!checked.ok) {
      setError(t(`以下设置无效：${checked.errors.join("、")}`, `Invalid settings: ${checked.errors.join(", ")}`));
      return;
    }
    saveDesktopSettings(checked.value);
    setCommitted(checked.value);
    onApplied?.(checked.value);
    onOpenChange(false);
  };

  const cancel = () => {
    setDraft(committed);
    setConfirmReset(false);
    setError(null);
    onOpenChange(false);
  };

  const reset = () => {
    setDraft({ ...DEFAULT_DESKTOP_SETTINGS });
    setConfirmReset(false);
    setError(null);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : cancel())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("设置", "Settings")}</DialogTitle>
          <DialogDescription>
            {t("修改先保留为草稿，点击应用后才会提交。", "Changes stay as a draft until you apply them.")}
          </DialogDescription>
        </DialogHeader>
        {draft ? (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto py-2 pr-1">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("主题", "Theme")}</Label>
                <p className="text-xs text-muted-foreground">{t("界面配色模式", "Interface color mode")}</p>
              </div>
              <Select value={draft.theme} onValueChange={(value) => update({ theme: value as DesktopSettings["theme"] })}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="system">{t("跟随系统", "System")}</SelectItem>
                  <SelectItem value="light">{t("浅色", "Light")}</SelectItem>
                  <SelectItem value="dark">{t("深色", "Dark")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("默认折行", "Default word wrap")}</Label>
                <p className="text-xs text-muted-foreground">{t("新打开文档的默认折行设置", "Word wrap default for newly opened documents")}</p>
              </div>
              <Switch checked={draft.defaultWordWrap} onCheckedChange={(checked) => update({ defaultWordWrap: checked })} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("格式化缩进", "Indent size")}</Label>
                <p className="text-xs text-muted-foreground">{t("格式化命令使用的空格数", "Spaces used by the format command")}</p>
              </div>
              <Select value={String(draft.formatTabWidth)} onValueChange={(value) => update({ formatTabWidth: Number(value) as 2 | 4 })}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="4">4</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("默认视图", "Default view")}</Label>
                <p className="text-xs text-muted-foreground">{t("新打开文档的右侧视图", "Right panel view for new documents")}</p>
              </div>
              <Select value={draft.commonView} onValueChange={(value) => update({ commonView: value as DesktopSettings["commonView"] })}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="graph">{t("关系图", "Graph")}</SelectItem>
                  <SelectItem value="table">{t("表格", "Table")}</SelectItem>
                  <SelectItem value="text">{t("源码", "Text")}</SelectItem>
                  <SelectItem value="columns">{t("列导航", "Columns")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="settings-sidebar-width">{t("左侧操作栏宽度", "Actions sidebar width")}</Label>
                <p className="text-xs text-muted-foreground">
                  {t(`像素，${MIN_SIDEBAR_WIDTH}–${MAX_SIDEBAR_WIDTH}`, `Pixels, ${MIN_SIDEBAR_WIDTH}–${MAX_SIDEBAR_WIDTH}`)}
                </p>
              </div>
              <Input
                id="settings-sidebar-width"
                type="number"
                min={MIN_SIDEBAR_WIDTH}
                max={MAX_SIDEBAR_WIDTH}
                step={1}
                className="w-28"
                value={draft.sidebarWidth === undefined ? "" : Number.isFinite(draft.sidebarWidth) ? draft.sidebarWidth : ""}
                placeholder="196"
                onChange={(event) => update({ sidebarWidth: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="settings-assistant-width">{t("AI 助手宽度", "AI assistant width")}</Label>
                <p className="text-xs text-muted-foreground">
                  {t(`像素，${MIN_ASSISTANT_WIDTH}–${MAX_ASSISTANT_WIDTH}`, `Pixels, ${MIN_ASSISTANT_WIDTH}–${MAX_ASSISTANT_WIDTH}`)}
                </p>
              </div>
              <Input
                id="settings-assistant-width"
                type="number"
                min={MIN_ASSISTANT_WIDTH}
                max={MAX_ASSISTANT_WIDTH}
                step={1}
                className="w-28"
                value={draft.assistantWidth === undefined ? "" : Number.isFinite(draft.assistantWidth) ? draft.assistantWidth : ""}
                placeholder="420"
                onChange={(event) => update({ assistantWidth: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("自动保存草稿", "Auto-save drafts")}</Label>
                <p className="text-xs text-muted-foreground">{t("编辑未保存内容时保留可恢复草稿", "Keep recoverable drafts while edits are unsaved")}</p>
              </div>
              <Switch checked={draft.autoDraft} onCheckedChange={(checked) => update({ autoDraft: checked })} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("保存最近文件", "Save recent files")}</Label>
                <p className="text-xs text-muted-foreground">{t("在本地保留最近打开记录", "Keep a local list of recently opened files")}</p>
              </div>
              <Switch checked={draft.recentFiles} onCheckedChange={(checked) => update({ recentFiles: checked })} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label>{t("结构视图联动", "Structure sync")}</Label>
                <p className="text-xs text-muted-foreground">{t("源码与结构视图双向定位", "Bidirectional reveal between source and structure views")}</p>
              </div>
              <Switch checked={draft.enableStructureSync} onCheckedChange={(checked) => update({ enableStructureSync: checked })} />
            </div>
            <div className="space-y-1">
              <Label>{t("草稿目录", "Draft folder")}</Label>
              <code className="block truncate rounded border bg-muted px-2 py-1 text-xs">{directory ?? "—"}</code>
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {confirmReset ? (
              <div className="flex items-center justify-between gap-2 rounded border border-destructive/40 bg-destructive/5 p-2 text-sm">
                <span>{t("确认恢复默认设置？", "Restore default settings?")}</span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setConfirmReset(false)}>{t("取消", "Cancel")}</Button>
                  <Button size="sm" variant="destructive" onClick={reset}>{t("确认恢复", "Restore")}</Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="py-6 text-sm text-muted-foreground">{t("正在加载…", "Loading…")}</p>
        )}
        <DialogFooter className="justify-between gap-2 sm:justify-between">
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={() => setConfirmReset(true)} disabled={!draft}>
              {t("恢复默认", "Restore defaults")}
            </Button>
            {version ? (
              <span className="font-mono text-xs text-muted-foreground" data-testid="settings-version">
                v{version}
              </span>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={cancel}>{t("取消", "Cancel")}</Button>
            <Button onClick={apply} disabled={!draft}>{t("应用", "Apply")}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
