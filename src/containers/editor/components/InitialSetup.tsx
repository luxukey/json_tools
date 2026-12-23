import { useEffect } from "react";
import { isDesktop } from "@/lib/editor/platform";
import { setupGlobalGraphStyle } from "@/lib/graph/style";
import { setupGlobalTableStyle } from "@/lib/table/style";
import { px2num } from "@/lib/utils";
import { createDesktopWorker, DocumentWorkCancelled } from "@/lib/worker/desktopWorker";
import { type MyWorker } from "@/lib/worker/worker";
import { useConfigFromCookies } from "@/stores/hook";
import { useStatusStore } from "@/stores/statusStore";
import { getTreeState } from "@/stores/treeStore";
import { wrap } from "comlink";

const measureStr = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export default function InitialSetup() {
  useInitial();

  return (
    <div id="width-measure" className="absolute invisible">
      <div className="graph-node graph-kv">
        <div className="graph-k">
          <span>{measureStr}</span>
        </div>
        <div className="graph-v" />
      </div>
      <div className="tbl-row">
        <div className="tbl-cell border">
          <span>{measureStr}</span>
        </div>
        <div className="tbl-header" />
      </div>
    </div>
  );
}

function useInitial() {
  const cc = useConfigFromCookies();
  useEffect(() => {
    useStatusStore.setState({ _hasHydrated: true, ...cc });

    // measure graph style
    const el = document.getElementById("width-measure")!;
    const { maxWidth: maxValueWidth } = getComputedStyle(el.querySelector(".graph-v")!);

    const graphStyle = (() => {
      const span = el.querySelector(".graph-node span") as HTMLSpanElement;
      const { lineHeight } = getComputedStyle(span);
      const { borderWidth } = getComputedStyle(el);
      const { paddingLeft, paddingRight } = getComputedStyle(el.querySelector(".graph-kv")!);
      const { marginRight, maxWidth: maxKeyWidth } = getComputedStyle(el.querySelector(".graph-k")!);

      const measured = {
        fontWidth: Math.ceil(span.offsetWidth / measureStr.length),
        kvHeight: px2num(lineHeight),
        padding: px2num(paddingLeft) + px2num(paddingRight),
        borderWidth: px2num(borderWidth),
        kvGap: px2num(marginRight),
        maxKeyWidth: px2num(maxKeyWidth),
        maxValueWidth: px2num(maxValueWidth),
      };
      setupGlobalGraphStyle(measured);
      return measured;
    })();

    // measure table style
    const tableStyle = (() => {
      const span = el.querySelector(".tbl-row span") as HTMLSpanElement;
      const { height: rowHeight, paddingLeft, paddingRight } = getComputedStyle(el.querySelector(".tbl-cell")!);
      const measured = {
        fontWidth: Math.ceil(span.offsetWidth / measureStr.length),
        rowHeight: px2num(rowHeight),
        maxCellWidth: px2num(maxValueWidth),
        padding: px2num(paddingLeft) + px2num(paddingRight),
        scrollbarWidth: getScrollbarWidth(),
      };

      setupGlobalTableStyle(measured);
      return measured;
    })();

    function launch() {
      const worker = isDesktop
        ? new Worker(new URL("@/lib/worker/worker.ts", import.meta.url), { type: "module" })
        : new Worker(new URL("@/lib/worker/worker.ts", import.meta.url));
      window.rawWorker = worker;
      const api = wrap<MyWorker>(worker);
      void api.setupGlobalGraphStyle(graphStyle);
      void api.setupGlobalTableStyle(tableStyle);
      if (isDesktop) void api.clearDocumentViews(getTreeState().main.version);
      return { api, terminate: () => worker.terminate() };
    }

    // Analysis tasks share one desktop worker. Terminating it interrupts a running
    // parse/layout rather than merely ignoring the result on the UI side.
    const worker = isDesktop
      ? createDesktopWorker(launch, (desktopAnalysisPending) => useStatusStore.setState({ desktopAnalysisPending }))
      : launch();
    window.worker = worker.api;
    if ("cancel" in worker) window.cancelDesktopWorker = worker.cancel;
    const onCancelled = (event: PromiseRejectionEvent) => {
      if (event.reason instanceof DocumentWorkCancelled) event.preventDefault();
    };
    if (isDesktop) window.addEventListener("unhandledrejection", onCancelled);
    const stop = "dispose" in worker ? worker.dispose : worker.terminate;
    window.addEventListener("beforeunload", stop);
    return () => {
      window.removeEventListener("beforeunload", stop);
      if (isDesktop) window.removeEventListener("unhandledrejection", onCancelled);
      window.cancelDesktopWorker = undefined;
      stop();
    };
  }, []);
}

// Calculate the scrollbar width
function getScrollbarWidth() {
  const outer = document.createElement("div");
  outer.style.width = "100px";
  outer.style.height = "100px";
  outer.style.overflow = "scroll";
  document.body.appendChild(outer);

  const inner = document.createElement("div");
  inner.style.width = "100%";
  outer.appendChild(inner);

  const scrollbarWidth = outer.offsetWidth - inner.offsetWidth;
  document.body.removeChild(outer);
  return scrollbarWidth;
}
