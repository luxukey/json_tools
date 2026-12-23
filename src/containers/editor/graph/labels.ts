/** Graph workspace UI label helpers (zh/en). */
export function isZhLocale(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.language?.toLowerCase().startsWith("zh") ?? false;
}

/** Returns a localized label while keeping both languages available to callers. */
export function graphLabel(zh: string, en: string): string {
  return isZhLocale() ? zh : en;
}

/** Bilingual label used for titles, aria-labels and menu entries. */
export function bilingualLabel(zh: string, en: string): string {
  return `${zh} / ${en}`;
}

export const GRAPH_LABELS = {
  minimapShow: { zh: "显示缩略图", en: "Show minimap", title: "缩略图 / Minimap" },
  minimapHide: { zh: "隐藏缩略图", en: "Hide minimap", title: "缩略图 / Minimap" },
  focusSubgraph: { zh: "聚焦子图", en: "Focus subgraph", title: "聚焦子图 / Focus subgraph" },
  exitFocus: { zh: "退出聚焦", en: "Exit focus", title: "退出聚焦 / Exit focus" },
  openSubgraph: { zh: "在新标签打开子图", en: "Open subgraph in new tab", title: "在新标签打开子图 / Open subgraph in new tab" },
  tableNode: { zh: "表格节点", en: "Table node", title: "表格节点 / Table node" },
  tableNodeDisabled: {
    zh: "选中数组节点后可在画布内打开表格",
    en: "Select an array node to open an in-canvas table",
    title: "表格节点 / Table node",
  },
  tableReadOnly: { zh: "只读：节点不可用", en: "Read-only: node unavailable", title: "只读 / Read-only" },
  tableEmpty: { zh: "空数组", en: "Empty array", title: "空数组 / Empty array" },
  tableRows: { zh: "行", en: "rows", title: "行 / rows" },
  tableClose: { zh: "关闭表格", en: "Close table", title: "关闭表格 / Close table" },
  focusRoot: { zh: "全部", en: "All", title: "全部 / All" },
} as const;
