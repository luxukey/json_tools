import { invoke } from "@tauri-apps/api/core";

export function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface ExportOutcome {
  saved: boolean;
  path?: string;
}

function browserDownload(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Writes an exported preview through the native save dialog or a browser download. */
export async function saveExportText(
  suggestedName: string,
  text: string,
  format: string,
): Promise<ExportOutcome> {
  if (isTauriRuntime()) {
    const path = await invoke<string | null>("save_export_file", { suggestedName, text, format });
    return { saved: path !== null, path: path ?? undefined };
  }
  browserDownload(suggestedName, new Blob([text], { type: "text/plain;charset=utf-8" }));
  return { saved: true };
}

/** Writes a PNG data URL through the native save dialog or a browser download. */
export async function saveExportImage(
  suggestedName: string,
  dataUrl: string,
  format = "png",
): Promise<ExportOutcome> {
  if (isTauriRuntime()) {
    const path = await invoke<string | null>("save_export_data_url", { suggestedName, dataUrl, format });
    return { saved: path !== null, path: path ?? undefined };
  }
  const anchor = document.createElement("a");
  anchor.href = dataUrl;
  anchor.download = suggestedName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return { saved: true };
}

export async function draftDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const directory = await invoke<{ path: string }>("draft_directory");
    return directory.path;
  } catch {
    return null;
  }
}

export async function persistDraftToDisk(id: string, payload: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    await invoke("write_draft", { id, text: payload });
    return true;
  } catch {
    return false;
  }
}

export async function loadDraftFromDisk(id: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("read_draft", { id });
  } catch {
    return null;
  }
}

export async function listDraftsOnDisk(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<string[]>("list_drafts");
  } catch {
    return [];
  }
}

export async function deleteDraftOnDisk(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("delete_draft", { id });
  } catch {
    // Local draft cleanup is best-effort.
  }
}


/** Returns a bounded local text snapshot for draft conflict detection. */
export async function readDocumentBase(path: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("probe_document_base", { path });
  } catch {
    return null;
  }
}
