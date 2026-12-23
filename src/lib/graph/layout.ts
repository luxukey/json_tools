import { rootMarker } from "@/lib/idgen";
import {
  type Tree,
  type Node,
  hasChildren,
  getRawValue,
  isIterable,
  getChildrenKeys,
  getChildCount,
} from "@/lib/parser";
import { type XYPosition } from "@xyflow/react";
import { globalStyle } from "./style";
import type { EdgeWithData, Graph, NodeWithData } from "./types";
import { newGraph } from "./utils";

export const config: Readonly<Record<string, any>> = {
  translateMargin: 200,
  panOnScrollSpeed: 1,
  minZoom: 0.5,
  maxZoom: 2,
  reconnectRadius: 20,
  colorMode: "light",
  attributionPosition: "bottom-left",
  imageWidth: 1024,
  imageHeight: 768,
};

/**
 * Generates flow nodes from a tree.
 * @param tree - The tree.
 * @returns The graph.
 */
export function genFlowNodes(tree: Tree): Graph {
  const nodes: NodeWithData[] = [];
  const edges: EdgeWithData[] = [];
  const signature: { value: number } = { value: 2166136261 };

  if (tree.hasChildren()) {
    doGenFlowNodes(nodes, edges, tree, tree.root(), "", 0, signature);
  }

  return newGraph({ nodes, edges, layoutSignature: `${nodes.length}:${signature.value.toString(36)}` });
}

function mixSignature(hash: number, value: number): number {
  hash ^= value | 0;
  return Math.imul(hash, 16777619) >>> 0;
}

function mixSignatureString(hash: number, text: string): number {
  let next = hash;
  for (let i = 0; i < text.length; i++) {
    next = mixSignature(next, text.charCodeAt(i));
  }
  return next;
}

function doGenFlowNodes(
  flowNodes: NodeWithData[],
  flowEdges: EdgeWithData[],
  tree: Tree,
  node: Node,
  parentId: string,
  level: number,
  signature: { value: number },
  knownKeys?: string[],
): number {
  const childrenKeys = knownKeys ?? getChildrenKeys(node);
  const childrenNum = childrenKeys.length;
  const flowNode = newFlowNode(node, parentId, level, childrenNum);
  flowNodes.push(flowNode);

  let maxKvWidth = 0;
  let maxChildDepth = hasChildren(node) ? 0 : -1;

  for (let i = 0; i < childrenNum; i++) {
    const key = childrenKeys[i];
    const child = tree.getChild(node, key);
    if (!child) continue;

    const keyText = genKeyText(key);
    const valueText = layoutValueText(child);
    const keyWidth = Math.min(computeTextWidth(keyText, globalStyle.fontWidth), globalStyle.maxKeyWidth);
    const valueWidth = Math.min(computeTextWidth(valueText, globalStyle.fontWidth), globalStyle.maxValueWidth);
    const kvWidth = globalStyle.padding + keyWidth + globalStyle.kvGap + valueWidth + 2 * globalStyle.borderWidth;

    flowNode.data.kvWidthMap[key] = [keyWidth, valueWidth];
    if (kvWidth > maxKvWidth) maxKvWidth = kvWidth;

    const childHasChildren = hasChildren(child);
    const childChildrenNum = childHasChildren ? getChildCount(child) : 0;
    signature.value = mixSignature(signature.value, i);
    signature.value = mixSignature(signature.value, keyWidth);
    signature.value = mixSignature(signature.value, valueWidth);
    signature.value = mixSignature(signature.value, childHasChildren ? 1 : 0);
    signature.value = mixSignature(signature.value, childChildrenNum);

    if (childHasChildren) {
      flowNode.data.targetIds.push(child.id);
      flowEdges.push(newEdge(node, child, key, i, childChildrenNum));
      const childDepth = doGenFlowNodes(
        flowNodes,
        flowEdges,
        tree,
        child,
        flowNode.id,
        level + 1,
        signature,
        getChildrenKeys(child),
      );
      if (childDepth > maxChildDepth) maxChildDepth = childDepth;
    }
  }

  flowNode.data.width = maxKvWidth;
  flowNode.data.depth = maxChildDepth + 1;

  signature.value = mixSignatureString(signature.value, node.id);
  signature.value = mixSignature(signature.value, level);
  signature.value = mixSignature(signature.value, flowNode.data.width);
  signature.value = mixSignature(signature.value, flowNode.data.depth);
  signature.value = mixSignature(signature.value, flowNode.data.height);
  signature.value = mixSignature(signature.value, childrenNum);

  return flowNode.data.depth;
}

/** Value text used only for measuring layout width; containers never slice their raw JSON text. */
function layoutValueText(node: Node): string {
  if (isIterable(node)) {
    const cnt = getChildCount(node);
    if (cnt === 0) return node.type === "array" ? "[]" : "{}";
    return node.type === "array" ? `[${cnt}]` : `{${cnt}}`;
  }
  if (node.type === "string") {
    return node.value ? node.value : '""';
  }
  return getRawValue(node) ?? "";
}

function newFlowNode(node: Node, parentId: string, level: number, childrenNum: number): NodeWithData {
  return {
    id: node.id,
    position: { x: 0, y: 0 },
    type: hasChildren(node) ? "object" : "root",
    data: {
      level,
      depth: 0,
      width: 0,
      height: childrenNum * globalStyle.kvHeight + 2 * globalStyle.borderWidth,
      kvWidthMap: {},
      parentId,
      targetIds: [],
      render: {
        kvStart: 0,
        kvEnd: childrenNum,
        virtualHandleIndices: {},
      },
    },
    deletable: false,
    draggable: false,
  };
}

