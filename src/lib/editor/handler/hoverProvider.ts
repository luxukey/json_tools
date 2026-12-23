import type { EditorWrapper } from "@/lib/editor/editor";
import type { editorApi, IPosition, MonacoApi } from "@/lib/editor/types";
import { isIterable } from "@/lib/parser";
import { generatePreview, generatePreviewFromLine, type PreviewOutput } from "@/lib/preview";

/** Language ids that receive value hover previews (JSON tree + plain text token fallback). */
export const HOVER_LANGUAGE_IDS = [
  "json",
  "yaml",
  "toml",
  "csv",
  "jsonl",
  "python",
  "javascript",
  "plaintext",
] as const;

export interface HoverProviderOptions {
  /** Override the languages to register for. Defaults to HOVER_LANGUAGE_IDS. */
  languages?: readonly string[];
}

/** Minimal disposable shape compatible with Monaco's hover registration result. */
interface HoverDisposable {
  dispose(): void;
}

const activeRegistrations = new WeakMap<EditorWrapper, HoverDisposable[]>();

function toHoverContents(preview: PreviewOutput) {
  const items = Array.isArray(preview) ? preview : [preview];
  const nonEmpty = items.filter((item) => typeof item === "string" && item.length > 0);
  if (nonEmpty.length === 0) return null;
  return nonEmpty.map((value) => ({
    isTrusted: true,
    supportHtml: true,
    value,
  }));
}

export class HoverProvider {
  private editorWrapper: EditorWrapper;
  private monaco: MonacoApi["Raw"];
  private disposables: HoverDisposable[] = [];

  constructor(editorWrapper: EditorWrapper, options?: HoverProviderOptions) {
    this.editorWrapper = editorWrapper;
    this.monaco = window.monacoApi.Raw;
    this.registerHoverProvider(options);
  }

  dispose() {
    const registered = this.disposables;
    for (const disposable of this.disposables) {
      try {
        disposable.dispose();
      } catch {
        // ignore disposal errors during teardown
      }
    }
    this.disposables = [];
    if (activeRegistrations.get(this.editorWrapper) === registered) {
      activeRegistrations.delete(this.editorWrapper);
    }
  }

  private registerForLanguages(languages: readonly string[], previewProvider: (model: editorApi.ITextModel, position: IPosition) => Promise<any>) {
    const monaco = this.monaco;
    if (!monaco?.languages?.registerHoverProvider) return;
    for (const languageId of languages) {
      try {
        const disposable = monaco.languages.registerHoverProvider(languageId, {
          provideHover: previewProvider,
        });
        if (disposable) this.disposables.push(disposable);
      } catch (error) {
        // Unregistered language ids are harmless to skip.
        console.warn(`Failed to register hover provider for language "${languageId}":`, error);
      }
    }
  }

  private registerHoverProvider(options?: HoverProviderOptions) {
    // Dispose prior registrations for the same editor wrapper to stay idempotent.
    const previous = activeRegistrations.get(this.editorWrapper);
    if (previous) {
      for (const disposable of previous) {
        try {
          disposable.dispose();
        } catch {
          // ignore
        }
      }
    }

    const previewProvider = async (model: editorApi.ITextModel, position: IPosition) => {
      let r: ReturnType<EditorWrapper["getNodeAtPosition"]>;
      try {
        r = this.editorWrapper.getNodeAtPosition(position);
      } catch {
        r = undefined;
      }

      if (r?.target === "key") {
        return;
      }

      if (r) {
        const v = r.node.value;
        const rawValue = r.node.rawValue;
        if (v === undefined || rawValue === undefined || isIterable(r.node)) {
          return;
        }

        const valueInStr = typeof v === "string" ? v : rawValue;
        let htmlOrHtmls: PreviewOutput | null = null;

        try {
          // Supported HTML tags:
          // https://github.com/microsoft/monaco-editor/issues/801#issuecomment-941713491
          // https://github.com/microsoft/vscode/blob/6d2920473c6f13759c978dd89104c4270a83422d/src/vs/base/browser/markdownRenderer.ts#L292-L296
          htmlOrHtmls = await generatePreview(valueInStr, rawValue);
        } catch (error) {
          console.error("Failed to generate preview HTML:", error);
        }

        if (!htmlOrHtmls || htmlOrHtmls.length === 0) return;
        const contents = toHoverContents(htmlOrHtmls);
        if (!contents) return;
        return { contents };
      }

      // Non-JSON / invalid-JSON fallback: extract token or string literal from the current line.
      try {
        if (!model || typeof model.getLineContent !== "function") return;
        const lineText = model.getLineContent(position.lineNumber);
        const result = await generatePreviewFromLine(lineText, position.column);
        if (!result) return;
        const contents = toHoverContents(result.preview);
        if (!contents) return;
        return {
          contents,
          range: {
            startLineNumber: position.lineNumber,
            startColumn: result.token.startColumn,
            endLineNumber: position.lineNumber,
            endColumn: result.token.endColumn,
          },
        };
      } catch (error) {
        console.error("Failed to generate token preview HTML:", error);
        return;
      }
    };

    const requestedLanguages =
      options?.languages && options.languages.length > 0 ? options.languages : HOVER_LANGUAGE_IDS;
    const languages = Array.from(new Set(requestedLanguages.filter((id) => typeof id === "string" && id.length > 0)));
    this.registerForLanguages(languages.length > 0 ? languages : ["json"], previewProvider);
    activeRegistrations.set(this.editorWrapper, this.disposables);
  }
}
