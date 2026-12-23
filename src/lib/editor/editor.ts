import type { RevealTarget } from "@/lib/graph/types";
import { newRevealPosition } from "@/lib/graph/utils";
import { ParseOptions, Tree } from "@/lib/parser";
import { toastWarn } from "@/lib/utils";
import { escape } from "@/lib/worker/command/escape";
import { type ParsedTree } from "@/lib/worker/command/parse";
import { DocumentWorkCancelled } from "@/lib/worker/desktopWorker";
import { getEditorState } from "@/stores/editorStore";
import { getStatusState, type TreeEdit } from "@/stores/statusStore";
import { getTreeState } from "@/stores/treeStore";
import { sendGAEvent } from "@next/third-parties/google";
import { applyEdits, createScanner, format, visit } from "jsonc-parser";
import { debounce, type DebouncedFunc } from "lodash-es";
import { HoverProvider } from "./handler/hoverProvider";
import { InlayHintsProvider } from "./handler/inlayHintsProvider";
import { isDesktop } from "./platform";
import type { NativeFormatAdapter, NativeFormatDiagnostic, NativeFormatOperation } from "./formatAdapter";
import { editorApi, IPosition, IScrollEvent } from "./types";

export type Kind = "main" | "secondary";
type ScrollEvent = IScrollEvent & { _oldScrollTop: number; _oldScrollLeft: number };

const parseWait = 300;

export class EditorWrapper {
  editor: editorApi.IStandaloneCodeEditor;
  kind: Kind;
  // Is it scrolling?
  scrolling: number;
  tree: Tree;
  parsedVersion?: number;
  private parseRequest = 0;
  private replacingDocument = false;
  private textOnly = false;
  private formatAdapter: NativeFormatAdapter | null = null;
  private canonicalText = "";
  formatDiagnostics: NativeFormatDiagnostic[] = [];
  private delayCurrentDocument: DebouncedFunc<() => Promise<void>>;
  delayParseAndSet: DebouncedFunc<(text: string, extraOptions: ParseOptions, resetCursor: boolean) => void>;

  constructor(editor: editorApi.IStandaloneCodeEditor, kind: Kind) {
    this.editor = editor;
    this.kind = kind;
    this.scrolling = 0;
    this.tree = new Tree();
    this.delayParseAndSet = debounce(this.parseAndSet, parseWait, { trailing: true });
    this.delayCurrentDocument = debounce(async () => {
      if (this.replacingDocument || this.textOnly || this.parsedVersion === this.model()?.getVersionId()) return;
      await this.parseAndSet(this.text(), { format: false }, false, true);
    }, parseWait);
  }

  init() {
    this.listenOnChange();
    this.listenOnDidPaste();
    this.listenOnKeyDown();
    this.listenOnDropFile();
    new HoverProvider(this);
    new InlayHintsProvider(this);

    if (this.isMain()) {
      this.listenOnDidChangeCursorPosition();
    }
  }

  isMain() {
    return this.kind === "main";
  }

  model() {
    return this.editor.getModel();
  }

  text() {
    return this.editor.getValue();
  }

  get formatId() {
    return this.formatAdapter?.id ?? "json";
  }

  get formatLabel() {
    return this.formatAdapter?.label ?? "JSON";
  }

  get isNativeFormat() {
    return this.formatAdapter !== null;
  }

  private replaceModelText(text: string) {
    const model = this.model();
    if (!model) return;
    this.replacingDocument = true;
    try {
      this.editor.pushUndoStop();
      this.editor.executeEdits("document-format", [
        {
          text,
          range: model.getFullModelRange(),
          forceMoveMarkers: true,
        },
      ]);
      this.editor.pushUndoStop();
    } finally {
      this.replacingDocument = false;
    }
  }