function newEdge(parent: Node, child: Node, key: string, i: number, childChildrenNum: number): EdgeWithData {
  return {
    id: child.id,
    source: parent.id,
    target: child.id,
    sourceHandle: key,
    deletable: false,
    data: {
      sourceHandleIndex: i,
      targetHandleOffset: computeTargetHandleOffset(childChildrenNum),
      start: { x: 0, y: 0 },
      end: { x: 0, y: 0 },
    },
  };
}

export class Layouter {
  tree: Tree;
  id2NodeMap: Record<string, NodeWithData>;

  constructor(tree: Tree, allNodes: NodeWithData[], allEdges: EdgeWithData[]) {
    this.tree = tree;
    this.id2NodeMap = {};
    for (const node of allNodes) {
      this.id2NodeMap[node.id] = node;
    }
  }

  layout() {
    const { ordered, levelMeta } = this.computeX();
    this.computeY(levelMeta, rootMarker, 0);
    return { ordered, levelMeta };
  }

  // use BFS to compute x of each node
  computeX() {
    const levelMeta: XYPosition[] = [];
    const ordered = [this.id2NodeMap[rootMarker]];

    for (let i = 0; i < ordered.length; i++) {
      const node = ordered[i];
      const { level, width } = node.data;

      if (level >= levelMeta.length) {
        levelMeta.push({ x: 0, y: 0 });
      }

      if (level > 0) {
        node.position.x = levelMeta[level - 1].x + globalStyle.levelGap;
      }

      levelMeta[level].x = Math.max(levelMeta[level].x, node.position.x + width);
      ordered.push(...node.data.targetIds.map((id) => this.id2NodeMap[id]));
    }

    return { ordered, levelMeta };
  }

  // use DFS to compute y of each node
  computeY(levelMeta: XYPosition[], id: string, parentY: number) {
    const node = this.id2NodeMap[id];
    const { level, depth, height } = node.data;

    if (levelMeta[level].y === 0) {
      node.position.y = parentY;
    } else {
      for (let i = 0; i < depth; i++) {
        const y = Math.max(parentY, levelMeta[level + i].y + globalStyle.nodeGap);
        node.position.y = Math.max(node.position.y, y);
      }
    }

    levelMeta[level].y = node.position.y + height;

    for (const childId of node.data.targetIds) {
      this.computeY(levelMeta, childId, node.position.y);
    }
  }
}

function isWhitespaceCode(code: number) {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function isSingleWidthCode(code: number) {
  // Matches the previous /[\s\w\d`~!@#$%^&*()\-=+{}[\]\\|;:'"<>,./?]/ character class.
  if ((code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a) || (code >= 0x30 && code <= 0x39)) {
    return true;
  }
  if (code >= 0x80) return isWhitespaceCode(code);
  if (isWhitespaceCode(code)) return true;
  switch (code) {
    case 0x5f: // _
    case 0x60: // `
    case 0x7e: // ~
    case 0x21: // !
    case 0x40: // @
    case 0x23: // #
    case 0x24: // $
    case 0x25: // %
    case 0x5e: // ^
    case 0x26: // &
    case 0x2a: // *
    case 0x28: // (
    case 0x29: // )
    case 0x2d: // -
    case 0x3d: // =
    case 0x2b: // +
    case 0x7b: // {
    case 0x7d: // }
    case 0x5b: // [
    case 0x5d: // ]
    case 0x5c: // \
    case 0x7c: // |
    case 0x3b: // ;
    case 0x3a: // :
    case 0x27: // '
    case 0x22: // "
    case 0x3c: // <
    case 0x3e: // >
    case 0x2c: // ,
    case 0x2e: // .
    case 0x2f: // /
    case 0x3f: // ?
      return true;
    default:
      return false;
  }
}

export function computeTextWidth(text: string, fontWidth: number) {
  let single = 0;
  for (let i = 0; i < text.length; i++) {
    if (isSingleWidthCode(text.charCodeAt(i))) single++;
  }
  const double = text.length - single;
  return Math.ceil((single + 2 * double) * fontWidth);
}

export function computeTargetHandleOffset(childrenNum: number) {
  return (childrenNum * globalStyle.kvHeight) / 2;
}

export function computeSourceHandleOffset(i: number) {
  return globalStyle.kvHeight / 2 + i * globalStyle.kvHeight;
}

export function genKeyText(key: string | number) {
  return String(key) || '""';
}

export function genValueAttrs(node: Node) {
  let classSuffix = node.type as string;
  let text = getRawValue(node)!;

  if (isIterable(node)) {
    classSuffix = hasChildren(node) ? "empty" : "null";
    const cnt = getChildCount(node);
    if (cnt == 0) {
      text = node.type === "array" ? "[]" : "{}";
    } else {
      text = node.type === "array" ? `[${cnt}]` : `{${cnt}}`;
    }
  } else if (node.type === "string") {
    if (node.value) {
      text = node.value;
    } else {
      classSuffix = "null";
      text = '""';
    }
  }

  return { className: `text-hl-${classSuffix}`, text };
}
