"use client";

import { useEffect, useRef } from "react";
import { Crosshair, ExternalLink } from "lucide-react";
import { useGraphWorkspace } from "./GraphWorkspace";
import { GRAPH_LABELS } from "./labels";

const MENU_WIDTH = 260;
const MENU_HEIGHT = 92;

/** Right-click context menu for graph nodes. Must be rendered inside GraphWorkspaceProvider. */
export default function NodeContextMenu() {
  const { contextMenu, closeContextMenu, focusNodeId, focusSubgraph, openSubgraph } = useGraphWorkspace();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      closeContextMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeContextMenu();
      }
    };
    const onBlur = () => closeContextMenu();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [contextMenu, closeContextMenu]);

  if (!contextMenu) return null;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1024;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 768;
  const left = Math.max(4, Math.min(contextMenu.x, viewportWidth - MENU_WIDTH - 8));
  const top = Math.max(4, Math.min(contextMenu.y, viewportHeight - MENU_HEIGHT - 8));
  const focusLabel = `${GRAPH_LABELS.focusSubgraph.title}`;
  const openLabel = `${GRAPH_LABELS.openSubgraph.title}`;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={contextMenu.label}
      data-testid="graph-node-context-menu"
      className="fixed z-[9999] min-w-[240px] rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-md"
      style={{ left, top, width: MENU_WIDTH }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="truncate px-2 pb-1 pt-1 text-[11px] text-muted-foreground" title={contextMenu.label}>
        {contextMenu.label === "$" ? "$ (root)" : contextMenu.label}
      </div>
      <button
        type="button"
        role="menuitem"
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        title={focusLabel}
        aria-label={focusLabel}
        data-active={focusNodeId === contextMenu.nodeId ? "true" : undefined}
        onClick={() => focusSubgraph(contextMenu.nodeId)}
      >
        <Crosshair className="h-3.5 w-3.5 shrink-0" />
        <span>{focusLabel}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent focus:bg-accent focus:outline-none"
        title={openLabel}
        aria-label={openLabel}
        onClick={() => openSubgraph(contextMenu.nodeId)}
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
        <span>{openLabel}</span>
      </button>
    </div>
  );
}