  async switchDocument(
    model: editorApi.ITextModel | null,
    textOnly: boolean,
    adapter: NativeFormatAdapter | null = null,
  ) {
    this.delayParseAndSet.cancel();
    this.delayCurrentDocument.cancel();
    const request = ++this.parseRequest;
    if (isDesktop) window.cancelDesktopWorker?.();
    this.textOnly = textOnly;
    this.formatAdapter = textOnly ? null : adapter;
    this.formatDiagnostics = [];
    this.canonicalText = "";
    this.parsedVersion = undefined;
    this.editor.setModel(model);
    this.editor.updateOptions({
      wordWrap: textOnly ? "off" : "on",
      stickyScroll: { enabled: !textOnly },
      occurrencesHighlight: textOnly ? "off" : "singleFile",
    });
    this.tree = new Tree();
    getTreeState().setTree(this.tree, this.kind);
    getEditorState().resetHighlight();
    try {
      await this.worker().clearDocumentViews();
    } catch (error) {
      if (error instanceof DocumentWorkCancelled) return;
      throw error;
    }
    if (model && !textOnly && request === this.parseRequest) {
      return this.parseAndSet(model.getValue(), { format: false, nest: false }, false, true);
    }
  }

  async loadDocument(text: string, crlf: boolean, textOnly = false, adapter: NativeFormatAdapter | null = null) {
    this.delayParseAndSet.cancel();
    this.delayCurrentDocument.cancel();
    this.parseRequest++;
    this.replacingDocument = true;
    try {
      const model = this.model();
      if (!model) return;
      const language = textOnly ? "plaintext" : (adapter?.languageId ?? "json");
      if (this.textOnly !== textOnly || model.getLanguageId() !== language) {
        // Empty the old model before enabling tokenization again.
        model.setValue("");
        window.monacoApi.Raw.editor.setModelLanguage(model, language);
        this.editor.updateOptions({
          wordWrap: textOnly ? "off" : "on",
          stickyScroll: { enabled: !textOnly },
          occurrencesHighlight: textOnly ? "off" : "singleFile",
        });
      }
      this.textOnly = textOnly;
      this.formatAdapter = textOnly ? null : adapter;
      this.formatDiagnostics = [];
      this.canonicalText = "";
      model.setValue(text);
      model.setEOL(crlf ? 1 : 0);
    } finally {
      this.replacingDocument = false;
    }
    if (textOnly) {
      this.tree = new Tree();
      getTreeState().setTree(this.tree, this.kind);
      getEditorState().resetHighlight();
      this.revealPosition(1);
      await this.worker().clearDocumentViews();
      return;
    }
    return this.parseAndSet(this.text(), { format: false, nest: false }, true, true);
  }

  worker() {
    return window.worker;
  }

  getAnotherEditor() {
    return getEditorState().getAnotherEditor(this.kind);
  }

  isTreeValid() {
    return this.tree.valid();
  }

  // convert offset at text to {lineNumber, column}
  getPositionAt(offset: number): { lineNumber: number; column: number } {
    return this.model()?.getPositionAt(offset) ?? { lineNumber: 1, column: 1 };
  }

  range(offset: number, length: number) {
    return window.monacoApi.RangeFromPositions(this.getPositionAt(offset), this.getPositionAt(offset + length));
  }

  revealPosition(lineNumber: number, column: number = 1, focus: boolean = true) {
    if (focus) {
      this.editor.focus();
    }

    const pos = { lineNumber, column };
    this.editor.setPosition(pos);
    this.editor.revealPositionInCenter(pos);
  }

  revealOffset(offset: number) {
    const p = this.getPositionAt(offset);
    if (p) {
      this.revealPosition(p.lineNumber, p.column);
    }
  }

