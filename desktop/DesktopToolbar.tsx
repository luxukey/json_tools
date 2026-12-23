import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import CommandSearchInput from "@/components/ui/search/CommandSearchInput";
import { Bot, LoaderCircle, PanelLeftOpen, Search, X } from "lucide-react";

export interface ToolbarTab {
  id: number;
  name: string;
  path?: string;
  selected: boolean;
  dirty?: boolean;
  select: () => void;
  close?: () => void;
  closeLabel?: string;
}

export default function DesktopToolbar({
  tabs,
  isChinese,
  commandSearch,
  sidebar,
  status,
  assistant,
}: {
  tabs: ToolbarTab[];
  isChinese: boolean;
  commandSearch: boolean;
  sidebar: { open: boolean; show: () => void; working: boolean; hasNotes: boolean };
  status?: ReactNode;
  assistant: { open: boolean; disabled: boolean; toggle: () => void };
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const selectedTab = useRef<HTMLDivElement>(null);
  const selectedId = tabs.find((tab) => tab.selected)?.id;
  const sidebarLabel = isChinese ? "展开操作侧栏" : "Expand actions sidebar";
  const searchLabel = isChinese ? "搜索命令" : "Search commands";
  const assistantLabel = isChinese ? "AI 助手" : "AI assistant";

  useEffect(() => {
    selectedTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);

  useEffect(() => {
    if (!commandSearch) return;
    const showSearch = () => setSearchOpen(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "k") {
        const target = event.target;
        if (target instanceof Element && target.closest('[role="dialog"]')) return;
        event.preventDefault();
        showSearch();
      }
    };
    window.addEventListener("json4u-command-search", showSearch);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("json4u-command-search", showSearch);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [commandSearch]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1" data-testid="desktop-toolbar">
      {!sidebar.open && (
        <Button
          id="desktop-actions-toggle"
          type="button"
          size="xs"
          variant="ghost"
          className="relative h-7 w-7 shrink-0 p-0"
          title={sidebarLabel}
          aria-label={sidebarLabel}
          aria-expanded={false}
          onClick={sidebar.show}
        >
          {sidebar.working ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <PanelLeftOpen className="h-4 w-4" />}
          {!sidebar.working && sidebar.hasNotes && (
            <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" />
          )}
        </Button>
      )}
      {commandSearch && (
        <Popover open={searchOpen} onOpenChange={setSearchOpen}>
          <PopoverTrigger asChild>
            <Button
              size="xs"
              variant="ghost"
              className="h-7 w-7 shrink-0 p-0"
              title={`${searchLabel} (⌘K)`}
              aria-label={searchLabel}
            >
              <Search className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverContent align="start" className="w-60 p-1">
              <CommandSearchInput onRun={() => setSearchOpen(false)} />
            </PopoverContent>
          </PopoverPortal>
        </Popover>
      )}
      <div
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto hide-scrollbar"
        aria-label={isChinese ? "文件标签" : "File tabs"}
      >
        {tabs.map((tab) => (
          <div className="flex shrink-0 items-center" key={tab.id} ref={tab.selected ? selectedTab : undefined}>
            <Button
              size="xs"
              variant={tab.selected ? "secondary" : "ghost"}
              aria-pressed={tab.selected}
              title={tab.path}
              onClick={tab.select}
            >
              <span className="max-w-32 truncate">{tab.name}</span>
              {tab.dirty && <span aria-label={isChinese ? "有未保存更改" : "Unsaved changes"}> ●</span>}
            </Button>
            {tab.close && (
              <Button
                size="xs"
                variant="ghost"
                className="h-6 w-5 p-0"
                aria-label={tab.closeLabel ?? `${isChinese ? "关闭标签" : "Close tab"} ${tab.name}`}
                onClick={tab.close}
              >
                <X className="h-3 w-3" />
              </Button>
            )}
          </div>
        ))}
      </div>
      {status}
      <Button
        type="button"
        size="xs"
        variant={assistant.open ? "secondary" : "ghost"}
        className="h-7 w-7 shrink-0 p-0"
        aria-label={assistantLabel}
        aria-expanded={assistant.open}
        aria-controls={assistant.open ? "desktop-ai-workspace" : undefined}
        title={assistantLabel}
        disabled={assistant.disabled}
        data-testid="desktop-ai-toggle"
        onClick={assistant.toggle}
      >
        <Bot className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
