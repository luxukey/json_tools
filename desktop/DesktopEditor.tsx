import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import MainPanel from "@/containers/editor/panels/MainPanel";
import { ViewMode } from "@/lib/db/config";
import type { editorApi } from "@/lib/editor/types";
import { OPEN_SUBGRAPH_EVENT, type OpenSubgraphEventDetail } from "@/lib/graph/subgraph";
import type { RevealPosition } from "@/lib/graph/types";
import { newRevealPosition } from "@/lib/graph/utils";
import { getEditorState, useEditor } from "@/stores/editorStore";
import { getStatusState, useStatusStore } from "@/stores/statusStore";
import { DiffEditor } from "@monaco-editor/react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowDownUp,
  BadgeInfo,
  Braces,
  CirclePlay,
  Copy,
  FilePlus2,
  FolderOpen,
  GitCompareArrows,
  Globe,
  History,
  Info,
  BookOpen,
  Link2,
  Minimize2,
  RotateCcw,
  Save,
  SaveAll,
  Settings,
  Square,
  Trash2,
  WrapText,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import AiAssistant, { maxAiContextBytes } from "./AiAssistant";
import DesktopSidebar, { type SidebarAction } from "./DesktopSidebar";
import DesktopToolbar, { type ToolbarTab } from "./DesktopToolbar";
import DesktopAboutDialog from "./DesktopAboutDialog";
import DesktopCompactDialog from "./DesktopCompactDialog";
import DesktopDocumentInfo from "./DesktopDocumentInfo";
import DesktopExamplesDialog from "./DesktopExamplesDialog";
import DocumentComparison, { type ComparisonSession } from "./DocumentComparison";
import DocumentDiagnostics from "./DocumentDiagnostics";
import LargeFilePreview, { type PreviewDocument } from "./LargeFilePreview";
import SidebarResizeHandle from "./SidebarResizeHandle";
import { DesktopSettingsDialog } from "./DesktopSettingsDialog";
import DesktopToolsDialog from "./DesktopToolsDialog";
import DesktopUrlDialog, { type UrlLoadRequest } from "./DesktopUrlDialog";
import { emptyColumnView, type ColumnViewSnapshot } from "./lib/columns";
import { computeDocumentInfo } from "./lib/docInfo";
import { compactStructuredText } from "./lib/recursiveCompact";
import { extractStructuredAtCursor, formatOriginNote } from "./lib/cursorExtraction";
import { previewYqExpression } from "./lib/aiYq";
import { parseStructuredDocument } from "./lib/multiFormat";
import { JSONPath } from "jsonpath-plus";
import type { ExampleDocument } from "./lib/examples";
import {
  desktopFormatAdapter,
  desktopFormatLabel,
  desktopFormatLanguageId,
  detectDesktopDocumentFormat,
  isNativeStructuredFormat,
  type DesktopFormat,
} from "./lib/formatBridge";
import {
  MAX_DRAFT_TEXT_SIZE,
  draftConflictNotice,
  shouldOfferRecovery,
  type DesktopSettings,
  type DraftStore,
  type FileDraft,
  type RecentFile,
} from "./lib/drafts";
import {
  deleteDraftOnDisk,
  listDraftsOnDisk,
  loadDraftFromDisk,
  persistDraftToDisk,
  readDocumentBase,
  saveExportText,
} from "./lib/nativeWorkspace";
import { createDesktopDraftStore, loadDesktopSettings, saveDesktopSettings, watchDesktopTheme } from "./lib/settings";
import { permitsPaste, shouldPauseAnalysis, useWorkspaceResources } from "./workspaceResources";

interface FileInfo {
  name: string;
  path: string;
  crlf: boolean;
  mixedNewlines: boolean;
  bom?: boolean;
}

type FileAction =
  | "new"
  | "open"
  | "drop"
  | "close"
  | "close-tab"
  | "save"
  | "save-as"
  | "reload"
  | "repair"
  | "format"
  | "minify"
  | "compare"
  | "open-url"
  | "ai"
  | "about";
type OpenedText = { kind: "editable"; info: FileInfo; text: string; textOnly: boolean };
type OpenCandidate = OpenedText | ({ kind: "preview" } & PreviewDocument) | { kind: "existing"; id: number };
interface DocumentTab {
  id: number;
  model: editorApi.ITextModel;
  file: FileInfo | null;
  format: DesktopFormat;
  textOnly: boolean;
  analysisPaused?: boolean;
  viewer?: boolean;
  originNote?: string;
  wordWrap: boolean;
  savedText: string;
  savedRevision: number;
  displayedDirty: boolean;
  viewState: editorApi.ICodeEditorViewState | null;
  comparison?: ComparisonSession;
  viewMode: ViewMode;
  revealPosition: RevealPosition;
  columnView: ColumnViewSnapshot;
  disposeListener: () => void;
}

type PendingClose = { tab: DocumentTab; discarded?: Set<number> };

function isDirty(tab: DocumentTab | null) {
  return !!tab && tab.model.getAlternativeVersionId() !== tab.savedRevision;
}

const FORMAT_EXTENSION: Record<DesktopFormat, string> = {
  json: "json",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  jsonl: "jsonl",
  python: "py",
  javascript: "js",
  "mixed-log": "log",
  text: "txt",
};

function tabDisplayName(tab: DocumentTab) {
  return tab.file?.name ?? `untitled-${tab.id}.${FORMAT_EXTENSION[tab.format]}`;
}

interface RepairPreview {
  tabId: number;
  before: string;
  after: string;
  revision: number | undefined;
}

const labels = {
  en: {
    new: "New",
    open: "Open…",
    drop: "Open dropped file",
    close: "Close",
    save: "Save",
    "save-as": "Save As…",
    repair: "Repair JSON…",
    untitled: "Untitled",
    saveError: "Fix the JSON syntax before saving.",
    saveEmpty: "Enter a JSON value before saving.",
    valid: "This document is already valid JSON.",
    repaired: "Repair applied. Save to write the changes.",
    repairFailed: "Automatic repair could not determine a valid result. Review the marked syntax errors.",
    stale: "The text changed. Preview the repair again.",
    mixed: "This file mixes newline styles. The edited file will use line feeds.",
    normalize: "Normalize and Save",
    cancel: "Cancel",
    discard: "Discard Changes",
    unsaved: "Save changes?",
    unsavedDescription: "Save the current file before continuing.",
    preview: "Preview JSON Repair",
    previewDescription: "Review the changes. Applying the repair updates the editor.",
    apply: "Apply Repair",
    saved: "Saved",
    opening: "Opening file…",
    cancelling: "Cancelling…",
    analyzing: "Analyzing document…",
    cancelAnalysis: "Cancel analysis",
    resumeAnalysis: "Resume analysis",
    analysisPaused: "Analysis paused. You can continue editing and saving.",
    editorTab: "Editor",
    closeTab: "Close tab",
    example: "Load example",
    empty: "Start typing, paste JSON or open a file",
    budget: "The workspace text budget is full. Close an unused tab and try again.",
    fileChanged: "The file changed on disk",
    conflictDetails: "Your edits are still in this tab. Save them to a new file, or reload the disk version.",
    reload: "Reload from Disk…",
    reloadConfirm: "Reload the disk version?",
    reloadDetails: "Reloading replaces this tab’s unsaved edits with the latest saved contents.",
    reloadDiscard: "Discard edits and reload",
    keepEditing: "Keep editing",
    reloaded: "Reloaded from disk",
    pressure:
      "System memory is under pressure. Larger new files may open as read-only previews; 1–10 MiB files remain editable.",
    pasteBudget: "The pasted text exceeds the current workspace or document budget.",
    textMode: "Lightweight text mode. Graph, live diagnostics and repair are paused. Save validates in the background.",
  },
  zh: {
    new: "新建",
    open: "打开…",
    drop: "打开拖入文件",
    close: "关闭",
    save: "保存",
    "save-as": "另存为…",
    repair: "修复 JSON…",
    untitled: "未命名",
    saveError: "请先修复 JSON 语法错误再保存。",
    saveEmpty: "请输入 JSON 后再保存。",
    valid: "当前文档已经是有效的 JSON。",
    repaired: "已应用修复。保存后会写入文件。",
    repairFailed: "无法自动生成有效的修复结果。请查看已标记的语法错误。",
    stale: "文本已变化，请重新预览修复结果。",
    mixed: "文件中混用了换行符。保存编辑后的内容将统一为 LF。",
    normalize: "统一换行并保存",
    cancel: "取消",
    discard: "放弃更改",
    unsaved: "保存更改？",
    unsavedDescription: "继续前可以先保存当前文件。",
    preview: "预览 JSON 修复",
    previewDescription: "检查修复内容。应用修复会更新编辑器。",
    apply: "应用修复",
    saved: "已保存",
    opening: "正在打开文件…",
    cancelling: "正在取消…",
    analyzing: "正在分析文档…",
    cancelAnalysis: "取消分析",
    resumeAnalysis: "恢复分析",
    analysisPaused: "分析已暂停，可以继续编辑和保存。",
    editorTab: "编辑器",
    closeTab: "关闭标签",
    example: "加载示例",
    empty: "输入或粘贴 JSON，也可以打开文件",
    budget: "工作区已达到文本容量上限。关闭不用的标签后重试。",
    fileChanged: "文件已在磁盘上更改",
    conflictDetails: "当前编辑内容已保留。你可以另存到其他文件，也可以重新加载磁盘版本。",
    reload: "从磁盘重新加载…",
    reloadConfirm: "重新加载磁盘版本？",
    reloadDetails: "重新加载会用磁盘内容替换此标签中未保存的修改。",
    reloadDiscard: "放弃修改并重新加载",
    keepEditing: "继续编辑",
    reloaded: "已重新加载磁盘版本",
    pressure: "系统内存紧张，较大的新文件可能以只读预览打开；1–10 MiB 文件仍可正常编辑。",
    pasteBudget: "粘贴内容超出当前工作区或文档的容量。",
    textMode: "轻量文本模式。已暂停图表、实时校验和自动修复，保存时在后台校验。",
  },
};

function deepLinkLanguageToFormat(language: string | undefined): DesktopFormat | undefined {
  switch (language) {
    case "json":
    case "yaml":
    case "toml":
    case "csv":
    case "jsonl":
    case "python":
    case "javascript":
      return language;
    case "plaintext":
      return "text";
    default:
      return undefined;
  }
}