  setNodeSelection(nodeId: string, target: RevealTarget) {
    const node = this.tree.node(nodeId);
    if (!node) {
      return;
    }

    let offset = 0;
    let length = 0;

    if (target === "graphNode" || target === "keyValue") {
      offset = node.boundOffset;
      length = node.boundLength;
    } else if (target === "key") {
      offset = node.boundOffset;
      length = node.keyLength + 2;
    } else if (target === "value") {
      offset = node.offset;
      length = node.length;
    }

    if (this.formatAdapter) {
      const mapped = this.formatAdapter.mapCanonicalOffset?.(
        this.text(),
        this.canonicalText || this.tree.text,
        offset,
        length,
      );
      if (!mapped) return;
      offset = mapped.offset;
      length = mapped.length;
    }

    if (length === 0) {
      return;
    }

    this.revealOffset(offset + 1);
    const range = this.range(offset, length);
    this.editor.setSelection(range);
  }

  setTree({ treeObject }: ParsedTree, resetCursor: boolean = true, preserveModelText = false) {
    const tree = Tree.fromObject(treeObject);
    tree.needReset = resetCursor;
    getEditorState().resetHighlight();

    this.tree = tree;

    // replace editor text to the new tree text
    if (!preserveModelText && (!isDesktop || this.text() !== tree.text)) {
      if (isDesktop) this.editor.pushUndoStop();
      this.editor.executeEdits(null, [
        {
          text: tree.text,
          range: this.model()?.getFullModelRange() ?? {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: Infinity,
            endColumn: Infinity,
          },
        },
      ]);
      this.editor.pushUndoStop();
    }

    this.parsedVersion = this.model()?.getVersionId();
    getTreeState().setTree(tree, this.kind);

    if (resetCursor) {
      this.revealPosition(1, 1);
      getStatusState().setRevealPosition(newRevealPosition(tree.version ?? 0));
    }

    if (!isDesktop) console.l("set tree:", tree);
    return tree;
  }

  /**
   * Applies a batch of structured tree edits, typically originating from UI components like the graph view,
   * to the Monaco editor. This function serves as a specialized bridge, translating high-level, intent-based
   * edit requests into precise, low-level text manipulations.
   */
  applyTreeEdits(treeEdits: Array<TreeEdit>) {
    const native = this.formatAdapter;
    if (isDesktop && native) {
      if (this.parsedVersion !== this.model()?.getVersionId() || !this.tree.valid()) {
        return;
      }
    } else if (isDesktop && this.tree.text !== this.text()) {
      return;
    }
    if (isDesktop && hasDuplicateKeys(this.tree.text)) {
      toastWarn(native ? "Resolve duplicate keys in the source editor first." : "Edit duplicate keys in the text editor.");
      return;
    }
    // Keep the last value for each treeNodeId in edits
    const uniqueEdits: Array<TreeEdit> = [];
    const idMap = new Map<string, number>();
    treeEdits.forEach((edit, index) => idMap.set(edit.treeNodeId, index));
    idMap.forEach((index) => uniqueEdits.push(treeEdits[index]));

    treeEdits = uniqueEdits.filter((edit) => edit.version === this.tree.version);

    const nodes = treeEdits
      .map((edit) => ({
        ...this.tree.node(edit.treeNodeId),
        newValue: edit.value,
        editTarget: edit.target,
      }))
      .filter((node) => node);
    if (nodes.length === 0) {
      return;
    }

    const prepared = nodes.map(({ editTarget, newValue, ...nd }) => {
      let needQuotationMarks = false;
      try {
        JSON.parse(newValue);
        needQuotationMarks = false;
      } catch {
        needQuotationMarks = true;
      }
      needQuotationMarks = needQuotationMarks || editTarget === "key";
      needQuotationMarks = needQuotationMarks && !(newValue.startsWith('"') && newValue.endsWith('"'));

      let text = newValue;
      if (needQuotationMarks) {
        text = `"${escape(newValue)}"`;
      }

      const start = editTarget === "key" ? nd.boundOffset : nd.offset;
      const length = editTarget === "key" ? nd.keyLength + 2 : nd.length;
      return { ...nd, editTarget, text, start, length };
    });

    if (isDesktop && native) {
      const canonicalEdits = [...prepared].sort((a, b) => b.start - a.start);
      let canonical = this.canonicalText || this.tree.text;
      for (const item of canonicalEdits) {
        canonical = canonical.slice(0, item.start) + item.text + canonical.slice(item.start + item.length);
      }
      const converted = native.fromCanonical(canonical, this.text());
      if (converted === null) {
        toastWarn("Unable to apply this change in the current document format.");
        return;
      }
      console.l("edit nodes (native): ", treeEdits, nodes);
      this.replaceModelText(converted);
      return;
    }

    const edits = prepared.map(({ text, start, length }) => ({
      text,
      // Keys include double quotes, so the length needs +2
      range: this.range(start, length),
    }));

    console.l("edit nodes: ", treeEdits, nodes, edits);
    this.editor.executeEdits(null, edits);
    this.editor.pushUndoStop();
  }

