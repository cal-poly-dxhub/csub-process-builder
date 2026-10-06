// Step 1: read the editor's text. Keeps where everything sits in the text, so a box on the
// diagram can select its JSON and a problem can be underlined where it is.

import { findNodeAtLocation, getNodeValue, parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser";
import type { Path } from "./types.ts";

export interface Range {
  from: number;
  to: number;
}

export interface Read {
  value: unknown;
  // Broken JSON: a missing comma, an unclosed bracket. Nothing new can be drawn.
  syntax: { message: string; range: Range }[];
  // Where each block sits in the text, by its place in the blocks list.
  blocks: Range[];
  // Where a path sits in the text. A missing field points at the first line of its object.
  rangeOf(path: Path): Range;
}

// "CommaExpected" -> "Comma expected"
function plain(code: string): string {
  const words = code.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function read(text: string): Read {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  const syntax = errors.map((e) => ({
    message: plain(printParseErrorCode(e.error)),
    range: { from: e.offset, to: e.offset + Math.max(e.length, 1) },
  }));
  const value = root && !errors.length ? getNodeValue(root) : undefined;

  const firstLine = (node: Node): Range => {
    const end = text.indexOf("\n", node.offset);
    return { from: node.offset, to: end === -1 || end > node.offset + node.length ? node.offset + node.length : end };
  };

  const rangeOf = (path: Path): Range => {
    if (!root) return { from: 0, to: Math.min(text.length, 1) };
    // The deepest part of the path that exists.
    for (let n = path.length; n >= 0; n--) {
      const node = findNodeAtLocation(root, path.slice(0, n));
      if (!node) continue;
      if (n < path.length || node.type === "object" || node.type === "array") return firstLine(node);
      return { from: node.offset, to: node.offset + node.length };
    }
    return firstLine(root);
  };

  const list = root ? findNodeAtLocation(root, ["blocks"]) : undefined;
  const blocks = list?.type === "array" ? (list.children ?? []).map((n) => ({ from: n.offset, to: n.offset + n.length })) : [];

  return { value, syntax, blocks, rangeOf };
}
