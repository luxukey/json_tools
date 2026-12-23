import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const MiB = 1024 * 1024;
export const maxDocumentText = 32 * MiB;

export interface WorkspaceResources {
  pressure: "normal" | "warning" | "critical";
  textLimit: number;
}

const normalResources: WorkspaceResources = { pressure: "normal", textLimit: 48 * MiB };

export function useWorkspaceResources() {
  const current = useRef(normalResources);
  const [resources, setResources] = useState(current.current);

  useEffect(() => {
    let stopped = false;
    let pending = false;
    let lowerPressureSamples = 0;

    async function sample() {
      if (pending) return;
      pending = true;
      try {
        const next = await invoke<WorkspaceResources>("workspace_resources");
        if (stopped) return;
        const previous = current.current;
        if (next.pressure === previous.pressure && next.textLimit === previous.textLimit) {
          lowerPressureSamples = 0;
          return;
        }
        // Degrade immediately, but wait for pressure to stabilize before restarting analysis.
        if (next.textLimit > previous.textLimit && ++lowerPressureSamples < 3) return;
        lowerPressureSamples = 0;
        current.current = next;
        setResources(next);
      } catch {
        // A failed reading leaves the last known budget in force.
      } finally {
        pending = false;
      }
    }

    void sample();
    const interval = window.setInterval(sample, 2000);
    return () => {
      stopped = true;
      window.clearInterval(interval);
    };
  }, []);

  return { resources, current };
}

export function shouldPauseAnalysis(pressure: WorkspaceResources["pressure"], length: number) {
  // Keep normal structured editing for documents up to 10 MiB under warning pressure.
  return length > 10 * MiB || pressure === "critical";
}

export function permitsPaste(
  workspaceSize: number,
  workspaceLimit: number,
  documentSize: number,
  inserted: number,
  replaced: number,
) {
  const growth = inserted - replaced;
  return growth <= 0 || (workspaceSize + growth <= workspaceLimit && documentSize + growth <= maxDocumentText);
}