  async parseAndSet(
    text: string,
    extraParseOptions?: ParseOptions,
    resetCursor: boolean = true,
    fromCurrentModel = false,
  ): Promise<{ set: boolean; parse: boolean }> {
    if (this.textOnly) return { set: false, parse: false };
    const options = {
      ...getStatusState().parseOptions,
      ...extraParseOptions,
      kind: this.kind,
    };

    const request = ++this.parseRequest;
    const version = this.model()?.getVersionId();
    const native = isDesktop ? this.formatAdapter : null;
    if (native) {
      const eol = this.model()?.getEOL() ?? "\n";
      let source = text;
      let operation: NativeFormatOperation | undefined;
      if (options.sort) operation = options.sort === "asc" ? "sortAsc" : "sortDesc";
      else if (options.format) operation = options.format === "minify" ? "minify" : "format";

      let transformed = false;
      if (operation) {
        const output = native.transform(source, operation, {
          tabWidth: getStatusState().formatTabWidth,
          eol,
        });
        if (output === null) return { set: false, parse: false };
        source = output;
        transformed = true;
      }

      const conversion = native.toCanonical(source);
      if (!conversion.canonical) {
        if (!transformed && request === this.parseRequest && version === this.model()?.getVersionId()) {
          this.formatDiagnostics = conversion.diagnostics;
          this.canonicalText = "";
          this.parsedVersion = version;
          this.tree = new Tree();
          getTreeState().setTree(this.tree, this.kind);
          getEditorState().resetHighlight();
          try {
            await this.worker().clearDocumentViews();
          } catch (error) {
            if (!(error instanceof DocumentWorkCancelled)) throw error;
          }
        }
        return { set: false, parse: false };
      }

      if (transformed) {
        if (request !== this.parseRequest || version !== this.model()?.getVersionId()) {
          return { set: false, parse: false };
        }
        this.replaceModelText(source);
      }

      const expectedVersion = this.model()?.getVersionId();
      reportTextSize(source.length);
      let parsedTree: ParsedTree;
      try {
        parsedTree = await this.worker().parseAndFormat(conversion.canonical, {
          ...options,
          format: false,
          sort: undefined,
          nest: false,
          kind: this.kind,
        });
      } catch (error) {
        if (error instanceof DocumentWorkCancelled) return { set: false, parse: false };
        throw error;
      }
      if (request !== this.parseRequest || expectedVersion !== this.model()?.getVersionId()) {
        return { set: false, parse: false };
      }
      this.canonicalText = conversion.canonical;
      this.formatDiagnostics = conversion.diagnostics;
      const tree = this.setTree(parsedTree, resetCursor, true);
      return { set: true, parse: tree.valid() };
    }

    // Monaco model snapshots already use the active EOL and plain parsing preserves their text.
    const preserveModelText = isDesktop && fromCurrentModel && !options.sort && !options.format;
    if (isDesktop) {
      options.nest = false;
      if (options.sort || options.format) {
        try {
          JSON.parse(text);
        } catch {
          return { set: false, parse: false };
        }
        if (options.sort) {
          if (hasDuplicateKeys(text)) {
            toastWarn("Fix duplicate keys before sorting.");
            return { set: false, parse: false };
          }
          options.format = true;
        } else {
          text =
            options.format === "minify"
              ? minifyTokens(text)
              : applyEdits(
                  text,
                  format(text, undefined, {
                    insertSpaces: true,
                    tabSize: getStatusState().formatTabWidth,
                    eol: this.model()?.getEOL(),
                  }),
                );
          options.format = false;
        }
      }
      if (!preserveModelText) {
        const eol = this.model()?.getEOL() ?? "\n";
        text = text.replace(/\r\n|\r|\n/g, eol);
      }
    }
    reportTextSize(text.length);
    let parsedTree: ParsedTree;
    try {
      parsedTree = await this.worker().parseAndFormat(text, options);
    } catch (error) {
      if (error instanceof DocumentWorkCancelled) return { set: false, parse: false };
      throw error;
    }
    if (isDesktop && (request !== this.parseRequest || version !== this.model()?.getVersionId())) {
      return { set: false, parse: false };
    }
    if (isDesktop && options.sort && this.model()?.getEOL() === "\r\n") {
      // Reparse sorted CRLF text so the worker and Monaco use the same offsets.
      return this.parseAndSet(parsedTree.treeObject.text, { format: false, sort: undefined }, resetCursor);
    }
    const tree = this.setTree(parsedTree, resetCursor, preserveModelText);
    this.canonicalText = tree.text;
    this.formatDiagnostics = [];
    return { set: true, parse: tree.valid() };
  }

