const analysisMethods = new Set([
  "parseAndFormat",
  "createGraph",
  "createTable",
  "searchInView",
  "compareDocuments",
  "compareTree",
  "compareText",
  "jsonPath",
]);

export class DocumentWorkCancelled extends Error {
  constructor() {
    super("Document work was cancelled.");
    this.name = "DocumentWorkCancelled";
  }
}

interface Endpoint<T> {
  api: T;
  terminate: () => void;
}

interface Session<T> extends Endpoint<T> {
  abort: Set<() => void>;
  analysis: number;
}

export function createDesktopWorker<T extends object>(
  launch: () => Endpoint<T>,
  onAnalysisChange: (busy: boolean) => void,
) {
  function create(): Session<T> {
    return { ...launch(), abort: new Set(), analysis: 0 };
  }

  let session: Session<T> | undefined = create();
  const api = new Proxy({} as T, {
    get(_target, key) {
      if (typeof key !== "string" || key === "then") return undefined;
      return (...args: unknown[]) => {
        const current = session;
        if (!current) return Promise.reject(new DocumentWorkCancelled());
        const runsAnalysis = analysisMethods.has(key);
        const invoke = (current.api as Record<string, (...input: unknown[]) => unknown>)[key];
        return new Promise<unknown>((resolve, reject) => {
          const abort = () => reject(new DocumentWorkCancelled());
          current.abort.add(abort);
          if (runsAnalysis && current.analysis++ === 0) onAnalysisChange(true);

          const done = () => {
            if (!current.abort.delete(abort)) return;
            if (runsAnalysis && --current.analysis === 0 && session === current) onAnalysisChange(false);
          };

          // Invoke immediately, so clear/reset and analysis requests keep their submission order.
          try {
            Promise.resolve(invoke(...args)).then(
              (result) => {
                done();
                resolve(result);
              },
              (error) => {
                done();
                reject(error);
              },
            );
          } catch (error) {
            done();
            reject(error);
          }
        });
      };
    },
  });

  function stop() {
    const previous = session;
    if (!previous) return;
    session = undefined;
    previous.terminate();
    previous.abort.forEach((abort) => abort());
    previous.abort.clear();
    if (previous.analysis) onAnalysisChange(false);
  }

  return {
    api,
    cancel() {
      if (!session?.analysis) return false;
      stop();
      session = create();
      return true;
    },
    dispose: stop,
  };
}