function formatHintFromContentType(contentType: string | null | undefined): DesktopFormat | undefined {
  const value = (contentType ?? "").toLowerCase();
  if (value.includes("yaml") || value.includes("yml")) return "yaml";
  if (value.includes("toml")) return "toml";
  if (value.includes("csv")) return "csv";
  if (value.includes("jsonl") || value.includes("ndjson")) return "jsonl";
  if (value.includes("json")) return "json";
  return undefined;
}

export default function DesktopEditor({ isChinese }: { isChinese: boolean }) {
  const t = labels[isChinese ? "zh" : "en"];
  const main = useEditor("main");
  const secondary = useEditor("secondary");
  const { resources, current: currentResources } = useWorkspaceResources();
  const syncStructure = useStatusStore((state) => state.enableStructureSync);
  const syncScroll = useStatusStore((state) => state.enableSyncScroll);
  const analysisPending = useStatusStore((state) => state.desktopAnalysisPending);
  const [tabs, setTabs] = useState<DocumentTab[]>([]);
  const [activeTab, setActiveTab] = useState<DocumentTab | null>(null);
  const documents = useRef<DocumentTab[]>([]);
  const active = useRef<DocumentTab | null>(null);
  const [settings, setSettings] = useState<DesktopSettings>(() => loadDesktopSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const draftStore = useRef<DraftStore>();
  if (!draftStore.current) draftStore.current = createDesktopDraftStore();
  const draftTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlInitial, setUrlInitial] = useState<string | undefined>(undefined);
  const [docInfoOpen, setDocInfoOpen] = useState(false);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const [recovery, setRecovery] = useState<FileDraft[]>([]);
  const [draftConflicts, setDraftConflicts] = useState<Record<string, string>>({});
  const [pendingRecovery, setPendingRecovery] = useState<FileDraft | null>(null);
  const [viewingDraft, setViewingDraft] = useState<FileDraft | null>(null);
  const nextRequest = useRef(0);
  const initialized = useRef(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [opening, setOpening] = useState<"reading" | "cancelling" | "committing" | null>(null);
  const openRequest = useRef<{ id: number; cancelled: boolean; committing: boolean }>();
  const pickerFocus = useRef<{ tab: DocumentTab | null; element: Element | null }>();
  useEffect(() => {
    if (opening || !pickerFocus.current) return;
    const { tab, element } = pickerFocus.current;
    pickerFocus.current = undefined;
    if (active.current !== tab) return;
    if (element instanceof HTMLElement && element.isConnected && element !== document.body) {
      element.focus({ preventScroll: true });
    } else if (document.activeElement === document.body) {
      main?.editor.focus();
    }
  }, [opening, main]);

  const [previews, setPreviews] = useState<PreviewDocument[]>([]);
  const [previewId, setPreviewId] = useState<number>();
  const largeFile = previews.find(({ preview }) => preview.id === previewId);
  const showLargeFile = largeFile !== undefined;
  const [pending, setPending] = useState<PendingClose | null>(null);
  const [fileConflict, setFileConflict] = useState<DocumentTab | null>(null);
  const [reloadConfirm, setReloadConfirm] = useState<DocumentTab | null>(null);
  const reloading = useRef(false);
  const [normalize, setNormalize] = useState<{ kind: "save" | "save-as"; tab: DocumentTab } | null>(null);
  const [repair, setRepair] = useState<RepairPreview | null>(null);
  const [comparison, setComparison] = useState<DocumentTab | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [preferredLeft, setPreferredLeft] = useState<number>();
  const [preferredRight, setPreferredRight] = useState<number>();
  const layoutWidths = useRef<{ left?: number; right?: number }>({});
  useEffect(() => {
    const measure = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    const stopTheme = watchDesktopTheme(settings.theme);
    useStatusStore.setState({
      enableStructureSync: settings.enableStructureSync,
      enableSyncScroll: settings.enableSyncScroll,
      formatTabWidth: settings.formatTabWidth,
    });
    setRecentFiles(settings.recentFiles ? draftStore.current?.listRecent() ?? [] : []);
    return stopTheme;
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    async function loadRecovery() {
      const merged = new Map<string, FileDraft>();
      for (const draft of draftStore.current?.listDrafts() ?? []) {
        if (shouldOfferRecovery(draft)) merged.set(draft.id, draft);
      }
      for (const id of await listDraftsOnDisk()) {
        if (merged.has(id)) continue;
        const raw = await loadDraftFromDisk(id);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as FileDraft;
          if (
            parsed &&
            parsed.id === id &&
            typeof parsed.text === "string" &&
            typeof parsed.savedText === "string" &&
            typeof parsed.name === "string" &&
            shouldOfferRecovery(parsed)
          ) {
            merged.set(id, parsed);
          }
        } catch {
          // Ignore corrupt draft files.
        }
      }
      const conflicts: Record<string, string> = {};
      await Promise.all(
        [...merged.values()].map(async (draft) => {
          if (!draft.filePath) return;
          const diskText = await readDocumentBase(draft.filePath);
          if (diskText === null) return;
          const notice = draftConflictNotice(diskText, draft);
          if (notice.conflict) conflicts[draft.id] = notice.message;
        }),
      );
      if (!cancelled) {
        setDraftConflicts(conflicts);
        setRecovery([...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt));
      }
    }
    void loadRecovery();
    return () => {
      cancelled = true;
    };
  }, []);

  const leftMin = 144;
  const rightMin = 270;
  const sidebarBudget = windowWidth - 282;
  const defaultLeft = Math.min(196, Math.max(168, Math.round(windowWidth * 0.16)));
  const defaultRight = Math.min(460, Math.max(300, Math.round(windowWidth * 0.33)));
  const wantedRight = aiOpen ? (preferredRight ?? settings.assistantWidth ?? defaultRight) : 0;
  const leftWidth = sidebarOpen
    ? Math.min(preferredLeft ?? settings.sidebarWidth ?? defaultLeft, Math.max(leftMin, sidebarBudget - wantedRight))
    : 0;
  const rightWidth = aiOpen ? Math.min(wantedRight, sidebarBudget - leftWidth) : 0;

  const repairEditor = useRef<editorApi.IStandaloneDiffEditor>();
  const currentAction = useRef<(action: FileAction) => void>();

  const file = activeTab?.file;
  const textOnly = activeTab ? lightweight(activeTab) : false;
  const dirty = isDirty(activeTab);

  function refreshTabs() {
    setTabs([...documents.current]);
  }

  function draftId(tab: DocumentTab) {
    return `tab-${tab.id}`;
  }

  function forgetDraft(tab: DocumentTab) {
    const timer = draftTimers.current.get(tab.id);
    if (timer) clearTimeout(timer);
    draftTimers.current.delete(tab.id);
    const id = draftId(tab);
    draftStore.current?.removeDraft(id);
    void deleteDraftOnDisk(id);
  }

  function recordRecent(info: FileInfo) {
    if (!settingsRef.current.recentFiles) return;
    draftStore.current?.addRecent(info.path, info.name);
    setRecentFiles(draftStore.current?.listRecent() ?? []);
  }

  function writeTabDraft(tab: DocumentTab) {
    if (tab.viewer) {
      forgetDraft(tab);
      return;
    }
    if (!settingsRef.current.autoDraft || !documents.current.includes(tab)) return;
    const id = draftId(tab);
    const text = tab.model.getValue();
    if (!isDirty(tab) || text.length > MAX_DRAFT_TEXT_SIZE || tab.savedText.length > MAX_DRAFT_TEXT_SIZE) {
      forgetDraft(tab);
      return;
    }
    if (active.current === tab) tab.columnView = getStatusState().columnView;
    const columnView = tab.columnView;
    const columnPath = [...columnView.path];
    if (columnView.selectedId && !columnPath.includes(columnView.selectedId)) columnPath.push(columnView.selectedId);
    const position = active.current === tab ? main?.editor.getPosition() : null;
    const draft: FileDraft = {
      version: 1,
      id,
      name: tab.file?.name ?? t.untitled,
      filePath: tab.file?.path,
      text,
      savedText: tab.savedText,
      dirty: true,
      updatedAt: Date.now(),
      view: {
        viewMode: tab.viewMode,
        ...(position ? { cursorOffset: tab.model.getOffsetAt(position) } : {}),
        ...(active.current === tab && main ? { scrollTop: main.editor.getScrollTop() } : {}),
        ...(columnPath.length > 0 ? { columnsPath: columnPath } : {}),
        ...(columnView.offsets.length > 0 ? { columnOffsets: [...columnView.offsets] } : {}),
        ...(columnView.scroll.length > 0 ? { columnScroll: [...columnView.scroll] } : {}),
        ...(columnView.scrollLeft > 0 ? { columnScrollLeft: columnView.scrollLeft } : {}),
      },
    };
    draftStore.current?.putDraft(draft);
    void persistDraftToDisk(id, JSON.stringify(draft));
  }

  function scheduleDraft(tab: DocumentTab) {
    if (!settingsRef.current.autoDraft) return;
    const current = draftTimers.current.get(tab.id);
    if (current) clearTimeout(current);
    draftTimers.current.set(
      tab.id,
      setTimeout(() => {
        draftTimers.current.delete(tab.id);
        writeTabDraft(tab);
      }, 500),
    );
  }

  function usedText() {
    return documents.current.reduce((sum, tab) => {
      const input = tab.comparison?.input;
      const previous = tab.comparison?.result?.input;
      return (
        sum +
        tab.model.getValueLength() +
        (input?.text.length ?? 0) +
        (previous && previous !== input ? previous.text.length : 0)
      );
    }, secondary?.model()?.getValueLength() ?? 0);
  }

  function availableText() {
    return Math.max(0, currentResources.current.textLimit - usedText());
  }

  function lightweight(tab: DocumentTab) {
    return (
      tab.textOnly ||
      tab.format === "text" ||
      !!tab.analysisPaused ||
      shouldPauseAnalysis(currentResources.current.pressure, tab.model.getValueLength())
    );
  }

  function guardPaste(event: ClipboardEvent<HTMLElement>) {
    const target = event.target as Node;
    const editor = [main, secondary].find((item) => item?.editor.getDomNode()?.contains(target));
    const model = editor?.model();
    if (!model || !editor) return;
    if (active.current?.viewer) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const inserted = event.clipboardData.getData("text/plain").length;
    if (inserted === 0) return;
    const selections = editor.editor.getSelections() ?? [];
    const replaced = selections.reduce((count, range) => count + model.getValueLengthInRange(range), 0);
    if (
      !permitsPaste(
        usedText(),
        currentResources.current.textLimit,
        model.getValueLength(),
        inserted * Math.max(1, selections.length),
        replaced,
      )
    ) {
      event.preventDefault();
      event.stopPropagation();
      toast.error(t.pasteBudget);
    }
  }

  function updateEditingMode(tab: DocumentTab) {
    if (!main) return;
    const lightweightMode = lightweight(tab);
    const format = lightweightMode ? "text" : tab.format;
    const language = lightweightMode ? "plaintext" : desktopFormatLanguageId(format);
    if (tab.model.getLanguageId() !== language) {
      window.monacoApi.Raw.editor.setModelLanguage(tab.model, language);
    }
    const switching = main.switchDocument(tab.model, lightweightMode, lightweightMode ? null : desktopFormatAdapter(format));
    main.editor.updateOptions({ readOnly: !!tab.viewer });
    return switching;
  }

  useEffect(() => {
    if (resources.pressure === "critical") setAiOpen(false);
    if (resources.pressure !== "normal") {
      setComparison(null);
      if (repair) closeRepair();
      for (const tab of documents.current) {
        if (tab.comparison?.result) tab.comparison = { ...tab.comparison, result: undefined };
        if (tab !== active.current && tab.model.getLanguageId() !== "plaintext") {
          window.monacoApi.Raw.editor.setModelLanguage(tab.model, "plaintext");
        }
      }
    }
    const tab = active.current;
    if (!tab || !main) return;
    const light = lightweight(tab);
    if ((tab.model.getLanguageId() === "plaintext") !== light) {
      const state = getStatusState();
      state.setCommandMode(undefined);
      state.setViewMode(ViewMode.Text);
      const view = main.editor.saveViewState();
      void updateEditingMode(tab)?.catch((error) => toast.error(String(error)));
      if (view) main.editor.restoreViewState(view);
      main.editor.updateOptions({ wordWrap: tab.wordWrap && !light ? "on" : "off" });
    }
    refreshTabs();
  }, [resources.pressure, main, textOnly]);

  function selectTab(tab: DocumentTab | null) {
    if (!main || reloading.current) return;
    setPreviewId(undefined);
    if (active.current === tab) {
      main.editor.focus();
      return;
    }
    const status = getStatusState();
    const previous = active.current;
    if (previous) {
      previous.viewState = main.editor.saveViewState();
      previous.viewMode = status.viewMode;
      previous.revealPosition = status.revealPosition;
      previous.columnView = status.columnView;
    }
    active.current = tab;
    setActiveTab(tab);
    status.clearEditQueue();
    status.setCommandMode(undefined);
    status.setRevealPosition(newRevealPosition(0));
    status.setColumnView(tab?.columnView ?? emptyColumnView());
    status.setViewMode(tab && !lightweight(tab) ? tab.viewMode : ViewMode.Text);
    status.setSourceDocumentInfo(
      tab ? tabDisplayName(tab) : "untitled.json",
      tab?.model.getVersionId() ?? 0,
      tab?.id ?? 0,
    );
    const switching = tab ? updateEditingMode(tab) : main.switchDocument(null, false);
    if (!tab) main.editor.updateOptions({ readOnly: false });
    if (tab) main.editor.updateOptions({ wordWrap: tab.wordWrap && !lightweight(tab) ? "on" : "off" });
    if (tab?.viewState) main.editor.restoreViewState(tab.viewState);
    if (tab) main.editor.focus();
    void switching
      ?.then(() => {
        if (tab && active.current === tab) getStatusState().setRevealPosition(tab.revealPosition);
      })
      .catch((error) => toast.error(String(error)));
  }

  function addTab(
    id: number,
    selected?: OpenedText,
    sample?: string,
    initialModel?: editorApi.ITextModel,
    forcedFormat?: DesktopFormat,
    viewer = false,
  ) {
    const textOnly = selected?.textOnly ?? false;
    const initialText = selected?.text ?? sample ?? "";
    const format: DesktopFormat =
      forcedFormat ??
      (initialModel && initialText.trim() === "" && !selected?.info
        ? "json"
        : detectDesktopDocumentFormat(initialText, { fileName: selected?.info.name }));
    const tabTextOnly = textOnly || format === "text";
    const model =
      initialModel ??
      window.monacoApi.Raw.editor.createModel(
        initialText,
        tabTextOnly ? "plaintext" : desktopFormatLanguageId(format),
      );
    if (selected?.info.crlf) model.setEOL(1);
    const tab: DocumentTab = {
      id,
      model,
      file: selected?.info ?? null,
      format,
      textOnly,
      wordWrap: !tabTextOnly && settingsRef.current.defaultWordWrap,
      savedText: viewer ? initialText : sample ? "" : model.getValue(),
      savedRevision: viewer ? model.getAlternativeVersionId() : sample ? -1 : model.getAlternativeVersionId(),
      displayedDirty: !viewer && !!sample,
      viewState: null,
      viewMode: tabTextOnly ? ViewMode.Text : (settingsRef.current.commonView as ViewMode),
      revealPosition: newRevealPosition(0),
      columnView: emptyColumnView(),
      disposeListener: () => subscription.dispose(),
    };
    let wasLightweight = lightweight(tab);
    const subscription = model.onDidChangeContent(() => {
      const next = tab.viewer ? false : isDirty(tab);
      const isLightweight = lightweight(tab);
      if (next !== tab.displayedDirty || wasLightweight !== isLightweight) {
        wasLightweight = isLightweight;
        tab.displayedDirty = next;
        refreshTabs();
      }
      if (active.current === tab) {
        getStatusState().setSourceDocumentInfo(
          tabDisplayName(tab),
          tab.model.getVersionId(),
          tab.id,
        );
      }
      if (!tab.viewer) scheduleDraft(tab);
    });
    documents.current.push(tab);
    if (selected?.info) recordRecent(selected.info);
    refreshTabs();
    selectTab(tab);
    return tab;
  }

  useEffect(() => {
    if (!main || initialized.current) return;
    initialized.current = true;
    const model = main.model();
    if (!model) return;
    void run(async () => {
      const id = ++nextRequest.current;
      await invoke("new_document", { documentId: id });
      addTab(id, undefined, undefined, model);
    });
  }, [main]);

  const startupChecked = useRef(false);
  useEffect(() => {
    if (!main || startupChecked.current) return;
    startupChecked.current = true;
    void invoke<string[]>("startup_arguments")
      .then((args) => {
        const link = Array.isArray(args) ? args.find((arg) => /^https?:\/\//i.test(arg)) : undefined;
        if (!link) return;
        setUrlInitial(link);
        setUrlOpen(true);
      })
      .catch(() => {
        // Startup arguments are only available inside the desktop shell.
      });
  }, [main]);

  useEffect(() => {
    const dispose: UnlistenFn[] = [];
    let disposed = false;
    function register(registration: Promise<UnlistenFn>) {
      void registration
        .then((unlisten) => {
          if (disposed) unlisten();
          else dispose.push(unlisten);
        })
        .catch((error) => toast.error(String(error)));
    }
    register(listen<FileAction>("json4u-file-action", ({ payload }) => currentAction.current?.(payload)));
    register(
      getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        currentAction.current?.("close");
      }),
    );
    return () => {
      disposed = true;
      dispose.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    const name = showLargeFile ? largeFile?.preview.name : file?.name;
    document.title = `${dirty ? "● " : ""}${name ?? t.untitled} — JSON4U`;
  }, [dirty, file, largeFile, showLargeFile, t.untitled]);

  useEffect(() => {
    if (!main) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OpenSubgraphEventDetail>).detail;
      if (!detail || typeof detail.text !== "string" || detail.text.trim() === "") return;
      void run(async () => {
        const opened = await newTab(detail.text);
        if (!opened) return;
        if (detail.label && detail.label !== "$") {
          toast.success(isChinese ? `已在新标签打开子图：${detail.label}` : `Opened subgraph in a new tab: ${detail.label}`);
        }
      });
    };
    window.addEventListener(OPEN_SUBGRAPH_EVENT, handler);
    return () => window.removeEventListener(OPEN_SUBGRAPH_EVENT, handler);
  }, [main]);

  async function run(operation: () => Promise<void>) {
    if (!main || working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      toast.error(String(error));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function cancelOpen() {
    const request = openRequest.current;
    if (!request || request.cancelled || request.committing) return;
    request.cancelled = true;
    setOpening("cancelling");
    void invoke("cancel_document_open", { requestId: request.id }).catch((error) => toast.error(String(error)));
  }

  async function openFile(action: "open" | "drop" | "recent", recentPath?: string) {
    if (!main || openRequest.current || working.current) return;
    const previousTab = active.current;
    const previousFocus = document.activeElement;
    const request = { id: ++nextRequest.current, cancelled: false, committing: false };
    openRequest.current = request;
    setOpening("reading");
    try {
      const command =
        action === "open" ? "open_document" : action === "drop" ? "open_dropped_document" : "open_recent_document";
      const args =
        action === "recent"
          ? { requestId: request.id, path: recentPath, editableLimit: availableText() }
          : { requestId: request.id, editableLimit: availableText() };
      const selected = await invoke<OpenCandidate | null>(command, args);
      if (request.cancelled) {
        await invoke("cancel_document_open", { requestId: request.id });
        return;
      }
      if (!selected) {
        if (action === "open") pickerFocus.current = { tab: previousTab, element: previousFocus };
        return;
      }
      if (selected.kind === "existing") {
        const existing = documents.current.find((tab) => tab.id === selected.id);
        if (existing) selectTab(existing);
        return;
      }
      request.committing = true;
      setOpening("committing");
      if (
        selected.kind === "editable" &&
        selected.text.length > availableText() &&
        !documents.current.some((tab) => tab.file?.path === selected.info.path)
      ) {
        await invoke("cancel_document_open", { requestId: request.id });
        toast.error(t.budget);
        return;
      }
      const documentId = await invoke<number>("finish_document_open", { requestId: request.id });
      if (selected.kind === "preview") {
        const { preview, page } = selected;
        if (preview.id === documentId) {
          setPreviews((current) => [
            ...current.filter((item) => item.preview.path !== preview.path),
            { preview, page },
          ]);
        }
        setPreviewId(documentId);
      } else {
        const existing = documents.current.find((tab) => tab.id === documentId);
        const previous = previews.find(({ preview }) => preview.path === selected.info.path);
        if (previous) closeLargeFile(previous.preview.id);
        if (existing) selectTab(existing);
        else addTab(documentId, selected);
      }
    } catch (err) {
      if (!request.cancelled) {
        toast.error(String(err));
        if (action === "recent" && recentPath) {
          draftStore.current?.removeRecent(recentPath);
          setRecentFiles(draftStore.current?.listRecent() ?? []);
        }
      }
    } finally {
      if (openRequest.current === request) {
        openRequest.current = undefined;
        setOpening(null);
      }
    }
  }

  function closeLargeFile(id: number) {
    setPreviews((current) => current.filter(({ preview }) => preview.id !== id));
    setPreviewId((current) => (current === id ? undefined : current));
    void invoke("close_preview", { id }).catch((err) => toast.error(String(err)));
  }

  async function newTab(sample?: string, plainText = false, forcedFormat?: DesktopFormat) {
    if (sample && sample.length > availableText()) {
      toast.error(t.budget);
      return undefined;
    }
    const id = ++nextRequest.current;
    await invoke("new_document", { documentId: id });
    return addTab(id, undefined, sample, undefined, plainText ? "text" : forcedFormat);
  }

  function openExample(item: ExampleDocument) {
    setExamplesOpen(false);
    void run(async () => {
      await newTab(item.text);
      toast.success(isChinese ? `已打开示例：${item.titleZh}` : `Opened example: ${item.title}`);
    });
  }

  async function replaceTabText(tab: DocumentTab, text: string, nextFormat?: DesktopFormat) {
    if (!main) return;
    if (text.length > availableText() + tab.model.getValueLength()) throw new Error(t.budget);
    if (active.current !== tab) selectTab(tab);
    main.editor.pushUndoStop();
    main.editor.executeEdits("url-command", [{ range: tab.model.getFullModelRange(), text, forceMoveMarkers: true }]);
    main.editor.pushUndoStop();
    if (nextFormat && nextFormat !== tab.format) {
      tab.format = nextFormat;
      tab.textOnly = false;
      await updateEditingMode(tab);
    }
    refreshTabs();
  }

  async function loadFromUrl(request: UrlLoadRequest) {
    if (!main || working.current) return;
    working.current = true;
    setBusy(true);
    try {
      const raw = request.rawUrl;
      const resolved = request.resolved;
      if (resolved) {
        const primary = resolved.leftText ?? resolved.rightText ?? "";
        const secondary = resolved.leftText !== undefined ? resolved.rightText : undefined;
        const explicitFormat = deepLinkLanguageToFormat(resolved.language);
        const tab = await newTab(primary, false, explicitFormat);
        if (!tab) throw new Error(t.budget);

        if (resolved.commands.compact) {
          const parsed = parseStructuredDocument(tab.model.getValue(), tab.format);
          const error = parsed.diagnostics.find((item) => item.severity === "error")?.message;
          if (!parsed.ok || parsed.json === undefined) throw new Error(error ?? "Unable to compact document.");
          const compacted = compactStructuredText(parsed.json);
          if (!compacted.ok) throw new Error(compacted.diagnostics[0]?.message ?? "Unable to compact document.");
          if (compacted.changed) {
            const adapter = desktopFormatAdapter(tab.format);
            const output =
              tab.format === "json"
                ? compacted.text
                : adapter
                  ? adapter.fromCanonical(compacted.text, tab.model.getValue())
                  : null;
            if (output === null) throw new Error("Compact is not supported for this format.");
            await replaceTabText(tab, output, tab.format);
          }
        }

        const canTransform = tab.format !== "text" && tab.format !== "mixed-log";
        if (canTransform && resolved.commands.sort) {
          const result = await main.parseAndSet(tab.model.getValue(), { sort: "asc" });
          if (!result.set) throw new Error(isChinese ? "排序命令执行失败。" : "Sort command failed.");
        }
        if (canTransform && resolved.commands.minify) {
          const result = await main.parseAndSet(tab.model.getValue(), { format: "minify" });
          if (!result.set) throw new Error(isChinese ? "压缩命令执行失败。" : "Minify command failed.");
        } else if (canTransform && (resolved.commands.format || resolved.autoFormat)) {
          const result = await main.parseAndSet(tab.model.getValue(), { format: true });
          if (!result.set) throw new Error(isChinese ? "格式化命令执行失败。" : "Format command failed.");
        }

        if (resolved.commands.yq) {
          const result = previewYqExpression(tab.model.getValue(), resolved.commands.yq);
          if (!result.ok) throw new Error(result.error ?? "yq query failed.");
          const detected = detectDesktopDocumentFormat(result.output);
          const yqFormat: DesktopFormat = detected === "text" ? "yaml" : detected;
          await replaceTabText(tab, result.output, yqFormat);
        }

        if (resolved.commands.jsonpath) {
          const parsed = parseStructuredDocument(tab.model.getValue(), tab.format);
          const error = parsed.diagnostics.find((item) => item.severity === "error")?.message;
          if (!parsed.ok) throw new Error(error ?? "Unable to parse document for JSONPath.");
          let matches: unknown;
          try {
            matches = JSONPath({ path: resolved.commands.jsonpath, json: parsed.value as object, wrap: true });
          } catch (caught) {
            throw new Error(caught instanceof Error ? caught.message : String(caught));
          }
          const unwrapped = Array.isArray(matches) && matches.length === 1 ? matches[0] : matches;
          const output = JSON.stringify(unwrapped, null, 2) ?? "null";
          await replaceTabText(tab, output, "json");
        }

        if (secondary !== undefined && resolved.shouldCompare) {
          tab.comparison = {
            mode: "structure",
            reversed: false,
            autoCompare: true,
            input: { name: isChinese ? "右侧文档" : "Right side", text: secondary, fromFile: false },
          };
          if (active.current === tab && resources.pressure !== "critical") setComparison(tab);
        }

        if (resolved.viewerMode) {
          const finalText = tab.model.getValue();
          tab.savedText = finalText;
          tab.savedRevision = tab.model.getAlternativeVersionId();
          tab.displayedDirty = false;
          tab.viewer = true;
          forgetDraft(tab);
          if (active.current === tab) main.editor.updateOptions({ readOnly: true });
          refreshTabs();
        }

        const messages = [...resolved.errors, ...resolved.warnings];
        if (messages.length > 0) toast.warning(messages.join("; "));
        toast.success(isChinese ? "已从链接打开文档" : "Opened document from link");
        setUrlOpen(false);
        setUrlInitial(undefined);
        return;
      }

      if (request.directText === undefined) throw new Error(isChinese ? "URL 没有返回可加载的内容。" : "The URL returned no content to open.");
      const hintFormat = formatHintFromContentType(request.contentType);
      const tab = await newTab(request.directText, false, hintFormat);
      if (!tab) throw new Error(t.budget);
      toast.success(isChinese ? `已从 URL 打开 ${raw}` : `Opened from URL: ${raw}`);
      setUrlOpen(false);
      setUrlInitial(undefined);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function openToolResult(text: string, view: "graph" | "text") {
    let isJson = false;
    try {
      JSON.parse(text);
      isJson = true;
    } catch {
      isJson = false;
    }
    const tab = await newTab(text);
    if (!tab) return;
    if (tab.textOnly || lightweight(tab)) return;
    const graphAllowed = view === "graph" && isJson;
    tab.viewMode = graphAllowed ? ViewMode.Graph : ViewMode.Text;
    getStatusState().setViewMode(tab.viewMode);
  }

  function extractAtCursor() {
    const tab = active.current;
    const position = main?.editor.getPosition();
    if (!main || !tab || main.model() !== tab.model || !position) {
      toast.error(isChinese ? "当前没有可提取的光标位置。" : "No editor cursor is available for extraction.");
      return;
    }
    const extraction = extractStructuredAtCursor(tab.model.getValue(), tab.model.getOffsetAt(position));
    if (!extraction) {
      toast.error(
        isChinese
          ? "光标附近没有有效的 JSON 对象或数组。"
          : "No valid JSON object or array was found near the cursor.",
      );
      return;
    }
    let content = extraction.jsonText;
    try {
      content = JSON.stringify(JSON.parse(extraction.jsonText), null, 2);
    } catch {
      content = extraction.jsonText;
    }
    const originNote = formatOriginNote(extraction, isChinese, tab.file?.name ?? tabDisplayName(tab));
    void run(async () => {
      if (content.length > availableText()) throw new Error(t.budget);
      const opened = await newTab(content, false, "json");
      if (!opened) return;
      opened.originNote = originNote;
      refreshTabs();
      toast.success(isChinese ? `已提取光标处 JSON（${originNote}）` : `Extracted JSON at cursor (${originNote})`);
    });
  }

  function applyToolOutput(text: string): boolean {
    const tab = active.current;
    if (tab?.viewer) {
      toast.error(isChinese ? "当前标签为只读预览，无法应用更改。" : "This tab is a read-only view; changes cannot be applied.");
      return false;
    }
    if (!main || !tab || lightweight(tab)) {
      toast.error(isChinese ? "当前文档处于轻量模式，无法应用工具输出。" : "The current document is in lightweight mode; tool output cannot be applied.");
      return false;
    }
    let isJson = false;
    try {
      JSON.parse(text);
      isJson = true;
    } catch {
      isJson = false;
    }
    let output = text;
    let nextFormat = tab.format;
    if (isJson) {
      const adapter = desktopFormatAdapter(tab.format);
      if (adapter) {
        const converted = adapter.fromCanonical(text, tab.model.getValue());
        if (converted === null) {
          toast.error(
            isChinese
              ? `无法将结果转换为 ${desktopFormatLabel(tab.format)} 格式。`
              : `Unable to convert the result to ${desktopFormatLabel(tab.format)}.`,
          );
          return false;
        }
        output = converted;
      }
    } else {
      const detected = detectDesktopDocumentFormat(text);
      if (detected === "text") {
        toast.error(
          isChinese ? "工具输出不是受支持的结构化格式，无法应用。" : "The tool output is not a supported structured format and cannot be applied.",
        );
        return false;
      }
      nextFormat = detected;
    }
    if (output.length > availableText() + tab.model.getValueLength()) {
      toast.error(t.budget);
      return false;
    }
    main.editor.pushUndoStop();
    main.editor.executeEdits("tools-apply", [
      { range: tab.model.getFullModelRange(), text: output, forceMoveMarkers: true },
    ]);
    main.editor.pushUndoStop();
    if (nextFormat !== tab.format) {
      tab.format = nextFormat;
      if (nextFormat === "text") {
        tab.viewMode = ViewMode.Text;
        getStatusState().setViewMode(ViewMode.Text);
      }
      void updateEditingMode(tab)?.catch((error) => toast.error(String(error)));
    }
    refreshTabs();
    main.editor.focus();
    toast.success(isChinese ? "已应用到当前文档，可撤销" : "Applied to the current document; undo is available");
    return true;
  }

  function applyDraftView(tab: DocumentTab, draft: FileDraft) {
    const view = draft.view;
    if (!view) return;
    const columnsPath = Array.isArray(view.columnsPath) ? [...view.columnsPath] : [];
    tab.columnView = {
      path: columnsPath,
      offsets: Array.isArray(view.columnOffsets) ? [...view.columnOffsets] : [],
      scroll: Array.isArray(view.columnScroll) ? [...view.columnScroll] : [],
      scrollLeft: typeof view.columnScrollLeft === "number" ? view.columnScrollLeft : 0,
    };
    if (active.current !== tab) return;
    const status = getStatusState();
    const validModes = Object.values(ViewMode) as string[];
    if (
      !lightweight(tab) &&
      typeof view.viewMode === "string" &&
      validModes.includes(view.viewMode)
    ) {
      tab.viewMode = view.viewMode as ViewMode;
      status.setViewMode(tab.viewMode);
    }
    status.setColumnView(tab.columnView);
    if (tab.viewMode === ViewMode.Text && main) {
      const cursorOffset = view.cursorOffset;
      const scrollTop = view.scrollTop;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (active.current !== tab || !main) return;
          if (typeof cursorOffset === "number" && Number.isFinite(cursorOffset)) {
            const length = tab.model.getValueLength();
            const offset = Math.max(0, Math.min(length, Math.trunc(cursorOffset)));
            const position = tab.model.getPositionAt(offset);
            main.editor.setPosition(position);
            main.editor.revealPositionInCenterIfOutsideViewport(position);
          }
          if (typeof scrollTop === "number" && Number.isFinite(scrollTop)) {
            main.editor.setScrollTop(Math.max(0, scrollTop));
          }
        });
      });
    }
  }

  async function restoreDraft(draft: FileDraft) {
    const existing = draft.filePath ? documents.current.find((tab) => tab.file?.path === draft.filePath) : undefined;
    const capacity = availableText() + (existing?.model.getValueLength() ?? 0);
    if (draft.text.length > capacity) throw new Error(t.budget);
    draftStore.current?.removeDraft(draft.id);
    void deleteDraftOnDisk(draft.id);
    setRecovery((current) => current.filter((item) => item.id !== draft.id));
    let restored = false;
    if (draft.filePath) {
      const requestId = ++nextRequest.current;
      try {
        const selected = await invoke<OpenCandidate | null>("open_recent_document", {
          requestId,
          path: draft.filePath,
          editableLimit: availableText() + (existing?.model.getValueLength() ?? 0),
        });
        if (selected?.kind === "editable") {
          const documentId = await invoke<number>("finish_document_open", { requestId });
          const present = documents.current.find((tab) => tab.id === documentId);
          if (present) {
            present.model.setValue(draft.text);
            selectTab(present);
            restored = true;
          } else {
            addTab(documentId, selected);
            const added = documents.current.find((tab) => tab.id === documentId);
            if (added) {
              added.model.setValue(draft.text);
              restored = true;
            }
          }
        } else if (selected?.kind === "existing") {
          const present = documents.current.find((tab) => tab.id === selected.id);
          if (present) {
            present.model.setValue(draft.text);
            selectTab(present);
            restored = true;
          }
        } else if (selected?.kind === "preview") {
          await invoke("cancel_document_open", { requestId }).catch(() => {});
        }
      } catch {
        await invoke("cancel_document_open", { requestId }).catch(() => {});
      }
    }
    let target: DocumentTab | null | undefined = active.current;
    if (!restored) target = await newTab(draft.text);
    if (target) applyDraftView(target, draft);
    toast.success(isChinese ? `已恢复草稿：${draft.name}` : `Draft restored: ${draft.name}`);
  }

  function discardDraft(draft: FileDraft) {
    draftStore.current?.removeDraft(draft.id);
    void deleteDraftOnDisk(draft.id);
    setRecovery((current) => current.filter((item) => item.id !== draft.id));
    setDraftConflicts((current) => {
      const next = { ...current };
      delete next[draft.id];
      return next;
    });
  }

  async function saveDraftCopy(draft: FileDraft) {
    let format = "txt";
    try {
      JSON.parse(draft.text);
      format = "json";
    } catch {
      format = "txt";
    }
    try {
      const base = draft.name.replace(/\.[^.]+$/, "") || "draft";
      const outcome = await saveExportText(`${base}-draft.${format}`, draft.text, format);
      if (outcome.saved) toast.success(isChinese ? "草稿已另存" : "Draft saved");
    } catch (error) {
      toast.error(String(error));
    }
  }

  function resizeLayoutSide(side: "left" | "right", width: number) {
    if (side === "left") {
      layoutWidths.current.left = width;
      setPreferredLeft(width);
    } else {
      layoutWidths.current.right = width;
      setPreferredRight(width);
    }
  }

  function commitLayoutWidths() {
    const next: DesktopSettings = { ...settingsRef.current };
    if (layoutWidths.current.left !== undefined) next.sidebarWidth = layoutWidths.current.left;
    if (layoutWidths.current.right !== undefined) next.assistantWidth = layoutWidths.current.right;
    setSettings(next);
    saveDesktopSettings(next);
  }

  function changeTabFormat(format: DesktopFormat) {
    const tab = active.current;
    if (!tab || tab.format === format || tab.textOnly || tab.viewer || showLargeFile) return;
    tab.format = format;
    if (format === "text" && tab.viewMode !== ViewMode.Text) {
      tab.viewMode = ViewMode.Text;
      getStatusState().setViewMode(ViewMode.Text);
    }
    void updateEditingMode(tab)?.catch((error) => toast.error(String(error)));
    refreshTabs();
  }

  function applyDesktopSettings(next: DesktopSettings) {
    const previousSettings = settingsRef.current;
    setSettings(next);
    layoutWidths.current = { left: next.sidebarWidth, right: next.assistantWidth };
    setPreferredLeft(next.sidebarWidth);
    setPreferredRight(next.assistantWidth);
    const tab = active.current;
    if (tab) {
      tab.wordWrap = next.defaultWordWrap;
      main?.editor.updateOptions({ wordWrap: tab.wordWrap && !lightweight(tab) ? "on" : "off" });
      if (!lightweight(tab)) {
        tab.viewMode = next.commonView as ViewMode;
        getStatusState().setViewMode(next.commonView as ViewMode);
      }
      refreshTabs();
    }
    if (!next.autoDraft) {
      for (const timer of draftTimers.current.values()) clearTimeout(timer);
      draftTimers.current.clear();
      draftStore.current?.clearDrafts();
      setRecovery([]);
      setDraftConflicts({});
      setPendingRecovery(null);
      setViewingDraft(null);
      void listDraftsOnDisk()
        .then((ids) => Promise.all(ids.map((id) => deleteDraftOnDisk(id))))
        .catch(() => {});
    }
    if (!next.recentFiles && previousSettings.recentFiles) {
      for (const item of draftStore.current?.listRecent() ?? []) {
        draftStore.current?.removeRecent(item.path);
      }
      setRecentFiles([]);
    }
    toast.success(isChinese ? "设置已应用" : "Settings applied");
  }

  async function removeTab(tab: DocumentTab) {
    const index = documents.current.indexOf(tab);
    if (index < 0) return;
    if (active.current === tab) {
      selectTab(documents.current[index + 1] ?? documents.current[index - 1] ?? null);
    }
    documents.current = documents.current.filter((item) => item !== tab);
    forgetDraft(tab);
    tab.disposeListener();
    tab.model.dispose();
    refreshTabs();
    await invoke("close_document", { documentId: tab.id });
  }

  async function quit(discarded = new Set<number>()) {
    const unsaved = documents.current.find((tab) => isDirty(tab) && !discarded.has(tab.id));
    if (unsaved) {
      selectTab(unsaved);
      setPending({ tab: unsaved, discarded });
      return;
    }
    await getCurrentWindow().destroy();
  }

  async function writeDocument(kind: "save" | "save-as", tab: DocumentTab) {
    if (tab.file && !isDirty(tab) && kind === "save") return true;
    const text = tab.model.getValue();
    const revision = tab.model.getAlternativeVersionId();
    const command = kind === "save-as" || !tab.file ? "save_document_as" : "save_document";
    const suggestedName =
      tab.file?.name ?? `untitled-${tab.id}.${FORMAT_EXTENSION[tab.format]}`;
    let written: FileInfo | null;
    try {
      written = await invoke<FileInfo | null>(command, { documentId: tab.id, text, suggestedName });
    } catch (error) {
      if (typeof error === "object" && error !== null && "kind" in error) {
        if (command === "save_document" && error.kind === "conflict") {
          setPending(null);
          setFileConflict(tab);
          return false;
        }
        if (
          error.kind === "invalidJson" &&
          "line" in error &&
          typeof error.line === "number" &&
          "column" in error &&
          typeof error.column === "number"
        ) {
          const location = isChinese
            ? `第 ${error.line} 行，第 ${error.column} 列`
            : `Line ${error.line}, column ${error.column}`;
          const blank = text.trim() === "";
          toast.error(blank ? t.saveEmpty : t.saveError, { description: blank ? undefined : location });
          if (active.current === tab && tab.model.getAlternativeVersionId() === revision) {
            const line = Math.min(error.line, tab.model.getLineCount());
            const column = Math.min(error.column, tab.model.getLineMaxColumn(line));
            main?.editor.setPosition({ lineNumber: line, column });
            main?.revealPosition(line, column);
            main?.editor.focus();
          }
          return false;
        }
      }
      throw typeof error === "object" && error !== null && "message" in error
        ? new Error(String(error.message))
        : error;
    }
    if (!written) return false;

    tab.file = written;
    tab.savedText = text;
    tab.savedRevision = revision;
    tab.displayedDirty = isDirty(tab);
    const nextFormat = detectDesktopDocumentFormat(text, { fileName: written.name });
    if (nextFormat !== tab.format) {
      tab.format = nextFormat;
      if (active.current === tab) {
        void updateEditingMode(tab)?.catch((error) => toast.error(String(error)));
      }
    }
    forgetDraft(tab);
    recordRecent(written);
    refreshTabs();
    toast.success(t.saved);
    return !isDirty(tab);
  }

  function save(kind: "save" | "save-as", tab: DocumentTab) {
    if (tab.file?.mixedNewlines && (kind === "save-as" || isDirty(tab))) {
      setNormalize({ kind, tab });
      return;
    }
    void run(async () => {
      await writeDocument(kind, tab);
    });
  }

  async function reload(tab: DocumentTab) {
    if (!main || !tab.file || openRequest.current) return;
    await run(async () => {
      reloading.current = true;
      main.editor.updateOptions({ readOnly: true });
      try {
        const opened = await invoke<OpenedText>("reload_document", {
          documentId: tab.id,
          editableLimit: availableText() + tab.model.getValueLength(),
        });
        const view = active.current === tab ? main.editor.saveViewState() : tab.viewState;
        tab.model.setValue(opened.text);
        tab.model.setEOL(opened.info.crlf ? 1 : 0);
        tab.file = opened.info;
        tab.textOnly = opened.textOnly;
        tab.format = detectDesktopDocumentFormat(opened.text, { fileName: opened.info.name });
        tab.savedText = opened.text;
        tab.savedRevision = tab.model.getAlternativeVersionId();
        forgetDraft(tab);
        tab.displayedDirty = false;
        tab.viewState = view;
        tab.revealPosition = newRevealPosition(0);
        if (active.current === tab) {
          if (view) main.editor.restoreViewState(view);
          void updateEditingMode(tab)?.catch((error) => toast.error(String(error)));
          main.editor.updateOptions({ wordWrap: tab.wordWrap && !lightweight(tab) ? "on" : "off" });
        }
        refreshTabs();
        toast.success(t.reloaded);
      } finally {
        reloading.current = false;
        main.editor.updateOptions({ readOnly: false });
      }
    });
  }

  function requestReload(tab: DocumentTab) {
    if (!tab.file || openRequest.current) return;
    setFileConflict(null);
    if (isDirty(tab)) setReloadConfirm(tab);
    else void reload(tab);
  }

  async function showRepair(tab: DocumentTab) {
    const before = tab.model.getValue();
    const revision = tab.model.getAlternativeVersionId();
    try {
      JSON.parse(before);
      toast.info(t.valid);
      return;
    } catch {
      // Only malformed JSON goes through the repair library.
    }
    try {
      const { jsonrepair } = await import("jsonrepair");
      if (lightweight(tab)) return;
      const after = jsonrepair(before);
      JSON.parse(after);
      if (active.current !== tab || tab.model.getAlternativeVersionId() !== revision) {
        toast.info(t.stale);
        return;
      }
      setRepair({ tabId: tab.id, before, after, revision });
    } catch {
      toast.error(t.repairFailed);
    }
  }

  function closeRepair() {
    const editor = repairEditor.current;
    const models = editor?.getModel();
    editor?.setModel(null);
    models?.original.dispose();
    models?.modified.dispose();
    repairEditor.current = undefined;
    setRepair(null);
  }

  function applyRepair() {
    if (!main || !repair) return;
    const tab = active.current;
    if (!tab || tab.id !== repair.tabId || tab.model.getAlternativeVersionId() !== repair.revision) {
      closeRepair();
      toast.info(t.stale);
      return;
    }
    main.editor.pushUndoStop();
    main.editor.executeEdits("repair-json", [{ range: tab.model.getFullModelRange(), text: repair.after }]);
    main.editor.pushUndoStop();
    closeRepair();
    toast.success(t.repaired);
  }

  function requestTabClose(tab: DocumentTab) {
    if (working.current || pending || normalize || repair || comparison || fileConflict || reloadConfirm) return;
    if (isDirty(tab)) setPending({ tab });
    else void run(() => removeTab(tab));
  }

  function onAction(action: FileAction) {
    if (action === "about") {
      setAboutOpen(true);
      return;
    }
    if (working.current || pending || normalize || repair || comparison || fileConflict || reloadConfirm || urlOpen) return;
    const tab = active.current;
    switch (action) {
      case "open":
      case "drop":
        void openFile(action);
        break;
      case "open-url":
        if (main && !openRequest.current) {
          setUrlInitial(undefined);
          setUrlOpen(true);
        }
        break;
      case "save":
      case "save-as":
        if (tab && !tab.viewer && !showLargeFile) save(action, tab);
        break;
      case "reload":
        if (tab && !tab.viewer && !showLargeFile) requestReload(tab);
        break;
      case "repair":
        if (tab && !tab.viewer && !lightweight(tab) && !showLargeFile && !openRequest.current) void run(() => showRepair(tab));
        break;
      case "format":
      case "minify":
        if (tab && !tab.viewer && !lightweight(tab) && !showLargeFile) getEditorState().runCommand(action);
        break;
      case "compare":
        if (tab && !tab.viewer && !showLargeFile && resources.pressure !== "critical") setComparison(tab);
        break;
      case "ai":
        if (aiOpen) closeAi();
        else if (main && !openRequest.current && resources.pressure !== "critical") setAiOpen(true);
        break;
      case "new":
        void run(async () => { await newTab(); });
        break;
      case "close-tab":
        if (largeFile) closeLargeFile(largeFile.preview.id);
        else if (tab) requestTabClose(tab);
        break;
      case "close":
        if (openRequest.current) cancelOpen();
        void run(() => quit());
        break;
    }
  }
  currentAction.current = onAction;

  function closeAi() {
    setAiOpen(false);
    // The toolbar remains mounted while closing the pane.
    document.querySelector<HTMLButtonElement>('[data-testid="desktop-ai-toggle"]')?.focus();
  }

  function closeSidebar() {
    setSidebarOpen(false);
    requestAnimationFrame(() => document.getElementById("desktop-actions-toggle")?.focus());
  }

  function aiContext(scope: "selection" | "document") {
    const tab = active.current;
    const model = main?.model();
    if (showLargeFile || !main || !tab || model !== tab.model) {
      throw new Error(isChinese ? "当前没有可附加的文档。" : "No editor document to attach.");
    }
    const range = scope === "selection" ? main.editor.getSelection() : model.getFullModelRange();
    if (!range || (scope === "selection" && range.isEmpty())) {
      throw new Error(isChinese ? "请先在源码中选择要附加的文本。" : "Select the source text you want to attach.");
    }
    if (model.getValueLengthInRange(range) > maxAiContextBytes) {
      throw new Error(
        isChinese ? "上下文超过 32 KiB，请缩小选区。" : "Context exceeds 32 KiB. Select a smaller range.",
      );
    }
    return model.getValueInRange(range);
  }

  function confirmClose(saveFirst: boolean) {
    if (!pending) return;
    const { tab, discarded } = pending;
    void run(async () => {
      if (saveFirst && !(await writeDocument("save", tab))) return;
      setPending(null);
      if (discarded) {
        if (!saveFirst) discarded.add(tab.id);
        await quit(discarded);
      } else {
        await removeTab(tab);
      }
    });
  }

  function cancelAnalysis() {
    const tab = active.current;
    if (!tab || !window.cancelDesktopWorker?.()) return;
    tab.analysisPaused = true;
    main?.editor.focus();
    refreshTabs();
  }

  function resumeAnalysis() {
    const tab = active.current;
    if (!tab) return;
    tab.analysisPaused = false;
    main?.editor.focus();
    refreshTabs();
  }

  const viewer = !!activeTab?.viewer;
  const editable = !!activeTab && !busy && !showLargeFile && !viewer;
  const structureReady = editable && !textOnly;
  const readingNote = opening ? (opening === "cancelling" ? t.cancelling : t.opening) : null;
  const analysisNote = analysisPending && !showLargeFile && !textOnly ? t.analyzing : null;
  const notes = [
    viewer ? (isChinese ? "只读查看模式。" : "Read-only viewer mode.") : null,
    resources.pressure !== "normal" ? t.pressure : null,
    textOnly && !showLargeFile ? (activeTab?.analysisPaused ? t.analysisPaused : t.textMode) : null,
    readingNote,
    analysisNote,
  ].filter((note): note is string => note !== null);
  const fileActions: SidebarAction[] = [
    { label: t.new, icon: FilePlus2, shortcut: "⌘N", disabled: !main || busy, run: () => onAction("new") },
    {
      label: t.open,
      icon: FolderOpen,
      shortcut: "⌘O",
      disabled: !main || busy || opening !== null,
      run: () => onAction("open"),
    },
    {
      label: isChinese ? "从 URL 打开…" : "Open from URL…",
      icon: Globe,
      disabled: !main || busy || opening !== null,
      run: () => onAction("open-url"),
    },
    {
      label: isChinese ? "最近文件" : "Recent files",
      icon: History,
      disabled: !main || busy || opening !== null || !settings.recentFiles,
      run: () => setRecentOpen(true),
    },
    { label: t.save, icon: Save, shortcut: "⌘S", disabled: !editable, run: () => onAction("save") },
    { label: t["save-as"], icon: SaveAll, shortcut: "⇧⌘S", disabled: !editable, run: () => onAction("save-as") },
    {
      label: t.reload,
      icon: RotateCcw,
      disabled: !editable || !file || opening !== null,
      run: () => onAction("reload"),
    },
  ];
  const editActions: SidebarAction[] = [
    {
      label: isChinese ? "复制全文" : "Copy entire document",
      icon: Copy,
      disabled: !activeTab || busy || showLargeFile || opening !== null,
      run: () => {
        if (main) void navigator.clipboard.writeText(main.text()).catch((error) => toast.error(String(error)));
      },
    },
    {
      label: isChinese ? "转换与工具…" : "Convert & tools…",
      icon: Braces,
      disabled: !main || busy || opening !== null,
      run: () => setToolsOpen(true),
    },
    {
      label: isChinese ? "递归精简…" : "Recursive compact…",
      icon: Minimize2,
      disabled: !structureReady || opening !== null,
      run: () => setCompactOpen(true),
    },
    {
      label: isChinese ? "提取光标处 JSON" : "Extract JSON at cursor",
      icon: Braces,
      disabled: !activeTab || !main || busy || showLargeFile || opening !== null,
      run: extractAtCursor,
    },
    { label: t.repair, icon: Wrench, disabled: !structureReady || opening !== null, run: () => onAction("repair") },
    { label: isChinese ? "格式化" : "Format", icon: Braces, disabled: !structureReady, run: () => onAction("format") },
    { label: isChinese ? "压缩" : "Minify", icon: Minimize2, disabled: !structureReady, run: () => onAction("minify") },
    {
      label: isChinese ? "比较文件…" : "Compare files…",
      icon: GitCompareArrows,
      disabled: !editable || resources.pressure === "critical",
      run: () => onAction("compare"),
    },
  ];
  const taskActions: SidebarAction[] = [];
  if (opening) taskActions.push({ label: t.cancel, icon: Square, disabled: opening !== "reading", run: cancelOpen });
  if (analysisNote) taskActions.push({ label: t.cancelAnalysis, icon: Square, run: cancelAnalysis });
  if (editable && activeTab.analysisPaused) {
    taskActions.push({
      label: t.resumeAnalysis,
      icon: CirclePlay,
      disabled: activeTab.textOnly || shouldPauseAnalysis(resources.pressure, activeTab.model.getValueLength()),
      run: resumeAnalysis,
    });
  }
  const viewActions: SidebarAction[] = [
    {
      label: isChinese ? "文档信息" : "Document info",
      icon: Info,
      disabled: !activeTab || showLargeFile || opening !== null,
      run: () => setDocInfoOpen(true),
    },
    {
      label: isChinese ? "示例与教程…" : "Examples & tutorials…",
      icon: BookOpen,
      disabled: busy || opening !== null,
      run: () => setExamplesOpen(true),
    },
    ...(activeTab && !showLargeFile
      ? [
          {
            label: isChinese ? "自动折行" : "Word wrap",
            icon: WrapText,
            pressed: activeTab.wordWrap,
            disabled: textOnly,
            run: () => {
              activeTab.wordWrap = !activeTab.wordWrap;
              main?.editor.updateOptions({ wordWrap: activeTab.wordWrap ? "on" : "off" });
              refreshTabs();
            },
          },
          {
            label: isChinese ? "源码与图表联动" : "Sync source and views",
            icon: Link2,
            pressed: syncStructure,
            disabled: textOnly,
            run: () => useStatusStore.setState({ enableStructureSync: !syncStructure }),
          },
          {
            label: isChinese ? "双栏同步滚动" : "Sync editor scrolling",
            icon: ArrowDownUp,
            pressed: syncScroll,
            disabled: textOnly,
            run: () => getStatusState().setEnableSyncScroll(!syncScroll),
          },
        ]
      : []),
    {
      label: isChinese ? "设置…" : "Settings…",
      icon: Settings,
      disabled: busy,
      run: () => setSettingsOpen(true),
    },
    {
      label: isChinese ? "关于 JSON4U…" : "About JSON4U…",
      icon: BadgeInfo,
      run: () => setAboutOpen(true),
    },
  ];
  const toolbarTabs: ToolbarTab[] = tabs.map((tab) => ({
    id: tab.id,
    name: tab.file?.name ?? t.untitled,
    path: tab.file?.path,
    selected: activeTab === tab && !showLargeFile,
    dirty: isDirty(tab),
    select: () => selectTab(tab),
    close: busy ? undefined : () => requestTabClose(tab),
  }));
  for (const { preview } of previews) {
    toolbarTabs.push({
      id: preview.id,
      name: preview.name,
      path: preview.path,
      selected: preview.id === previewId,
      select: () => setPreviewId(preview.id),
      close: () => closeLargeFile(preview.id),
      closeLabel: isChinese ? "关闭预览" : "Close preview",
    });
  }
  const toolbar = (
    <DesktopToolbar
      tabs={toolbarTabs}
      isChinese={isChinese}
      commandSearch={!!activeTab && !textOnly && !showLargeFile && !viewer}
      sidebar={{
        open: sidebarOpen,
        show: () => setSidebarOpen(true),
        working: opening !== null || analysisNote !== null,
        hasNotes: notes.length > 0,
      }}
      assistant={{
        open: aiOpen,
        disabled: !aiOpen && (!main || busy || opening !== null || resources.pressure === "critical"),
        toggle: () => onAction("ai"),
      }}
      status={
        main &&
        activeTab &&
        !showLargeFile && (
          <>
            {viewer && (
              <span
                data-testid="desktop-viewer-badge"
                className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900"
              >
                {isChinese ? "只读预览" : "Read-only"}
              </span>
            )}
            <select
              aria-label={isChinese ? "文档格式" : "Document format"}
              title={isChinese ? "文档格式" : "Document format"}
              data-testid="desktop-format-select"
              className="h-6 shrink-0 rounded border border-input bg-background px-1 text-[11px] text-foreground outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
              value={activeTab.format}
              disabled={activeTab.textOnly || viewer}
              onChange={(event) => changeTabFormat(event.target.value as DesktopFormat)}
            >
              {(
                ["json", "yaml", "toml", "csv", "jsonl", "python", "javascript", "mixed-log", "text"] as DesktopFormat[]
              ).map((format) => (
                <option key={format} value={format}>
                  {desktopFormatLabel(format)}
                </option>
              ))}
            </select>
            <DocumentDiagnostics
              key={activeTab.id}
              editor={main}
              model={activeTab.model}
              isChinese={isChinese}
              textOnly={textOnly}
              onRepair={() => onAction("repair")}
            />
          </>
        )
      }
    />
  );

  return (
    <main className="flex h-screen w-screen overflow-hidden bg-white" onPasteCapture={guardPaste}>
      {resources.pressure !== "normal" && (
        <span className="sr-only" role="status" data-testid="memory-pressure">
          {t.pressure}
        </span>
      )}
      {(readingNote || analysisNote) && (
        <span className="sr-only" role="status">
          {readingNote ?? analysisNote}
        </span>
      )}
      {sidebarOpen && (
        <>
          <div className="shrink-0" style={{ width: leftWidth }}>
            <DesktopSidebar
              isChinese={isChinese}
              notes={notes}
              groups={[
                { label: isChinese ? "文档任务" : "Document tasks", actions: taskActions },
                { label: isChinese ? "文件" : "File", actions: fileActions },
                { label: isChinese ? "编辑" : "Edit", actions: editActions },
                { label: isChinese ? "视图" : "View", actions: viewActions },
              ].filter((group) => group.actions.length > 0)}
              onClose={closeSidebar}
            />
          </div>
          <SidebarResizeHandle
            side="left"
            label={isChinese ? "调整操作栏宽度" : "Resize actions sidebar"}
            width={leftWidth}
            min={leftMin}
            max={sidebarBudget - rightWidth}
            resize={(width) => resizeLayoutSide("left", width)}
            onCommit={commitLayoutWidths}
          />
        </>
      )}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="desktop-document-area">
        <div className={showLargeFile ? "invisible flex h-full flex-col" : "flex h-full flex-col"} aria-hidden={showLargeFile}>
          {activeTab?.originNote && (
            <div
              data-testid="desktop-origin-note"
              className="flex shrink-0 items-center gap-2 border-b bg-amber-50 px-3 py-1 text-xs text-amber-900"
            >
              <Info size={13} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={activeTab.originNote}>
                {activeTab.originNote}
              </span>
              <button
                type="button"
                className="rounded px-1 leading-none text-amber-900/70 hover:bg-amber-100"
                aria-label={isChinese ? "关闭来源提示" : "Dismiss origin note"}
                onClick={() => {
                  activeTab.originNote = undefined;
                  refreshTabs();
                }}
              >
                ×
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1">
            <MainPanel textOnly={textOnly} desktopHeader={!showLargeFile ? toolbar : undefined} />
          </div>
          {(!activeTab || (!activeTab.file && !dirty && activeTab.model.getValueLength() === 0)) && (
            <div
              className={
                activeTab
                  ? "absolute top-12 left-4 z-10 rounded border bg-background p-2"
                  : "absolute inset-0 z-10 grid place-content-center bg-background"
              }
            >
              <p className="text-xs text-muted-foreground">{t.empty}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!main || busy || opening !== null}
                  onClick={() => onAction("open")}
                >
                  {t.open}
                </Button>
                <Button size="xs" variant="ghost" disabled={!activeTab || busy} onClick={() => main?.editor.focus()}>
                  {isChinese ? "粘贴或输入" : "Paste or type"}
                </Button>
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => setExamplesOpen(true)}>
                  {t.example}
                </Button>
              </div>
            </div>
          )}
        </div>
        {previews.map((item) => {
          const visible = item.preview.id === previewId;
          return (
            <div key={item.preview.id} className={visible ? "absolute inset-0" : "hidden"}>
              <LargeFilePreview document={item} isChinese={isChinese} toolbar={visible ? toolbar : undefined} />
            </div>
          );
        })}
      </div>

      {main && comparison && (
        <DocumentComparison
          id={comparison.id}
          name={comparison.file?.name ?? t.untitled}
          model={comparison.model}
          editor={main}
          isChinese={isChinese}
          peers={tabs
            .filter((tab) => tab !== comparison)
            .map((tab) => ({ id: tab.id, name: tab.file?.name ?? t.untitled, model: tab.model }))}
          session={comparison.comparison ?? { mode: "structure", reversed: false }}
          autoCompare={!!comparison.comparison?.autoCompare}
          inputLimit={() => {
            const input = comparison.comparison?.input;
            const previous = comparison.comparison?.result?.input;
            return (
              availableText() + (input?.text.length ?? 0) + (previous && previous !== input ? previous.text.length : 0)
            );
          }}
          onChange={(session) => {
            comparison.comparison = session;
          }}
          onClose={() => setComparison(null)}
        />
      )}

      {aiOpen && (
        <>
          <SidebarResizeHandle
            side="right"
            label={isChinese ? "调整 AI 助手宽度" : "Resize AI assistant"}
            width={rightWidth}
            min={rightMin}
            max={sidebarBudget - leftWidth}
            resize={(width) => resizeLayoutSide("right", width)}
            onCommit={commitLayoutWidths}
          />
          <div className="shrink-0" style={{ width: rightWidth }}>
            <AiAssistant
              isChinese={isChinese}
              sourceId={showLargeFile ? undefined : activeTab?.id}
              getContext={aiContext}
              onOpenResult={async (result) => {
                await run(async () => {
                  if (result.length > availableText()) throw new Error(t.budget);
                  await newTab(result);
                });
              }}
              onApplyResult={(result) => applyToolOutput(result)}
              onClose={closeAi}
            />
          </div>
        </>
      )}

      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setPending(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t.unsaved} {pending?.tab.file?.name ?? t.untitled}
            </DialogTitle>
            <DialogDescription>{pending?.tab.file?.mixedNewlines ? t.mixed : t.unsavedDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>
              {t.cancel}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => confirmClose(false)}>
              {t.discard}
            </Button>
            <Button disabled={busy} onClick={() => confirmClose(true)}>
              {pending?.tab.file?.mixedNewlines ? t.normalize : t.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={fileConflict !== null}
        onOpenChange={(open) => {
          if (!open) setFileConflict(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t.fileChanged} · {fileConflict?.file?.name}
            </DialogTitle>
            <DialogDescription>{t.conflictDetails}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFileConflict(null)}>
              {t.keepEditing}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (fileConflict) requestReload(fileConflict);
              }}
            >
              {t.reload}
            </Button>
            <Button
              onClick={() => {
                const tab = fileConflict;
                setFileConflict(null);
                if (tab) save("save-as", tab);
              }}
            >
              {t["save-as"]}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={reloadConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setReloadConfirm(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t.reloadConfirm} · {reloadConfirm?.file?.name}
            </DialogTitle>
            <DialogDescription>{t.reloadDetails}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReloadConfirm(null)}>
              {t.cancel}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const tab = reloadConfirm;
                setReloadConfirm(null);
                if (tab) void reload(tab);
              }}
            >
              {t.reloadDiscard}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={normalize !== null}
        onOpenChange={(open) => {
          if (!open) setNormalize(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.normalize}</DialogTitle>
            <DialogDescription>{t.mixed}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNormalize(null)}>
              {t.cancel}
            </Button>
            <Button
              onClick={() => {
                if (!normalize) return;
                const { kind, tab } = normalize;
                setNormalize(null);
                void run(async () => {
                  await writeDocument(kind, tab);
                });
              }}
            >
              {t.normalize}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={repair !== null}
        onOpenChange={(open) => {
          if (!open) closeRepair();
        }}
      >
        <DialogContent className="w-[94vw] max-w-5xl">
          <DialogHeader>
            <DialogTitle>{t.preview}</DialogTitle>
            <DialogDescription>{t.previewDescription}</DialogDescription>
          </DialogHeader>
          {repair && (
            <div className="min-w-0 overflow-hidden rounded border">
              <DiffEditor
                original={repair.before}
                modified={repair.after}
                language="json"
                height="53vh"
                onMount={(editor) => {
                  repairEditor.current = editor;
                }}
                options={{ readOnly: true, minimap: { enabled: false }, automaticLayout: true }}
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeRepair}>
              {t.cancel}
            </Button>
            <Button onClick={applyRepair}>{t.apply}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {docInfoOpen && activeTab && (
        <DesktopDocumentInfo
          open={docInfoOpen}
          isChinese={isChinese}
          info={computeDocumentInfo(activeTab.model.getValue(), {
            fileName: tabDisplayName(activeTab),
            language: activeTab.model.getLanguageId(),
          })}
          fileName={activeTab.file?.name ?? t.untitled}
          onClose={() => setDocInfoOpen(false)}
        />
      )}

      <DesktopExamplesDialog
        open={examplesOpen}
        isChinese={isChinese}
        onSelect={openExample}
        onClose={() => setExamplesOpen(false)}
      />

      <DesktopSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        isChinese={isChinese}
        onApplied={applyDesktopSettings}
      />

      <DesktopAboutDialog open={aboutOpen} isChinese={isChinese} onClose={() => setAboutOpen(false)} />

      <DesktopUrlDialog
        open={urlOpen}
        isChinese={isChinese}
        initialInput={urlInitial}
        onLoad={loadFromUrl}
        onClose={() => {
          setUrlOpen(false);
          setUrlInitial(undefined);
        }}
      />

      <DesktopCompactDialog
        open={compactOpen}
        isChinese={isChinese}
        documentText={activeTab ? activeTab.model.getValue() : ""}
        documentName={activeTab ? tabDisplayName(activeTab) : "untitled.json"}
        onApply={(text) => applyToolOutput(text)}
        onClose={() => setCompactOpen(false)}
      />

      <DesktopToolsDialog
        open={toolsOpen}
        onOpenChange={setToolsOpen}
        isChinese={isChinese}
        documentText={activeTab && !lightweight(activeTab) ? activeTab.model.getValue() : activeTab?.model.getValue() ?? ""}
        documentName={activeTab ? tabDisplayName(activeTab) : "untitled.json"}
        documentVersion={activeTab?.model.getVersionId() ?? 0}
        cursorOffset={(() => {
          const position = main?.editor.getPosition();
          return activeTab && position ? activeTab.model.getOffsetAt(position) : 0;
        })()}
        onApply={applyToolOutput}
        onOpenInView={openToolResult}
      />

      <Dialog
        open={recentOpen}
        onOpenChange={(open) => {
          if (open && settings.recentFiles) {
            setRecentFiles(draftStore.current?.listRecent() ?? []);
            setRecentOpen(true);
          } else {
            setRecentOpen(false);
          }
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{isChinese ? "最近文件" : "Recent files"}</DialogTitle>
            <DialogDescription>
              {isChinese ? "选择最近打开或保存的本地文件。" : "Reopen a local file you opened or saved recently."}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-1 overflow-y-auto py-1">
            {recentFiles.length === 0 && (
              <p className="px-1 py-6 text-center text-sm text-muted-foreground">
                {isChinese ? "暂无最近文件。" : "No recent files yet."}
              </p>
            )}
            {recentFiles.map((item) => (
              <div
                key={item.path}
                className="flex items-center gap-2 rounded border border-transparent px-2 py-1.5 hover:border-border hover:bg-muted/50"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  disabled={busy || opening !== null}
                  onClick={() => {
                    setRecentOpen(false);
                    void openFile("recent", item.path);
                  }}
                >
                  <span className="block truncate text-sm font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.path}</span>
                </button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={isChinese ? "从最近文件移除" : "Remove from recent files"}
                  onClick={() => {
                    draftStore.current?.removeRecent(item.path);
                    setRecentFiles(draftStore.current?.listRecent() ?? []);
                  }}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecentOpen(false)}>
              {isChinese ? "关闭" : "Close"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={recovery.length > 0}
        onOpenChange={(open) => {
          if (!open && !busy) setRecovery([]);
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{isChinese ? "恢复未保存的草稿" : "Recover unsaved drafts"}</DialogTitle>
            <DialogDescription>
              {isChinese
                ? "上次退出时存在未保存的修改，可恢复为文档或丢弃。"
                : "Unsaved changes from the last session are available. Restore them as documents or discard them."}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-2 overflow-y-auto py-1">
            {recovery.map((draft) => (
              <div key={draft.id} className="rounded border p-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{draft.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {draft.filePath ?? (isChinese ? "未命名草稿" : "Untitled draft")} ·{" "}
                      {new Date(draft.updatedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setViewingDraft(draft)}
                    >
                      {isChinese ? "查看" : "View"}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void saveDraftCopy(draft)}
                    >
                      {isChinese ? "另存" : "Save As"}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => discardDraft(draft)}
                    >
                      {isChinese ? "丢弃" : "Discard"}
                    </Button>
                    <Button size="xs" disabled={busy} onClick={() => setPendingRecovery(draft)}>
                      {isChinese ? "恢复" : "Restore"}
                    </Button>
                  </div>
                </div>
                {draftConflicts[draft.id] && (
                  <p className="mt-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-800" role="alert">
                    {isChinese
                      ? "磁盘文件自草稿保存后已被修改，恢复草稿可能覆盖较新的磁盘内容。"
                      : draftConflicts[draft.id]}
                  </p>
                )}
                <pre className="mt-1 max-h-16 overflow-hidden rounded bg-muted/50 p-1 text-xs whitespace-pre-wrap text-muted-foreground">
                  {draft.text.slice(0, 240)}
                </pre>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setRecovery([])}>
              {isChinese ? "稍后处理" : "Later"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingRecovery !== null} onOpenChange={(open) => !open && setPendingRecovery(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{isChinese ? "确认恢复草稿" : "Confirm draft recovery"}</DialogTitle>
            <DialogDescription>
              {isChinese
                ? `将把草稿「${pendingRecovery?.name ?? ""}」恢复为文档，原文件在保存前不会被修改。`
                : `The draft "${pendingRecovery?.name ?? ""}" will be restored as a document. The original file is unchanged until you save.`}
            </DialogDescription>
          </DialogHeader>
          {pendingRecovery && draftConflicts[pendingRecovery.id] && (
            <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-800">
              {isChinese
                ? "磁盘文件自草稿保存后已被修改，恢复后请先检查差异再保存。"
                : draftConflicts[pendingRecovery.id]}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingRecovery(null)}>
              {isChinese ? "取消" : "Cancel"}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                const draft = pendingRecovery;
                setPendingRecovery(null);
                if (draft) void run(() => restoreDraft(draft));
              }}
            >
              {isChinese ? "确认恢复" : "Restore draft"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={viewingDraft !== null} onOpenChange={(open) => !open && setViewingDraft(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{viewingDraft?.name ?? ""}</DialogTitle>
            <DialogDescription>
              {isChinese ? "恢复草稿内容（只读预览）" : "Recovery draft content (read-only preview)"}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[55vh] overflow-auto rounded border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap">
            {viewingDraft?.text ?? ""}
          </pre>
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewingDraft(null)}>
              {isChinese ? "关闭" : "Close"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