  listenOnChange() {
    this.editor.onDidChangeModelContent(async (ev) => {
      if (this.replacingDocument || this.textOnly) {
        return;
      }
      if (isDesktop) {
        // Snapshot the model once after a typing burst, instead of once per keystroke.
        await this.delayCurrentDocument();
        return;
      }
      const prevText = this.tree.text;
      const text = this.text();

      if (text !== prevText) {
        console.l("onChange:", ev.versionId);
        this.delayParseAndSet.cancel();
        await this.delayParseAndSet(text, { format: false }, false);
      } else {
        console.l("skip onChange:", ev.versionId);
      }
    });
  }

  listenOnDidPaste() {
    this.editor.onDidPaste(async (ev) => {
      if (isDesktop || this.textOnly) return;
      const model = this.model();
      const text = this.text();
      const versionId = model?.getVersionId();

      // if all text is replaced by pasted text
      if (model && text.length > 0 && ev.range.equalsRange(model.getFullModelRange())) {
        console.l("onDidPaste:", versionId, text.length, text.slice(0, 20));
        // for avoid triggering onChange
        this.tree.text = text;
        // sometimes onChange will triggered before onDidPaste, so we need to cancel it
        this.delayParseAndSet.cancel();
        await this.parseAndSet(text);
      } else {
        console.l("skip onDidPaste:", versionId, text.length, text.slice(0, 20));
      }
    });
  }

  // Listen for cursor change events. Displays the json path of the cursor position.
  listenOnDidChangeCursorPosition() {
    const onDidChangeCursorPosition = debounce(
      (e) => {
        const model = this.model();
        const selection = this.editor.getSelection();
        const selectionLength = model && selection ? model.getValueLengthInRange(selection) : 0;
        const { lineNumber, column } = e.position;
        getStatusState().setCursorPosition(lineNumber, column, selectionLength);
        const r = this.getNodeAtPosition(e.position);

        if (!r?.node) {
          return;
        }

        if (e.source == "mouse") {
          getStatusState().setRevealPosition({
            treeNodeId: r.node.id,
            target: r.target,
            from: "editor",
          });
        }
      },
      200,
      { trailing: true },
    );

    this.editor.onDidChangeCursorPosition(onDidChangeCursorPosition);
  }

