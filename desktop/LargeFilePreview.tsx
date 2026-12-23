import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, ListTree, Network, ScanLine } from "lucide-react";
import { buildPageOutline } from "./lib/largeFileOutline";
import StreamingStructureView from "./StreamingStructureView";

export interface PreviewInfo {
  id: number;
  name: string;
  path: string;
  bytes: number;
}

export interface PreviewPage {
  start: number;
  end: number;
  text: string;
}

export interface PreviewDocument {
  preview: PreviewInfo;
  page: PreviewPage;
}

export default function LargeFilePreview({
  document,
  isChinese,
  toolbar,
}: {
  document: PreviewDocument;
  isChinese: boolean;
  toolbar?: ReactNode;
}) {
  const { preview } = document;
  const [page, setPage] = useState(document.page);
  const [offset, setOffset] = useState(String(document.page.start));
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const [showOutline, setShowOutline] = useState(false);
  const [viewMode, setViewMode] = useState<"page" | "structure">("page");
  const outline = useMemo(() => buildPageOutline(page.text), [page.text]);
  const scrollArea = useRef<HTMLPreElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
  }, [page.start]);

  useEffect(() => {
    setViewMode("page");
  }, [preview.id]);

  async function read(position: number, before = false) {
    if (pending.current) return;
    pending.current = true;
    setReading(true);
    setError(undefined);
    try {
      const result = await invoke<PreviewPage>("read_preview", { id: preview.id, offset: position, before });
      setPage(result);
      setOffset(String(result.start));
    } catch (err) {
      setError(String(err));
    } finally {
      pending.current = false;
      setReading(false);
    }
  }

  function jump(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = Number(offset);
    if (/^\d+$/.test(offset) && Number.isSafeInteger(target) && target < preview.bytes) {
      void read(target);
    } else {
      setError(isChinese ? "请输入文件范围内的字节位置。" : "Enter a byte offset within the file.");
    }
  }

  const number = (value: number) => value.toLocaleString(isChinese ? "zh-CN" : "en-US");

  return (
    <section
      className="relative flex h-full min-h-0 flex-col bg-background"
      aria-label={isChinese ? "大文件只读预览" : "Large file preview"}
    >
      <header className="flex h-9 min-w-0 shrink-0 items-center gap-1 border-b px-2">
        {toolbar}
        <div
          role="group"
          aria-label={isChinese ? "预览模式" : "Preview mode"}
          className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted/50 p-0.5"
        >
          <Button
            size="xs"
            variant={viewMode === "page" ? "secondary" : "ghost"}
            className="h-7 shrink-0 gap-1 px-1.5 text-xs"
            aria-pressed={viewMode === "page"}
            data-testid="large-file-mode-page"
            onClick={() => setViewMode("page")}
          >
            <ScanLine className="h-3.5 w-3.5" />
            {isChinese ? "分页预览" : "Page preview"}
          </Button>
          <Button
            size="xs"
            variant={viewMode === "structure" ? "secondary" : "ghost"}
            className="h-7 shrink-0 gap-1 px-1.5 text-xs"
            aria-pressed={viewMode === "structure"}
            data-testid="large-file-mode-structure"
            onClick={() => setViewMode("structure")}
          >
            <Network className="h-3.5 w-3.5" />
            {isChinese ? "结构流图" : "Streaming graph"}
          </Button>
        </div>
        {viewMode === "page" && (
          <>
            <span
              role="status"
              className="hidden max-w-60 truncate px-1 text-xs text-muted-foreground md:inline"
              title={isChinese ? "只读 · 仅显示当前片段" : "Read-only · current range only"}
            >
              {reading
                ? isChinese
                  ? "正在读取…"
                  : "Reading…"
                : `${isChinese ? "只读" : "Read-only"} · ${number(page.start)}–${number(page.end)} / ${number(preview.bytes)} B`}
            </span>
            <Button
              size="xs"
              variant="ghost"
              className="h-7 w-7 shrink-0 p-0"
              aria-label={isChinese ? "上一段" : "Previous"}
              title={isChinese ? "上一段" : "Previous"}
              disabled={reading || page.start === 0}
              onClick={() => void read(page.start, true)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              size="xs"
              variant="ghost"
              className="h-7 w-7 shrink-0 p-0"
              aria-label={isChinese ? "下一段" : "Next"}
              title={isChinese ? "下一段" : "Next"}
              disabled={reading || page.end >= preview.bytes}
              onClick={() => void read(page.end)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button
              size="xs"
              variant={showOutline ? "secondary" : "ghost"}
              className="h-7 shrink-0 gap-1 px-1.5 text-xs"
              aria-pressed={showOutline}
              title={isChinese ? "显示当前页的字段索引" : "Show a field index for this page"}
              onClick={() => setShowOutline((value) => !value)}
            >
              <ListTree className="h-3.5 w-3.5" />
              {isChinese ? "结构索引" : "Index"}
            </Button>
            <form className="flex shrink-0 items-center gap-1" onSubmit={jump}>
              <Input
                aria-label={isChinese ? "字节位置（从 0 开始）" : "Byte offset (zero-based)"}
                className="h-7 w-24"
                inputMode="numeric"
                value={offset}
                onChange={(event) => setOffset(event.target.value)}
              />
              <Button size="xs" type="submit" variant="outline" disabled={reading}>
                {isChinese ? "跳转" : "Go to byte"}
              </Button>
            </form>
          </>
        )}
      </header>
      {error && viewMode === "page" && (
        <p
          role="alert"
          className="absolute right-2 top-11 z-10 rounded border bg-background px-2 py-1 text-sm text-red-700 shadow"
        >
          {error}
        </p>
      )}
      {viewMode === "structure" ? (
        <StreamingStructureView
          document={document}
          isChinese={isChinese}
          onJumpToOffset={(target) => {
            setViewMode("page");
            void read(target);
          }}
        />
      ) : (
      <div className="flex min-h-0 flex-1">
        {showOutline && (
          <aside
            data-testid="large-file-outline"
            className="flex w-72 shrink-0 flex-col border-r bg-background"
            aria-label={isChinese ? "当前页字段索引" : "Field index for current page"}
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-b px-2 text-xs text-muted-foreground">
              <span>{isChinese ? "当前页字段索引" : "Field index (current page)"}</span>
              <span>{outline.length}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto py-1">
              {outline.length === 0 && (
                <p className="px-3 py-2 text-xs text-muted-foreground">
                  {isChinese ? "当前页没有可索引的字段。" : "No indexable fields on this page."}
                </p>
              )}
              {outline.map((entry, index) => (
                <div
                  key={`${entry.line}-${index}`}
                  className="flex items-start gap-2 px-2 py-1 text-xs hover:bg-muted/50"
                  title={`L${entry.line} · ${entry.key}: ${entry.preview}`}
                >
                  <span className="w-6 shrink-0 text-right font-mono text-muted-foreground">{entry.line}</span>
                  <span className="w-24 shrink-0 truncate font-mono text-hl-key">{entry.key}</span>
                  <span className="w-12 shrink-0 text-muted-foreground">{entry.kind}</span>
                  <span className="min-w-0 flex-1 truncate font-mono">{entry.preview}</span>
                </div>
              ))}
            </div>
          </aside>
        )}
        <pre
          ref={scrollArea}
          data-testid="large-file-content"
          tabIndex={0}
          aria-busy={reading}
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-slate-50 px-4 py-3 font-mono text-sm"
        >
          {page.text}
        </pre>
      </div>
      )}
    </section>
  );
}
