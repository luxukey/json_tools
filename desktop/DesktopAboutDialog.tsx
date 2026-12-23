import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadAppVersion } from "./lib/appVersion";

export interface DesktopAboutDialogProps {
  open: boolean;
  isChinese: boolean;
  onClose: () => void;
}

export default function DesktopAboutDialog({ open, isChinese, onClose }: DesktopAboutDialogProps) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [version, setVersion] = useState("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    setVersion("");
    void loadAppVersion().then((value) => {
      if (active) setVersion(value);
    });
    return () => {
      active = false;
    };
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-sm" data-testid="desktop-about-dialog">
        <DialogHeader>
          <DialogTitle>{t("关于 JSON4U", "About JSON4U")}</DialogTitle>
          <DialogDescription>
            {t("本地优先的多格式 JSON 工作台", "Local-first multi-format JSON workspace")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2 text-sm">
          <div className="flex items-center justify-between gap-4 rounded border bg-muted/30 px-3 py-2">
            <span className="text-muted-foreground">{t("版本", "Version")}</span>
            <span className="font-mono font-medium" data-testid="about-version">
              {version || t("读取中…", "Loading…")}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              "支持 JSON、YAML、TOML、CSV、JSONL、日志等格式的查看、编辑、转换与比较。",
              "View, edit, convert and compare JSON, YAML, TOML, CSV, JSONL, logs and more.",
            )}
          </p>
        </div>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={onClose} aria-label={t("关闭关于窗口", "Close about dialog")}>
            {t("关闭", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