  getNodeAtPosition(pos: IPosition) {
    const model = this.model();

    if (!(model && this.tree.valid())) {
      return undefined;
    }

    const text = this.text();
    // Get the offset of the current cursor in the entire document.
    let offset = model.getOffsetAt(pos);
    if (this.formatAdapter?.mapSourceOffset && this.canonicalText) {
      const mapped = this.formatAdapter.mapSourceOffset(text, this.canonicalText, offset);
      if (!mapped) return undefined;
      return this.tree.findNodeAtOffset(mapped.offset);
    }
    if (this.formatAdapter) return undefined;
    if (text[offset] === "\n" && text[offset - 1] === ",") {
      offset--;
    }

    return this.tree.findNodeAtOffset(offset);
  }

  // Register a drag event handler to support dragging files to the editor.
  listenOnDropFile() {
    if (isDesktop) {
      return;
    }
    this.editor.getDomNode()?.addEventListener("drop", (e: DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];

      if (file) {
        // Read the content of the dragged file and set it as the content of the editor.
        const reader = new FileReader();
        reader.onload = (event) => {
          const text = event.target?.result;
          typeof text === "string" && this.parseAndSet(text);
        };
        reader.readAsText(file);
      }
    });
  }

  listenOnKeyDown() {
    this.editor.onKeyDown((e) => {
      if (this.textOnly) return;
      if (e.keyCode === window.monacoApi.KeyCode.KeyK && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (isDesktop) window.dispatchEvent(new Event("json4u-command-search"));
        else window.searchComponents?.["cmd-search-input"]?.focus();
      } else if (!isDesktop && e.keyCode === window.monacoApi.KeyCode.Enter && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        getEditorState().runCommand("swapLeftRight");
      }
    });
  }

  // Listen for scroll events to achieve synchronous scrolling.
  listenOnScroll() {
    this.editor.onDidScrollChange((e) => {
      this.scrolling = Math.min(this.scrolling + 1, 1);
      if (this.scrollable()) {
        this.getAnotherEditor()?.scrollTo(e as ScrollEvent);
      }
    });
  }

  scrollTo(e: ScrollEvent) {
    if (e.scrollTopChanged || e.scrollLeftChanged) {
      // prevent next scroll
      this.scrolling = -1;
      const top = this.editor.getScrollTop();
      const left = this.editor.getScrollLeft();
      const absoluteTop = top + e.scrollTop - e._oldScrollTop;
      const absoluteLeft = left + e.scrollLeft - e._oldScrollLeft;
      this.editor.setScrollTop(absoluteTop);
      this.editor.setScrollLeft(absoluteLeft);
    }
  }

  scrollable() {
    return this.scrolling && getStatusState().enableSyncScroll;
  }
}

function minifyTokens(text: string) {
  const scanner = createScanner(text, true);
  const tokens: string[] = [];
  scanner.scan();
  while (scanner.getTokenLength() > 0) {
    const offset = scanner.getTokenOffset();
    tokens.push(text.slice(offset, offset + scanner.getTokenLength()));
    scanner.scan();
  }
  return tokens.join("");
}

function hasDuplicateKeys(text: string) {
  const objects: Set<string>[] = [];
  let duplicate = false;
  visit(text, {
    onObjectBegin: () => {
      objects.push(new Set<string>());
    },
    onObjectProperty: (name) => {
      const keys = objects.at(-1)!;
      duplicate ||= keys.has(name);
      keys.add(name);
    },
    onObjectEnd: () => {
      objects.pop();
    },
  });
  return duplicate;
}

function reportTextSize(size: number) {
  let kind = "";

  if (size <= 10 * 1024) {
    kind = "(0, 10kb]";
  } else if (size <= 100 * 1024) {
    kind = "(10kb, 100kb]";
  } else if (size <= 500 * 1024) {
    kind = "(100kb, 500kb]";
  } else {
    kind = "(500kb, +∞)";
  }

  sendGAEvent("event", "text_size", { kind });
}
