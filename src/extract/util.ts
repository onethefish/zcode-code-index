import type { Node } from "web-tree-sitter";
import type { Position, Range, SymbolDef } from "./types.js";

const COMMENT_TYPES = new Set([
  "comment",
  "line_comment",
  "block_comment",
  "multiline_comment",
  "doc_comment",
  "structure_comment",
]);

/** Collects the declarations of one file and owns the container stack that qualifies their names. */
export class SymbolSink {
  readonly symbols: SymbolDef[] = [];
  private readonly containers: string[] = [];

  /** qualifiedName of the innermost enclosing declaration, '' at top level. */
  get container(): string {
    return this.containers.at(-1) ?? "";
  }

  /**
   * Records a declaration nested in the current container and makes it the
   * container of everything visited until the matching `leave()`.
   */
  open(def: Omit<SymbolDef, "container" | "qualifiedName">): SymbolDef {
    const full = this.add(def);
    this.containers.push(full.qualifiedName);
    return full;
  }

  /** Records a declaration without descending into it. */
  add(def: Omit<SymbolDef, "container" | "qualifiedName">): SymbolDef {
    const container = this.container;
    const full: SymbolDef = {
      ...def,
      container,
      qualifiedName: container ? `${container}.${def.name}` : def.name,
    };
    this.symbols.push(full);
    return full;
  }

  leave(): void {
    this.containers.pop();
  }
}

export function positionOf(point: { row: number; column: number }): Position {
  return { line: point.row + 1, column: point.column + 1 };
}

export function rangeOf(node: Node): Range {
  return { start: positionOf(node.startPosition), end: positionOf(node.endPosition) };
}

export function textOf(source: string, node: Node): string {
  return source.slice(node.startIndex, node.endIndex);
}

/** Collapses whitespace and trims to at most `max` characters. */
export function firstLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function childrenByType(node: Node, ...types: string[]): Node[] {
  const result: Node[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child && types.includes(child.type)) result.push(child);
  }
  return result;
}

/** Descendants of `node` (excluding itself) with one of the given types, in source order. */
export function descendantsByType(node: Node, ...types: string[]): Node[] {
  const result: Node[] = [];
  const walk = (current: Node): void => {
    for (let i = 0; i < current.namedChildCount; i++) {
      const child = current.namedChild(i);
      if (!child) continue;
      if (types.includes(child.type)) result.push(child);
      else walk(child);
    }
  };
  walk(node);
  return result;
}

/** True when `node` fills the given field slot of its parent. */
export function isFieldOfParent(node: Node, field: string): boolean {
  const parent = node.parent;
  if (!parent) return false;
  for (let i = 0; i < parent.childCount; i++) {
    if (parent.child(i)?.id === node.id) return parent.fieldNameForChild(i) === field;
  }
  return false;
}

const IDENTIFIER_TYPES = /^(?:[a-z_]*_)?identifier$/;

/** Text of a name node, unwrapping `#private`, quoted and computed names when possible. */
export function nameText(node: Node | null | undefined, source: string): string | undefined {
  if (!node) return undefined;
  if (IDENTIFIER_TYPES.test(node.type)) return source.slice(node.startIndex, node.endIndex).replace(/^#/, "");
  const inner = node.namedChildCount > 0 ? node.namedChild(0) : undefined;
  if (inner && IDENTIFIER_TYPES.test(inner.type)) return source.slice(inner.startIndex, inner.endIndex);
  return source.slice(node.startIndex, node.endIndex).replace(/^["'`#]+|["'`]+$/g, "");
}

/** First sentence of the doc comment directly above `node`, if any. */
export function docCommentAbove(node: Node, source: string): string | undefined {
  const parts: string[] = [];
  let sibling = node.previousNamedSibling;
  while (sibling && COMMENT_TYPES.has(sibling.type)) {
    parts.unshift(source.slice(sibling.startIndex, sibling.endIndex));
    sibling = sibling.previousNamedSibling;
  }
  if (parts.length === 0) return undefined;
  const text = parts
    .join("\n")
    .replace(/\/\*\*|\*\//g, "")
    .replace(/^\s*[*/#]+\s?/gm, "")
    .replace(/"""+|'''+/g, "")
    .trim();
  if (!text || /^(eslint-disable|@ts-|noinspection|region|prettier-ignore)/i.test(text)) return undefined;
  const first = text.split(/\n|(?<=[.!?。！？])\s/)[0]?.replace(/\s+/g, " ").trim();
  return first ? firstLine(first, 200) : undefined;
}

/** Strips quotes from a module specifier. */
export function unquote(text: string): string {
  return text.replace(/^["'`]+|["'`]+$/g, "");
}
