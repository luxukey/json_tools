import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseDeepLink, resolveDeepLinkSession, type ResolvedDeepLinkSession } from "./lib/deepLink";

interface FetchedDocument {
  text: string;
  finalUrl: string;
  bytes: number;
  contentType?: string | null;
}

export interface UrlLoadRequest {
  rawUrl: string;
  resolved?: ResolvedDeepLinkSession;
  directText?: string;
  contentType?: string | null;
}

export interface DesktopUrlDialogProps {
  open: boolean;
  isChinese: boolean;
  initialInput?: string;
  onLoad: (request: UrlLoadRequest) => void | Promise<void>;
  onClose: () => void;
}

const MAX_REMOTE_BYTES = 4 * 1024 * 1024;

export default function DesktopUrlDialog({ open, isChinese, initialInput, onLoad, onClose }: DesktopUrlDialogProps) {
  const t = (zh: string, en: string) => (isChinese ? zh : en);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setInput(initialInput ?? "");
    setError(null);
    setLoading(false);
  }, [open, initialInput]);

  const fetchText = async (url: string): Promise<string> => {
    const fetched = await invoke<FetchedDocument>("fetch_remote_document", {
      url,
      maxBytes: MAX_REMOTE_BYTES,
    });
    return fetched.text;
  };

  async function submit() {
    const raw = input.trim();
    if (!raw) {
      setError(t("请输入远程文档或分享链接。", "Enter a remote document or share URL."));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const parsed = parseDeepLink(raw);
      const hasConfig = Object.keys(parsed.config).length > 0;
      if (!hasConfig) {
        if (parsed.errors.length > 0) {
          setError(parsed.errors.join("; "));
          return;
        }
        const fetched = await invoke<FetchedDocument>("fetch_remote_document", {
          url: raw,
          maxBytes: MAX_REMOTE_BYTES,
        });
        await onLoad({ rawUrl: raw, directText: fetched.text, contentType: fetched.contentType });
        return;
      }
      const resolved = await resolveDeepLinkSession(parsed, fetchText, { maxTextChars: 200_000 });
      if (resolved.errors.length > 0 && !resolved.leftText && !resolved.rightText) {
        setError(resolved.errors.join("; "));
        return;
      }
      if (!resolved.leftText && !resolved.rightText) {
        setError(t("链接中没有可加载的文档内容。", "This link does not contain a document to load."));
        return;
      }
      await onLoad({ rawUrl: raw, resolved });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !loading) onClose();
      }}
    >
      <DialogContent className="max-w-xl" data-testid="desktop-url-dialog">
        <DialogHeader>
          <DialogTitle>{t("从 URL 打开", "Open from URL")}</DialogTitle>
          <DialogDescription>
            {t(
              "打开远程 JSON/YAML 等文本，或粘贴 JSON4U 分享链接（支持 text、textUrl、lang、ui=viewer、command 等参数）。",
              "Open a remote JSON/YAML document, or paste a JSON4U share link with params such as text, textUrl, lang, ui=viewer or command.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="text-xs font-medium text-muted-foreground" htmlFor="desktop-url-input">
            {t("文档或分享 URL", "Document or share URL")}
          </label>
          <input
            id="desktop-url-input"
            data-testid="desktop-url-input"
            autoFocus
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="https://example.com/data.json"
            className="h-9 w-full rounded-md border bg-background px-3 font-mono text-xs outline-none focus:ring-2 focus:ring-ring"
            spellCheck={false}
            autoComplete="off"
          />
          {error && (
            <p className="text-xs text-destructive" role="alert" data-testid="desktop-url-error">
              {error}
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">
            {t(
              "仅支持 http/https，最多 4 MiB；文件会打开为新标签，不会修改本地文件。",
              "http/https only, up to 4 MiB. Files open in a new tab without touching local files.",
            )}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={loading} onClick={onClose}>
              {t("取消", "Cancel")}
            </Button>
            <Button type="submit" disabled={loading} data-testid="desktop-url-submit">
              {loading ? t("加载中…", "Loading…") : t("打开", "Open")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
