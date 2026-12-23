/**
 * Incremental streaming JSON / JSONL structure parser.
 *
 * Pure TypeScript, no dependencies. Arbitrary chunk boundaries are supported
 * (including inside strings, escape sequences, unicode code points and numbers).
 * Memory is bounded by `maxNodes`: only a small structural summary tree is kept
 * (objects: first N keys, arrays: first K + last K sampled items).
 */

export type StructureMode = "json" | "jsonl" | "auto";
export type EffectiveStructureMode = "json" | "jsonl";
export type StructureNodeKind = "object" | "array" | "string" | "number" | "boolean" | "null" | "unknown";

export interface StreamingStructureOptions {
  /** Input mode. Default "auto" (buffers the first line to tell JSON from JSONL). */
  mode?: StructureMode;
  /** Maximum stored tree depth. Root is depth 0. Default 3. */
  maxDepth?: number;
  /** Maximum stored tree nodes (root included). Default 2000. */
  maxNodes?: number;
  /** First N object keys kept per object. Default 16. */
  maxObjectKeys?: number;
  /** First K array items kept per array. Default 4. */
  maxArrayHead?: number;
  /** Last K array items kept per array. Default 4. */
  maxArrayTail?: number;
  /** Max characters kept for scalar previews. Default 80. */
  maxScalarPreview?: number;
  /** Max characters kept for decoded object keys. Default 128. */
  maxKeyLength?: number;
  /** Tail of raw consumed text kept for display. Default 160. */
  sampleTailSize?: number;
  /** Optional expected byte size for `snapshot.progress`. */
  expectedBytes?: number;
  /** Auto mode lookahead limit while deciding between JSON and JSONL. Default 4096. */
  autoDetectLimit?: number;
  /** JSONL: max record summaries kept. Default 200. */
  jsonlMaxRecords?: number;
  /** JSONL: max characters buffered for a single line. Default 1_000_000. */
  jsonlMaxLineChars?: number;
}

export interface StreamingStructureError {
  message: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column (UTF-16 code units). */
  column: number;
  /** 0-based UTF-16 char offset. */
  offset: number;
  /** True in JSON mode (parse halted). False for recoverable JSONL line errors. */
  fatal: boolean;
}

export interface StructureNode {
  id: string;
  /** Object key, null for the root and array elements. */
  key: string | null;
  /** Array index, null for objects, root and object values. */
  index: number | null;
  kind: StructureNodeKind;
  /** Root is depth 0. */
  depth: number;
  /** Exact 0-based UTF-16 char offset of the value start. */
  charOffset: number;
  /** Approximate UTF-8 byte offset of the value start. */
  byteOffset: number;
  /** Total direct children (array items / object keys), even if not all stored. */
  childCount: number;
  /** Sampled children (objects: first N keys; arrays: head + tail samples). */
  children: StructureNode[];
  /** childCount minus the number of children represented in `children`. */
  omittedChildren: number;
  /** Index in `children` before which omitted children are located (gap). */
  omittedAfter: number;
  /** True when omittedChildren > 0. */
  sampled: boolean;
  valuePreview?: string;
}

export interface StructureStats {
  /** Total values seen, including root, containers and scalars. */
  nodes: number;
  objects: number;
  arrays: number;
  strings: number;
  numbers: number;
  booleans: number;
  nulls: number;
  /** Total object keys seen. */
  keys: number;
  /** Deepest value depth; root is depth 0. */
  maxDepth: number;
  /** Stored tree nodes (bounded by maxNodes); in JSONL mode, stored record summaries. */
  storedNodes: number;
}

export interface JsonlRecordSummary {
  /** 1-based physical line number. */
  line: number;
  kind: StructureNodeKind;
  preview: string;
  charOffset: number;
  byteOffset: number;
  nodeCount: number;
  keys: number;
  maxDepth: number;
}

export interface JsonlSummary {
  records: JsonlRecordSummary[];
  totalRecords: number;
  invalidLines: number;
  truncated: boolean;
}

export interface StreamingStructureSnapshot {
  version: number;
  mode: EffectiveStructureMode;
  requestedMode: StructureMode;
  bytesConsumed: number;
  charsConsumed: number;
  /** 1-based line count (0 before any character is consumed). */
  lines: number;
  progress?: number;
  done: boolean;
  root: StructureNode | null;
  stats: StructureStats;
  error: StreamingStructureError | null;
  sampleTail: string;
  truncated: boolean;
  jsonl: JsonlSummary | null;
}

export interface StructureChildrenSummary {
  nodeId: string;
  total: number;
  stored: number;
  omitted: number;
  omittedAfter: number;
  kinds: Partial<Record<StructureNodeKind, number>>;
}

export interface StreamingStructureParser {
  push(chunk: string): void;
  finish(): StreamingStructureSnapshot;
  snapshot(): StreamingStructureSnapshot;
  getNode(id: string): StructureNode | undefined;
  dispose(): void;
}

export function findStructureNode(root: StructureNode | null, id: string): StructureNode | undefined {
  if (!root) return undefined;
  const stack: StructureNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as StructureNode;
    if (node.id === id) return node;
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]);
  }
  return undefined;
}

export function summarizeStructureChildren(node: StructureNode): StructureChildrenSummary {
  const kinds: Partial<Record<StructureNodeKind, number>> = {};
  for (const child of node.children) kinds[child.kind] = (kinds[child.kind] ?? 0) + 1;
  return {
    nodeId: node.id,
    total: node.childCount,
    stored: node.children.length,
    omitted: node.omittedChildren,
    omittedAfter: node.omittedAfter,
    kinds,
  };
}

export function getStructureChildren(node: StructureNode): StructureNode[] {
  return node.children;
}

/* -------------------------------------------------------------------------- */
/* Internals                                                                  */
/* -------------------------------------------------------------------------- */

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isWhitespaceCode(c: number): boolean {
  return c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
}

