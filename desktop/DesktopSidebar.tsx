import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Check, PanelLeftClose, type LucideIcon } from "lucide-react";

export interface SidebarAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  pressed?: boolean;
  shortcut?: string;
}

export default function DesktopSidebar({
  groups,
  notes,
  isChinese,
  onClose,
}: {
  groups: { label: string; actions: SidebarAction[] }[];
  notes: string[];
  isChinese: boolean;
  onClose: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const closeLabel = isChinese ? "收起操作侧栏" : "Collapse actions sidebar";

  useEffect(() => {
    closeButton.current?.focus();
  }, []);

  return (
    <aside
      id="desktop-actions-sidebar"
      aria-labelledby="desktop-actions-title"
      className="flex h-full min-h-0 w-full shrink-0 flex-col border-r bg-slate-50"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-1 border-b bg-background px-2.5">
        <h2 id="desktop-actions-title" className="truncate text-sm font-semibold">
          {isChinese ? "文件与编辑" : "Files and editing"}
        </h2>
        <Button
          ref={closeButton}
          type="button"
          size="xs"
          className="h-7 w-7 shrink-0 p-0"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1">
        {groups.map(({ label, actions }) => (
          <section key={label} aria-label={label} className="first:pt-0 [&+section]:mt-1 [&+section]:border-t">
            <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{label}</h3>
            {actions.map(({ label, icon: Icon, run, disabled, pressed, shortcut }) => (
              <Button
                key={label}
                type="button"
                variant="ghost"
                size="xs"
                className={cn(
                  "h-auto min-h-7 w-full min-w-0 justify-start gap-2 whitespace-normal px-2 py-1 text-left text-xs",
                  pressed && "bg-blue-50 text-blue-800 hover:bg-blue-100 hover:text-blue-900",
                )}
                disabled={disabled}
                aria-label={label}
                aria-pressed={pressed}
                onClick={run}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{label}</span>
                {shortcut && (
                  <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                    {shortcut}
                  </span>
                )}
                {pressed && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </Button>
            ))}
          </section>
        ))}
        {notes.length > 0 && (
          <div className="mx-1 mt-2 grid gap-1 rounded-md border bg-background px-2 py-1.5 text-xs text-muted-foreground">
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