function utf8Length(text: string, start = 0, end = text.length): number {
  let bytes = 0;
  for (let i = start; i < end; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < end) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function describeCode(c: number): string {
  if (c >= 0x20 && c <= 0x7e) return `'${String.fromCharCode(c)}'`;
  return `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function objectChildId(parentId: string, key: string): string {
  if (IDENTIFIER_KEY.test(key)) return `${parentId}.${key}`;
  return `${parentId}[${JSON.stringify(key)}]`;
}

function truncatePreview(text: string, limit: number): string {
  if (limit <= 0) return "";
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

interface MutableNode {
  id: string;
  key: string | null;
  index: number | null;
  kind: StructureNodeKind;
  depth: number;
  charOffset: number;
  byteOffset: number;
  childCount: number;
  children: MutableNode[];
  tail: (MutableNode | undefined)[] | null;
  tailCursor: number;
  valuePreview: string;
  parent: MutableNode | null;
  dirty: boolean;
  cached: StructureNode | null;
}

function subtreeSize(node: MutableNode): number {
  let total = 1;
  for (const child of node.children) total += subtreeSize(child);
  if (node.tail) {
    for (const tailChild of node.tail) if (tailChild) total += subtreeSize(tailChild);
  }
  return total;
}

function buildNodeSnapshot(node: MutableNode): StructureNode {
  if (!node.dirty && node.cached) return node.cached;
  const childSnaps: StructureNode[] = [];
  for (const child of node.children) childSnaps.push(buildNodeSnapshot(child));
  if (node.tail) {
    const tail = node.tail.filter((entry): entry is MutableNode => Boolean(entry));
    tail.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const child of tail) childSnaps.push(buildNodeSnapshot(child));
  }
  const omitted = Math.max(0, node.childCount - childSnaps.length);
  let omittedAfter = childSnaps.length;
  if (omitted > 0) {
    // Arrays keep head samples first and tail samples last: the gap sits after the head.
    omittedAfter = node.kind === "array" ? Math.min(node.children.length, childSnaps.length) : childSnaps.length;
  }
  const snapshot: StructureNode = {
    id: node.id,
    key: node.key,
    index: node.index,
    kind: node.kind,
    depth: node.depth,
    charOffset: node.charOffset,
    byteOffset: node.byteOffset,
    childCount: node.childCount,
    children: Object.freeze(childSnaps) as StructureNode[],
    omittedChildren: omitted,
    omittedAfter,
    sampled: omitted > 0,
    valuePreview: node.valuePreview || undefined,
  };
  const frozen = Object.freeze(snapshot);
  node.cached = frozen;
  node.dirty = false;
  return frozen;
}

/* -------------------------------------------------------------------------- */
/* JSON engine                                                                */
/* -------------------------------------------------------------------------- */

const S_ROOT = 0;
const S_ARR_FIRST = 1;
const S_ARR_AFTER = 2;
const S_ARR_COMMA = 3;
const S_OBJ_FIRST = 4;
const S_OBJ_KEY = 5;
const S_OBJ_COLON = 6;
const S_OBJ_VALUE = 7;
const S_OBJ_AFTER = 8;
const S_DONE = 9;
const S_ERROR = 10;

const L_IDLE = 0;
const L_STRING = 1;
const L_ESCAPE = 2;
const L_UNICODE = 3;
const L_NUMBER = 4;
const L_LITERAL = 5;

const ROLE_VALUE = 0;
const ROLE_KEY = 1;

const NUM_SIGN = 0;
const NUM_ZERO = 1;
const NUM_INT = 2;
const NUM_DOT = 3;
const NUM_FRAC = 4;
const NUM_EXP_START = 5;
const NUM_EXP_SIGN = 6;
const NUM_EXP_DIGITS = 7;

interface JsonFrame {
  kind: "object" | "array";
  depth: number;
  node: MutableNode | null;
  childCount: number;
  pendingKey: string | null;
  pendingKeyOrdinal: number;
  seenKeys: Set<string> | null;
}

interface JsonBounds {
  maxDepth: number;
  maxNodes: number;
  maxObjectKeys: number;
  maxArrayHead: number;
  maxArrayTail: number;
  maxScalarPreview: number;
  maxKeyLength: number;
}

interface EngineError {
  message: string;
  /** Absolute char offset in the document. */
  charOffset: number;
}

class JsonStructureEngine {
  readonly bounds: JsonBounds;
  state = S_ROOT;
  lex = L_IDLE;
  root: MutableNode | null = null;
  storedNodeCount = 0;
  truncated = false;
  error: EngineError | null = null;
  failed = false;
  finished = false;

  statNodes = 0;
  statObjects = 0;
  statArrays = 0;
  statStrings = 0;
  statNumbers = 0;
  statBooleans = 0;
  statNulls = 0;
  statKeys = 0;
  statMaxDepth = 0;

  private frames: JsonFrame[] = [];

  private stringRole = ROLE_VALUE;
  private strBuf = "";
  private strLen = 0;
  private strLimit = 0;
  private strTruncated = false;
  private stringNode: MutableNode | null = null;

  private escapeUnicode = false;
  private unicodeValue = 0;
  private unicodeDigits = 0;

  private numState = NUM_INT;
  private numBuf = "";
  private numLen = 0;
  private numTruncated = false;
  private numNode: MutableNode | null = null;

  private literalTarget = "";
  private literalIndex = 0;
  private literalNode: MutableNode | null = null;

  // Current feed context.
  private chunk = "";
  private charBase = 0;
  private byteBase = 0;
  private byteCursorIndex = 0;
  private byteCursorBytes = 0;

  constructor(bounds: JsonBounds) {
    this.bounds = bounds;
  }

  private newMutable(
    id: string,
    key: string | null,
    index: number | null,
    kind: StructureNodeKind,
    depth: number,
    charOffset: number,
    byteOffset: number,
    parent: MutableNode | null,
  ): MutableNode {
    return {
      id,
      key,
      index,
      kind,
      depth,
      charOffset,
      byteOffset,
      childCount: 0,
      children: [],
      tail: null,
      tailCursor: 0,
      valuePreview: "",
      parent,
      dirty: true,
      cached: null,
    };
  }

  private markDirty(node: MutableNode | null): void {
    let current = node;
    while (current) {
      current.dirty = true;
      current = current.parent;
    }
  }

  private fail(message: string, absoluteOffset: number): void {
    if (this.failed) return;
    this.failed = true;
    this.state = S_ERROR;
    this.lex = L_IDLE;
    this.error = { message, charOffset: absoluteOffset };
  }

  private bumpFrame(frame: JsonFrame): void {
    frame.childCount += 1;
    if (frame.node) {
      frame.node.childCount = frame.childCount;
      this.markDirty(frame.node);
    }
  }

  private advanceByteCursor(target: number): number {
    let i = this.byteCursorIndex;
    let bytes = this.byteCursorBytes;
    const chunk = this.chunk;
    while (i < target) {
      const c = chunk.charCodeAt(i);
      if (c < 0x80) {
        bytes += 1;
      } else if (c < 0x800) {
        bytes += 2;
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < target) {
        const d = chunk.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
      i += 1;
    }
    this.byteCursorIndex = target;
    this.byteCursorBytes = bytes;
    return bytes;
  }

  private startValue(c: number, localIndex: number): boolean {
    let kind: StructureNodeKind;
    if (c === 123) kind = "object";
    else if (c === 91) kind = "array";
    else if (c === 34) kind = "string";
    else if (c === 45 || (c >= 48 && c <= 57)) kind = "number";
    else if (c === 116 || c === 102) kind = "boolean";
    else if (c === 110) kind = "null";
    else {
      this.fail(`Unexpected token ${describeCode(c)} in JSON`, this.charBase + localIndex);
      return false;
    }

    const depth = this.frames.length;
    this.statNodes += 1;
    if (depth > this.statMaxDepth) this.statMaxDepth = depth;
    if (kind === "object") this.statObjects += 1;
    else if (kind === "array") this.statArrays += 1;
    else if (kind === "string") this.statStrings += 1;
    else if (kind === "number") this.statNumbers += 1;
    else if (kind === "boolean") this.statBooleans += 1;
    else if (kind === "null") this.statNulls += 1;

    const parentFrame = depth > 0 ? this.frames[depth - 1] : null;
    let arrayIndex = -1;
    if (parentFrame && parentFrame.kind === "array") {
      arrayIndex = parentFrame.childCount;
      this.bumpFrame(parentFrame);
    }

    const charOffset = this.charBase + localIndex;
    const byteOffset = this.byteBase + this.advanceByteCursor(localIndex);
    let node: MutableNode | null = null;

    if (depth === 0) {
      node = this.newMutable("$", null, null, kind, 0, charOffset, byteOffset, null);
      this.root = node;
      this.storedNodeCount += 1;
    } else if (parentFrame) {
      const parentNode = parentFrame.node;
      if (depth > this.bounds.maxDepth) {
        this.truncated = true;
      } else if (!parentNode) {
        this.truncated = true;
      } else if (parentFrame.kind === "object") {
        const key = parentFrame.pendingKey ?? "";
        const ordinal = parentFrame.pendingKeyOrdinal;
        const duplicate = parentFrame.seenKeys?.has(key) ?? false;
        if (ordinal >= this.bounds.maxObjectKeys) {
          this.truncated = true;
        } else if (!duplicate) {
          if (this.storedNodeCount >= this.bounds.maxNodes) {
            this.truncated = true;
          } else {
            parentFrame.seenKeys?.add(key);
            node = this.newMutable(
              objectChildId(parentNode.id, key),
              key,
              null,
              kind,
              depth,
              charOffset,
              byteOffset,
              parentNode,
            );
            parentNode.children.push(node);
            this.markDirty(parentNode);
            this.storedNodeCount += 1;
          }
        }
      } else if (arrayIndex < this.bounds.maxArrayHead) {
        if (this.storedNodeCount >= this.bounds.maxNodes) {
          this.truncated = true;
        } else {
          node = this.newMutable(
            `${parentNode.id}[${arrayIndex}]`,
            null,
            arrayIndex,
            kind,
            depth,
            charOffset,
            byteOffset,
            parentNode,
          );
          parentNode.children.push(node);
          this.markDirty(parentNode);
          this.storedNodeCount += 1;
        }
      } else if (this.bounds.maxArrayTail > 0) {
        if (this.storedNodeCount >= this.bounds.maxNodes) {
          this.truncated = true;
        } else {
          const tailSize = this.bounds.maxArrayTail;
          if (!parentNode.tail) parentNode.tail = new Array<MutableNode | undefined>(tailSize);
          const slot = parentNode.tailCursor % tailSize;
          parentNode.tailCursor += 1;
          const evicted = parentNode.tail[slot];
          if (evicted) this.storedNodeCount -= subtreeSize(evicted);
          node = this.newMutable(
            `${parentNode.id}[${arrayIndex}]`,
            null,
            arrayIndex,
            kind,
            depth,
            charOffset,
            byteOffset,
            parentNode,
          );
          parentNode.tail[slot] = node;
          this.markDirty(parentNode);
          this.storedNodeCount += 1;
        }
      } else {
        this.truncated = true;
      }
    }

    if (kind === "object" || kind === "array") {
      const frame: JsonFrame = {
        kind,
        depth,
        node,
        childCount: 0,
        pendingKey: null,
        pendingKeyOrdinal: 0,
        seenKeys: node && kind === "object" ? new Set<string>() : null,
      };
      this.frames.push(frame);
      this.state = kind === "object" ? S_OBJ_FIRST : S_ARR_FIRST;
      this.lex = L_IDLE;
      return true;
    }

    if (kind === "string") {
      this.lex = L_STRING;
      this.stringRole = ROLE_VALUE;
      this.strBuf = "";
      this.strLen = 0;
      this.strTruncated = false;
      this.strLimit = this.bounds.maxScalarPreview;
      this.stringNode = node;
      return true;
    }

    if (kind === "number") {
      this.lex = L_NUMBER;
      this.numNode = node;
      this.numBuf = "";
      this.numLen = 0;
      this.numTruncated = false;
      this.appendNumChar(this.chunk[localIndex]);
      if (c === 45) this.numState = NUM_SIGN;
      else if (c === 48) this.numState = NUM_ZERO;
      else this.numState = NUM_INT;
      return true;
    }

    this.lex = L_LITERAL;
    this.literalTarget = c === 116 ? "true" : c === 102 ? "false" : "null";
    this.literalIndex = 1;
    this.literalNode = node;
    return true;
  }

  private appendStringSlice(text: string, start: number, end: number): void {
    if (end <= start) return;
    const limit = this.strLimit;
    let take = 0;
    if (this.strLen < limit) {
      take = Math.min(end - start, limit - this.strLen);
      this.strBuf += text.slice(start, start + take);
      this.strLen += take;
    }
    if (take < end - start) this.strTruncated = true;
  }

  private appendStringChar(ch: string): void {
    if (this.strLen < this.strLimit) {
      this.strBuf += ch;
      this.strLen += 1;
    } else {
      this.strTruncated = true;
    }
  }

  private appendStringCode(code: number): void {
    const ch = String.fromCharCode(code);
    if (this.strLen + 1 <= this.strLimit) {
      this.strBuf += ch;
      this.strLen += 1;
    } else {
      this.strTruncated = true;
    }
  }

  private appendNumChar(ch: string): void {
    const limit = 64;
    if (this.numLen < limit) {
      this.numBuf += ch;
      this.numLen += 1;
    } else {
      this.numTruncated = true;
    }
  }

  private completeValue(): void {
    if (this.frames.length === 0) {
      this.state = S_DONE;
      return;
    }
    const frame = this.frames[this.frames.length - 1];
    this.state = frame.kind === "object" ? S_OBJ_AFTER : S_ARR_AFTER;
  }

  private finishString(): void {
    this.lex = L_IDLE;
    const value = this.strBuf + (this.strTruncated ? "…" : "");
    if (this.stringRole === ROLE_KEY) {
      const frame = this.frames[this.frames.length - 1];
      if (!frame || frame.kind !== "object") {
        this.fail("Unexpected property name in JSON", this.charBase);
        return;
      }
      frame.pendingKey = value;
      frame.pendingKeyOrdinal = frame.childCount;
      this.statKeys += 1;
      this.bumpFrame(frame);
      this.state = S_OBJ_COLON;
      return;
    }
    const node = this.stringNode;
    this.stringNode = null;
    if (node) {
      node.valuePreview = value;
      this.markDirty(node);
    }
    this.completeValue();
  }

  private isNumberCompleteState(): boolean {
    return (
      this.numState === NUM_ZERO ||
      this.numState === NUM_INT ||
      this.numState === NUM_FRAC ||
      this.numState === NUM_EXP_DIGITS
    );
  }

  private finalizeNumber(): void {
    this.lex = L_IDLE;
    const node = this.numNode;
    this.numNode = null;
    if (node) {
      node.valuePreview = this.numBuf + (this.numTruncated ? "…" : "");
      this.markDirty(node);
    }
    this.completeValue();
  }

  feed(chunk: string, charBase: number, byteBase: number): void {
    if (this.failed || chunk.length === 0) return;
    this.chunk = chunk;
    this.charBase = charBase;
    this.byteBase = byteBase;
    this.byteCursorIndex = 0;
    this.byteCursorBytes = 0;
    const len = chunk.length;
    let i = 0;

    while (i < len) {
      if (this.failed) break;

      if (this.lex === L_IDLE) {
        const c = chunk.charCodeAt(i);
        if (isWhitespaceCode(c)) {
          i += 1;
          continue;
        }
        switch (this.state) {
          case S_ROOT: {
            if (this.startValue(c, i)) i += 1;
            break;
          }
          case S_DONE: {
            this.fail("Unexpected non-whitespace character after JSON data", charBase + i);
            break;
          }
          case S_ARR_FIRST: {
            if (c === 93) {
              this.frames.pop();
              this.completeValue();
              i += 1;
            } else if (this.startValue(c, i)) {
              i += 1;
            }
            break;
          }
          case S_ARR_AFTER: {
            if (c === 44) {
              this.state = S_ARR_COMMA;
              i += 1;
            } else if (c === 93) {
              this.frames.pop();
              this.completeValue();
              i += 1;
            } else {
              this.fail("Expected ',' or ']' after array element", charBase + i);
            }
            break;
          }
          case S_ARR_COMMA: {
            if (c === 93) {
              this.fail("Unexpected trailing comma in array", charBase + i);
            } else if (this.startValue(c, i)) {
              i += 1;
            }
            break;
          }
          case S_OBJ_FIRST: {
            if (c === 125) {
              this.frames.pop();
              this.completeValue();
              i += 1;
            } else if (c === 34) {
              this.lex = L_STRING;
              this.stringRole = ROLE_KEY;
              this.strBuf = "";
              this.strLen = 0;
              this.strTruncated = false;
              this.strLimit = this.bounds.maxKeyLength;
              i += 1;
            } else {
              this.fail("Expected property name or '}' in object", charBase + i);
            }
            break;
          }
          case S_OBJ_KEY: {
            if (c === 34) {
              this.lex = L_STRING;
              this.stringRole = ROLE_KEY;
              this.strBuf = "";
              this.strLen = 0;
              this.strTruncated = false;
              this.strLimit = this.bounds.maxKeyLength;
              i += 1;
            } else if (c === 125) {
              this.fail("Unexpected trailing comma in object", charBase + i);
            } else {
              this.fail("Expected double-quoted property name in object", charBase + i);
            }
            break;
          }
          case S_OBJ_COLON: {
            if (c === 58) {
              this.state = S_OBJ_VALUE;
              i += 1;
            } else {
              this.fail("Expected ':' after property name", charBase + i);
            }
            break;
          }
          case S_OBJ_VALUE: {
            if (this.startValue(c, i)) i += 1;
            break;
          }
          case S_OBJ_AFTER: {
            if (c === 44) {
              this.state = S_OBJ_KEY;
              i += 1;
            } else if (c === 125) {
              this.frames.pop();
              this.completeValue();
              i += 1;
            } else {
              this.fail("Expected ',' or '}' after property value", charBase + i);
            }
            break;
          }
          default:
            break;
        }
        continue;
      }

      if (this.lex === L_STRING) {
        let j = i;
        let closed = false;
        let escaped = false;
        let control = false;
        while (j < len) {
          const c = chunk.charCodeAt(j);
          if (c === 34) {
            closed = true;
            break;
          }
          if (c === 92) {
            escaped = true;
            break;
          }
          if (c < 0x20) {
            control = true;
            break;
          }
          j += 1;
        }
        this.appendStringSlice(chunk, i, j);
        if (control) {
          this.fail("Unescaped control character in string", charBase + j);
          break;
        }
        if (escaped) {
          i = j + 1;
          this.lex = L_ESCAPE;
          continue;
        }
        if (closed) {
          i = j + 1;
          this.finishString();
          continue;
        }
        i = len;
        continue;
      }

      if (this.lex === L_ESCAPE) {
        const c = chunk.charCodeAt(i);
        let ch: string | null = null;
        if (c === 34) ch = '"';
        else if (c === 92) ch = "\\";
        else if (c === 47) ch = "/";
        else if (c === 98) ch = "\b";
        else if (c === 102) ch = "\f";
        else if (c === 110) ch = "\n";
        else if (c === 114) ch = "\r";
        else if (c === 116) ch = "\t";
        else if (c === 117) {
          this.unicodeValue = 0;
          this.unicodeDigits = 0;
          this.lex = L_UNICODE;
          i += 1;
          continue;
        } else {
          this.fail(`Invalid escape sequence '\\${describeCode(c)}' in string`, charBase + i);
          break;
        }
        this.appendStringChar(ch);
        this.lex = L_STRING;
        i += 1;
        continue;
      }

      if (this.lex === L_UNICODE) {
        while (i < len && this.unicodeDigits < 4) {
          const c = chunk.charCodeAt(i);
          let digit: number;
          if (c >= 48 && c <= 57) digit = c - 48;
          else if (c >= 65 && c <= 70) digit = c - 55;
          else if (c >= 97 && c <= 102) digit = c - 87;
          else {
            this.fail("Invalid Unicode escape sequence in string", charBase + i);
            break;
          }
          this.unicodeValue = (this.unicodeValue << 4) | digit;
          this.unicodeDigits += 1;
          i += 1;
        }
        if (this.failed) break;
        if (this.unicodeDigits === 4) {
          this.appendStringCode(this.unicodeValue);
          this.lex = L_STRING;
        }
        continue;
      }

      if (this.lex === L_NUMBER) {
        const c = chunk.charCodeAt(i);
        switch (this.numState) {
          case NUM_SIGN: {
            if (c === 48) {
              this.numState = NUM_ZERO;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (c >= 49 && c <= 57) {
              this.numState = NUM_INT;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else {
              this.fail("Invalid number: expected digit after '-'", charBase + i);
            }
            break;
          }
          case NUM_ZERO: {
            if (c === 46) {
              this.numState = NUM_DOT;
              this.appendNumChar(".");
              i += 1;
            } else if (c === 101 || c === 69) {
              this.numState = NUM_EXP_START;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (c >= 48 && c <= 57) {
              this.fail("Invalid number: leading zeros are not allowed", charBase + i);
            } else if (this.isNumberCompleteState()) {
              this.finalizeNumber();
            }
            break;
          }
          case NUM_INT: {
            if (c >= 48 && c <= 57) {
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (c === 46) {
              this.numState = NUM_DOT;
              this.appendNumChar(".");
              i += 1;
            } else if (c === 101 || c === 69) {
              this.numState = NUM_EXP_START;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (this.isNumberCompleteState()) {
              this.finalizeNumber();
            }
            break;
          }
          case NUM_DOT: {
            if (c >= 48 && c <= 57) {
              this.numState = NUM_FRAC;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else {
              this.fail("Invalid number: expected digit after decimal point", charBase + i);
            }
            break;
          }
          case NUM_FRAC: {
            if (c >= 48 && c <= 57) {
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (c === 101 || c === 69) {
              this.numState = NUM_EXP_START;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (this.isNumberCompleteState()) {
              this.finalizeNumber();
            }
            break;
          }
          case NUM_EXP_START: {
            if (c === 43 || c === 45) {
              this.numState = NUM_EXP_SIGN;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (c >= 48 && c <= 57) {
              this.numState = NUM_EXP_DIGITS;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else {
              this.fail("Invalid number: expected digit in exponent", charBase + i);
            }
            break;
          }
          case NUM_EXP_SIGN: {
            if (c >= 48 && c <= 57) {
              this.numState = NUM_EXP_DIGITS;
              this.appendNumChar(chunk[i]);
              i += 1;
            } else {
              this.fail("Invalid number: expected digit in exponent", charBase + i);
            }
            break;
          }
          case NUM_EXP_DIGITS: {
            if (c >= 48 && c <= 57) {
              this.appendNumChar(chunk[i]);
              i += 1;
            } else if (this.isNumberCompleteState()) {
              this.finalizeNumber();
            }
            break;
          }
          default:
            break;
        }
        continue;
      }

      if (this.lex === L_LITERAL) {
        const c = chunk.charCodeAt(i);
        if (c !== this.literalTarget.charCodeAt(this.literalIndex)) {
          this.fail(`Unexpected character in literal '${this.literalTarget}'`, charBase + i);
          break;
        }
        this.literalIndex += 1;
        i += 1;
        if (this.literalIndex === this.literalTarget.length) {
          this.lex = L_IDLE;
          const node = this.literalNode;
          this.literalNode = null;
          if (node) {
            node.valuePreview = this.literalTarget;
            this.markDirty(node);
          }
          this.completeValue();
        }
        continue;
      }
    }

    // Release per-feed references so large chunks can be collected.
    this.chunk = "";
  }

  finish(endCharOffset: number): void {
    if (this.finished) return;
    this.finished = true;
    if (this.failed) return;
    this.chunk = "";
    if (this.lex === L_NUMBER) {
      if (!this.isNumberCompleteState()) {
        this.fail("Unexpected end of JSON input", endCharOffset);
        return;
      }
      this.finalizeNumber();
    } else if (this.lex !== L_IDLE) {
      this.fail("Unexpected end of JSON input", endCharOffset);
      return;
    }
    if (this.state !== S_DONE) {
      this.fail("Unexpected end of JSON input", endCharOffset);
      return;
    }
  }

  buildRootSnapshot(): StructureNode | null {
    if (!this.root) return null;
    return buildNodeSnapshot(this.root);
  }

  dispose(): void {
    this.frames = [];
    this.root = null;
    this.stringNode = null;
    this.numNode = null;
    this.literalNode = null;
    this.chunk = "";
  }
}

/* -------------------------------------------------------------------------- */
/* JSONL engine                                                               */
/* -------------------------------------------------------------------------- */

interface ParsedStats {
  nodes: number;
  objects: number;
  arrays: number;
  strings: number;
  numbers: number;
  booleans: number;
  nulls: number;
  keys: number;
  maxDepth: number;
}

function measureJsonValue(value: unknown): ParsedStats {
  const stats: ParsedStats = {
    nodes: 0,
    objects: 0,
    arrays: 0,
    strings: 0,
    numbers: 0,
    booleans: 0,
    nulls: 0,
    keys: 0,
    maxDepth: 0,
  };
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const entry = stack.pop() as { value: unknown; depth: number };
    const v = entry.value;
    const depth = entry.depth;
    stats.nodes += 1;
    if (depth > stats.maxDepth) stats.maxDepth = depth;
    if (Array.isArray(v)) {
      stats.arrays += 1;
      for (let i = v.length - 1; i >= 0; i -= 1) stack.push({ value: v[i], depth: depth + 1 });
    } else if (v !== null && typeof v === "object") {
      stats.objects += 1;
      const record = v as Record<string, unknown>;
      const keys = Object.keys(record);
      stats.keys += keys.length;
      for (let i = keys.length - 1; i >= 0; i -= 1) stack.push({ value: record[keys[i]], depth: depth + 1 });
    } else if (typeof v === "string") stats.strings += 1;
    else if (typeof v === "number") stats.numbers += 1;
    else if (typeof v === "boolean") stats.booleans += 1;
    else stats.nulls += 1;
  }
  return stats;
}

function kindOfValue(value: unknown): StructureNodeKind {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  switch (typeof value) {
    case "object":
      return "object";
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return "unknown";
  }
}

class JsonlStructureEngine {
  readonly maxRecords: number;
  readonly maxLineChars: number;
  readonly maxPreview: number;

  records: JsonlRecordSummary[] = [];
  totalRecords = 0;
  invalidLines = 0;
  truncated = false;
  firstError: StreamingStructureError | null = null;

  statNodes = 0;
  statObjects = 0;
  statArrays = 0;
  statStrings = 0;
  statNumbers = 0;
  statBooleans = 0;
  statNulls = 0;
  statKeys = 0;
  statMaxDepth = 0;

  private lineParts: string[] = [];
  private lineChars = 0;
  private lineOverflow = false;
  private lineNumber = 1;
  private lineStartChar = 0;
  private lineStartByte = 0;
  private approxByte = 0;

  constructor(maxRecords: number, maxLineChars: number, maxPreview: number) {
    this.maxRecords = maxRecords;
    this.maxLineChars = maxLineChars;
    this.maxPreview = maxPreview;
  }

  feed(chunk: string, charBase: number): void {
    const len = chunk.length;
    let pos = 0;
    while (pos <= len) {
      const nl = chunk.indexOf("\n", pos);
      if (nl === -1) {
        this.appendSegment(chunk, pos, len);
        break;
      }
      this.appendSegment(chunk, pos, nl);
      this.completeLine(charBase + nl + 1);
      pos = nl + 1;
      if (pos === len) break;
    }
  }

  private appendSegment(chunk: string, start: number, end: number): void {
    const length = end - start;
    if (length <= 0 || this.lineOverflow) return;
    if (this.lineChars + length > this.maxLineChars) {
      this.lineOverflow = true;
      this.lineParts = [];
      this.lineChars = 0;
      return;
    }
    this.lineParts.push(chunk.slice(start, end));
    this.lineChars += length;
  }

  private completeLine(nextLineStartChar: number): void {
    let raw = "";
    if (!this.lineOverflow) {
      raw = this.lineParts.length === 1 ? this.lineParts[0] : this.lineParts.join("");
    }
    const hadOverflow = this.lineOverflow;
    this.lineParts = [];
    this.lineChars = 0;
    this.lineOverflow = false;

    let content = raw;
    let crlf = false;
    if (content.endsWith("\r")) {
      content = content.slice(0, -1);
      crlf = true;
    }
    const trimmed = content.trim();
    const lineStartChar = this.lineStartChar;
    const lineStartByte = this.lineStartByte;
    const lineNumber = this.lineNumber;
    const lineBytes = utf8Length(content) + (crlf ? 2 : 1);

    this.lineNumber += 1;
    this.lineStartChar = nextLineStartChar;
    this.approxByte += lineBytes;
    this.lineStartByte = this.approxByte;
    void lineNumber; // used below via processLine argument

    if (hadOverflow) {
      this.invalidLines += 1;
      if (!this.firstError) {
        this.firstError = {
          message: `JSONL line exceeds ${this.maxLineChars} characters`,
          line: lineNumber,
          column: 1,
          offset: lineStartChar,
          fatal: false,
        };
      }
      return;
    }
    if (trimmed.length === 0) return;
    this.processLine(trimmed, lineNumber, lineStartChar, lineStartByte);
  }

  private processLine(text: string, line: number, charOffset: number, byteOffset: number): void {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (err) {
      this.invalidLines += 1;
      if (!this.firstError) {
        const message = err instanceof Error ? err.message : String(err);
        const match = /position (\d+)/.exec(message);
        const position = match ? Math.min(text.length, Number(match[1])) : 0;
        this.firstError = {
          message,
          line,
          column: position + 1,
          offset: charOffset + position,
          fatal: false,
        };
      }
      return;
    }
    const measured = measureJsonValue(value);
    const kind = kindOfValue(value);
    const preview = truncatePreview(text, this.maxPreview);
    this.totalRecords += 1;
    this.statNodes += measured.nodes;
    this.statObjects += measured.objects;
    this.statArrays += measured.arrays;
    this.statStrings += measured.strings;
    this.statNumbers += measured.numbers;
    this.statBooleans += measured.booleans;
    this.statNulls += measured.nulls;
    this.statKeys += measured.keys;
    if (measured.maxDepth > this.statMaxDepth) this.statMaxDepth = measured.maxDepth;
    if (this.records.length < this.maxRecords) {
      this.records.push({
        line,
        kind,
        preview,
        charOffset,
        byteOffset,
        nodeCount: measured.nodes,
        keys: measured.keys,
        maxDepth: measured.maxDepth,
      });
    } else {
      this.truncated = true;
    }
  }

  finish(endCharOffset: number): void {
    void endCharOffset;
    if (this.lineParts.length > 0 || this.lineChars > 0 || this.lineOverflow) {
      this.completeLine(this.lineStartChar + this.lineChars);
    }
  }

  dispose(): void {
    this.lineParts = [];
  }
}

/* -------------------------------------------------------------------------- */
/* Public parser factory                                                      */
/* -------------------------------------------------------------------------- */

class StreamingStructureParserImpl implements StreamingStructureParser {
  readonly requestedMode: StructureMode;

  private mode: EffectiveStructureMode;
  private autoDecided: boolean;
  private autoBuffer = "";
  private autoDetectLimit: number;
  private jsonEngine: JsonStructureEngine | null = null;
  private jsonlEngine: JsonlStructureEngine | null = null;

  private charsConsumed = 0;
  private bytesConsumed = 0;
  private newlineCount = 0;
  private lastNewlineOffset = -1;
  private pendingHighSurrogate = false;
  private encoder = new TextEncoder();

  private version = 0;
  private error: StreamingStructureError | null = null;
  private sampleTail = "";
  private sampleTailSize: number;
  private expectedBytes: number | undefined;
  private finished = false;
  private disposed = false;

  private jsonBounds: JsonBounds;
  private jsonlMaxRecords: number;
  private jsonlMaxLineChars: number;

  private cachedSnapshot: StreamingStructureSnapshot | null = null;

  constructor(options: StreamingStructureOptions = {}) {
    this.requestedMode = options.mode ?? "auto";
    this.mode = this.requestedMode === "jsonl" ? "jsonl" : "json";
    this.autoDecided = this.requestedMode !== "auto";
    this.autoDetectLimit = clampInt(options.autoDetectLimit, 4096, 32, 1_048_576);
    this.sampleTailSize = clampInt(options.sampleTailSize, 160, 0, 8192);
    this.jsonBounds = {
      maxDepth: clampInt(options.maxDepth, 3, 0, 64),
      maxNodes: clampInt(options.maxNodes, 2000, 1, 200_000),
      maxObjectKeys: clampInt(options.maxObjectKeys, 16, 0, 100_000),
      maxArrayHead: clampInt(options.maxArrayHead, 4, 0, 100_000),
      maxArrayTail: clampInt(options.maxArrayTail, 4, 0, 100_000),
      maxScalarPreview: clampInt(options.maxScalarPreview, 80, 1, 4096),
      maxKeyLength: clampInt(options.maxKeyLength, 128, 1, 4096),
    };
    this.jsonlMaxRecords = clampInt(options.jsonlMaxRecords, 200, 0, 100_000);
    this.jsonlMaxLineChars = clampInt(options.jsonlMaxLineChars, 1_000_000, 256, 50_000_000);
    if (typeof options.expectedBytes === "number" && Number.isFinite(options.expectedBytes) && options.expectedBytes >= 0) {
      this.expectedBytes = options.expectedBytes;
    }
    if (this.requestedMode === "jsonl") this.jsonlEngine = this.newJsonlEngine();
    else if (this.requestedMode === "json") this.jsonEngine = new JsonStructureEngine(this.jsonBounds);
  }

  private newJsonlEngine(): JsonlStructureEngine {
    return new JsonlStructureEngine(this.jsonlMaxRecords, this.jsonlMaxLineChars, this.jsonBounds.maxScalarPreview);
  }

  private countChunkBytes(chunk: string): number {
    let start = 0;
    let bytes = 0;
    if (this.pendingHighSurrogate) {
      const first = chunk.length > 0 ? chunk.charCodeAt(0) : -1;
      if (first >= 0xdc00 && first <= 0xdfff) {
        bytes += 4;
        start = 1;
      } else {
        bytes += 3;
      }
      this.pendingHighSurrogate = false;
    }
    if (start >= chunk.length) return bytes;
    let end = chunk.length;
    const last = chunk.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.pendingHighSurrogate = true;
      end -= 1;
    }
    if (end > start) bytes += this.encoder.encode(chunk.slice(start, end)).length;
    return bytes;
  }

  private countNewlines(chunk: string, baseChar: number): void {
    let pos = chunk.indexOf("\n");
    while (pos !== -1) {
      this.newlineCount += 1;
      this.lastNewlineOffset = baseChar + pos;
      pos = chunk.indexOf("\n", pos + 1);
    }
  }

  private resolveJsonError(
    contextText: string,
    contextCharBase: number,
    contextNewlineCount: number,
    contextLastNewline: number,
  ): void {
    const engine = this.jsonEngine;
    if (!engine || !engine.error || this.error) return;
    const engineError = engine.error;
    const local = Math.max(0, Math.min(contextText.length, engineError.charOffset - contextCharBase));
    let lineBreaks = 0;
    let lastNl = -1;
    for (let k = 0; k < local; k += 1) {
      if (contextText.charCodeAt(k) === 10) {
        lineBreaks += 1;
        lastNl = k;
      }
    }
    const line = contextNewlineCount + lineBreaks + 1;
    const column = lastNl >= 0 ? local - lastNl : contextCharBase + local - contextLastNewline;
    this.error = {
      message: engineError.message,
      line,
      column: Math.max(1, column),
      offset: engineError.charOffset,
      fatal: true,
    };
  }

  private resolveJsonlError(): void {
    const engine = this.jsonlEngine;
    if (!engine || !engine.firstError || this.error) return;
    this.error = { ...engine.firstError };
  }

  private decideAuto(mode: EffectiveStructureMode): void {
    this.autoDecided = true;
    this.mode = mode;
    const buffered = this.autoBuffer;
    this.autoBuffer = "";
    if (mode === "jsonl") {
      this.jsonlEngine = this.newJsonlEngine();
      if (buffered.length > 0) this.jsonlEngine.feed(buffered, 0);
      this.resolveJsonlError();
    } else {
      this.jsonEngine = new JsonStructureEngine(this.jsonBounds);
      if (buffered.length > 0) {
        this.jsonEngine.feed(buffered, 0, 0);
        this.resolveJsonError(buffered, 0, 0, -1);
      }
    }
  }

  private evaluateAuto(final: boolean): void {
    if (this.autoDecided) return;
    const buf = this.autoBuffer;
    const limit = this.autoDetectLimit;
    let s = 0;
    while (s < buf.length && isWhitespaceCode(buf.charCodeAt(s))) s += 1;
    if (s >= buf.length) {
      if (final || buf.length >= limit) this.decideAuto("json");
      return;
    }
    const nl = buf.indexOf("\n", s);
    if (nl === -1) {
      if (final || buf.length - s >= limit) this.decideAuto("json");
      return;
    }
    let line = buf.slice(s, nl);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    line = line.trim();
    let firstValid = true;
    if (line.length === 0) firstValid = false;
    else {
      try {
        JSON.parse(line);
      } catch {
        firstValid = false;
      }
    }
    if (!firstValid) {
      this.decideAuto("json");
      return;
    }
    let t = nl + 1;
    while (t < buf.length && isWhitespaceCode(buf.charCodeAt(t))) t += 1;
    if (t < buf.length) {
      this.decideAuto("jsonl");
      return;
    }
    if (final || buf.length >= limit) this.decideAuto("json");
  }

  push(chunk: string): void {
    if (this.disposed) throw new Error("Streaming structure parser has been disposed.");
    if (this.finished) return;
    if (!chunk) return;

    const baseChar = this.charsConsumed;
    const baseByte = this.bytesConsumed;
    const baseNewlineCount = this.newlineCount;
    const baseLastNewline = this.lastNewlineOffset;

    const chunkBytes = this.countChunkBytes(chunk);
    this.charsConsumed += chunk.length;
    this.bytesConsumed += chunkBytes;
    this.countNewlines(chunk, baseChar);

    if (this.sampleTailSize > 0) {
      if (chunk.length >= this.sampleTailSize) this.sampleTail = chunk.slice(-this.sampleTailSize);
      else this.sampleTail = (this.sampleTail + chunk).slice(-this.sampleTailSize);
    }

    if (!this.autoDecided) {
      this.autoBuffer += chunk;
      this.evaluateAuto(false);
    } else if (this.mode === "jsonl") {
      this.jsonlEngine?.feed(chunk, baseChar);
      this.resolveJsonlError();
    } else {
      this.jsonEngine?.feed(chunk, baseChar, baseByte);
      this.resolveJsonError(chunk, baseChar, baseNewlineCount, baseLastNewline);
    }

    this.cachedSnapshot = null;
    this.version += 1;
  }

  finish(): StreamingStructureSnapshot {
    if (this.disposed) throw new Error("Streaming structure parser has been disposed.");
    if (this.finished) return this.snapshot();
    if (this.pendingHighSurrogate) {
      this.bytesConsumed += 3;
      this.pendingHighSurrogate = false;
    }
    if (!this.autoDecided) {
      // Auto mode still undecided at EOF: a single complete value is plain JSON.
      this.decideAuto("json");
    }
    if (this.mode === "jsonl") {
      this.jsonlEngine?.finish(this.charsConsumed);
      this.resolveJsonlError();
    } else if (this.jsonEngine) {
      this.jsonEngine.finish(this.charsConsumed);
      this.resolveJsonError("", this.charsConsumed, this.newlineCount, this.lastNewlineOffset);
    }
    this.finished = true;
    this.cachedSnapshot = null;
    this.version += 1;
    return this.snapshot();
  }

  private buildStats(): StructureStats {
    if (this.mode === "jsonl" && this.jsonlEngine) {
      const engine = this.jsonlEngine;
      return {
        nodes: engine.statNodes,
        objects: engine.statObjects,
        arrays: engine.statArrays,
        strings: engine.statStrings,
        numbers: engine.statNumbers,
        booleans: engine.statBooleans,
        nulls: engine.statNulls,
        keys: engine.statKeys,
        maxDepth: engine.statMaxDepth,
        storedNodes: engine.records.length,
      };
    }
    const engine = this.jsonEngine;
    if (!engine) {
      return {
        nodes: 0,
        objects: 0,
        arrays: 0,
        strings: 0,
        numbers: 0,
        booleans: 0,
        nulls: 0,
        keys: 0,
        maxDepth: 0,
        storedNodes: 0,
      };
    }
    return {
      nodes: engine.statNodes,
      objects: engine.statObjects,
      arrays: engine.statArrays,
      strings: engine.statStrings,
      numbers: engine.statNumbers,
      booleans: engine.statBooleans,
      nulls: engine.statNulls,
      keys: engine.statKeys,
      maxDepth: engine.statMaxDepth,
      storedNodes: engine.storedNodeCount,
    };
  }

  snapshot(): StreamingStructureSnapshot {
    if (this.cachedSnapshot) return this.cachedSnapshot;
    const mode = this.mode;
    const isJsonl = mode === "jsonl" && this.jsonlEngine !== null;
    const jsonEngine = mode === "json" ? this.jsonEngine : null;
    const jsonlEngine = isJsonl ? this.jsonlEngine : null;

    const stats = this.buildStats();
    const root = jsonEngine ? jsonEngine.buildRootSnapshot() : null;
    let truncated = false;
    let jsonl: JsonlSummary | null = null;
    if (jsonlEngine) {
      truncated = jsonlEngine.truncated;
      jsonl = {
        records: Object.freeze(jsonlEngine.records.map((record) => Object.freeze({ ...record }))) as JsonlRecordSummary[],
        totalRecords: jsonlEngine.totalRecords,
        invalidLines: jsonlEngine.invalidLines,
        truncated: jsonlEngine.truncated,
      };
      Object.freeze(jsonl);
    } else if (jsonEngine) {
      truncated = jsonEngine.truncated;
      if (root && root.sampled) truncated = true;
    }

    const progress =
      this.expectedBytes !== undefined && this.expectedBytes > 0
        ? Math.max(0, Math.min(1, this.bytesConsumed / this.expectedBytes))
        : undefined;
    const lines = this.charsConsumed === 0 ? 0 : this.newlineCount + 1;
    const snapshot: StreamingStructureSnapshot = {
      version: this.version,
      mode,
      requestedMode: this.requestedMode,
      bytesConsumed: this.bytesConsumed,
      charsConsumed: this.charsConsumed,
      lines,
      progress,
      done: this.finished,
      root,
      stats: Object.freeze(stats),
      error: this.error ? Object.freeze({ ...this.error }) : null,
      sampleTail: this.sampleTail,
      truncated,
      jsonl,
    };
    this.cachedSnapshot = Object.freeze(snapshot);
    return this.cachedSnapshot;
  }

  getNode(id: string): StructureNode | undefined {
    const snapshot = this.snapshot();
    return findStructureNode(snapshot.root, id);
  }

  dispose(): void {
    if (this.disposed) return;
    // Keep a final immutable snapshot available to callers, then drop buffers.
    this.cachedSnapshot = this.cachedSnapshot ?? this.snapshot();
    this.disposed = true;
    this.jsonEngine?.dispose();
    this.jsonlEngine?.dispose();
    this.jsonEngine = null;
    this.jsonlEngine = null;
    this.autoBuffer = "";
  }
}

export function createStreamingStructureParser(options?: StreamingStructureOptions): StreamingStructureParser {
  return new StreamingStructureParserImpl(options);
}
