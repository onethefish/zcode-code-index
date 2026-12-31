import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Position, PreparedSource, Range, Ref, RefKind, SymbolDef, SymbolKind } from "../types.js";
import { docCommentAbove, firstLine, rangeOf, unquote } from "../util.js";
import { tsxExtractor, typescriptExtractor } from "./typescript.js";

const TS_GRAMMAR = "tree-sitter-typescript.wasm";
const TSX_GRAMMAR = "tree-sitter-tsx.wasm";

interface AttrInfo {
  name: string;
  nameStart: number;
  value?: string;
  valueStart?: number;
}

interface TagInfo {
  name: string;
  nameStart: number;
  /** Index just past the closing `>`. */
  end: number;
  selfClosing: boolean;
  attrs: AttrInfo[];
}

interface SfcBlock {
  tag: string;
  attrs: AttrInfo[];
  /** Index of `<` of the opening tag. */
  tagStart: number;
  contentStart: number;
  contentEnd: number;
  /** Index just past the closing tag's `>`. */
  tagEnd: number;
  selfClosing: boolean;
}

interface ParsedSfc {
  scripts: SfcBlock[];
  template?: SfcBlock;
}

// --- SFC block parsing -------------------------------------------------------

function readTagName(source: string, start: number): number {
  let i = start;
  while (i < source.length && /[A-Za-z0-9_:.-]/.test(source[i]!)) i++;
  return i;
}

/** Parses one opening tag at `lt`, respecting quoted attribute values. Returns undefined when it is not a tag. */
function parseTag(source: string, lt: number, limit: number): TagInfo | undefined {
  let i = lt + 1;
  if (i >= limit || !/[A-Za-z]/.test(source[i]!)) return undefined;
  const nameStart = i;
  i = readTagName(source, i);
  if (i >= limit) return undefined;
  const name = source.slice(nameStart, i);
  const attrs: AttrInfo[] = [];
  while (i < limit) {
    while (i < limit && /\s/.test(source[i]!)) i++;
    if (i >= limit) return undefined;
    if (source[i] === ">") return { name, nameStart, end: i + 1, selfClosing: false, attrs };
    if (source[i] === "/" && source[i + 1] === ">") return { name, nameStart, end: i + 2, selfClosing: true, attrs };
    const attrStart = i;
    while (i < limit && !/[\s=>]/.test(source[i]!)) {
      if (source[i] === "/" && source[i + 1] === ">") break;
      i++;
    }
    if (i === attrStart) {
      i++;
      continue;
    }
    const attrName = source.slice(attrStart, i);
    let j = i;
    while (j < limit && /\s/.test(source[j]!)) j++;
    if (source[j] === "=") {
      j++;
      while (j < limit && /\s/.test(source[j]!)) j++;
      if (source[j] === '"' || source[j] === "'") {
        const quote = source[j]!;
        const valueStart = j + 1;
        const close = source.indexOf(quote, valueStart);
        if (close < 0 || close >= limit) {
          attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, limit), valueStart });
          return undefined;
        }
        attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, close), valueStart });
        i = close + 1;
      } else {
        const valueStart = j;
        while (j < limit && !/[\s>]/.test(source[j]!)) {
          if (source[j] === "/" && source[j + 1] === ">") break;
          j++;
        }
        attrs.push({ name: attrName, nameStart: attrStart, value: source.slice(valueStart, j), valueStart });
        i = j;
      }
    } else {
      attrs.push({ name: attrName, nameStart: attrStart });
    }
  }
  return undefined;
}

function findClosingTag(source: string, from: number, tag: string): { contentEnd: number; tagEnd: number } {
  let pos = from;
  while (pos < source.length) {
    const lt = source.indexOf("</", pos);
    if (lt < 0) break;
    const nameEnd = readTagName(source, lt + 2);
    if (source.slice(lt + 2, nameEnd).toLowerCase() === tag && (nameEnd >= source.length || /[\s>]/.test(source[nameEnd]!))) {
      const gt = source.indexOf(">", nameEnd);
      if (gt >= 0) return { contentEnd: lt, tagEnd: gt + 1 };
      break;
    }
    pos = lt + 2;
  }
  return { contentEnd: source.length, tagEnd: source.length };
}

/** Nested `<template>` tags (slots, `v-if` groups) close the outer block only when balanced. */
function findTemplateClose(source: string, from: number): { contentEnd: number; tagEnd: number } {
  let depth = 1;
  let i = from;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt < 0) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i = gt < 0 ? source.length : gt + 1;
      continue;
    }
    if (source.startsWith("</", lt)) {
      const nameEnd = readTagName(source, lt + 2);
      const name = source.slice(lt + 2, nameEnd).toLowerCase();
      const gt = source.indexOf(">", nameEnd);
      if (gt < 0) break;
      if (name === "template") {
        depth--;
        if (depth === 0) return { contentEnd: lt, tagEnd: gt + 1 };
      }
      i = gt + 1;
      continue;
    }
    const tag = parseTag(source, lt, source.length);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    if (tag.name.toLowerCase() === "template" && !tag.selfClosing) depth++;
    i = tag.end;
  }
  return { contentEnd: source.length, tagEnd: source.length };
}

function parseSfc(source: string): ParsedSfc {
  const blocks: SfcBlock[] = [];
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt < 0) break;
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i = gt < 0 ? source.length : gt + 1;
      continue;
    }
    if (source.startsWith("</", lt)) {
      const gt = source.indexOf(">", lt + 2);
      i = gt < 0 ? source.length : gt + 1;
      continue;
    }
    const tag = parseTag(source, lt, source.length);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    const name = tag.name.toLowerCase();
    if (tag.selfClosing) {
      blocks.push({ tag: name, attrs: tag.attrs, tagStart: lt, contentStart: tag.end, contentEnd: tag.end, tagEnd: tag.end, selfClosing: true });
      i = tag.end;
      continue;
    }
    const close = name === "template" ? findTemplateClose(source, tag.end) : findClosingTag(source, tag.end, name);
    blocks.push({ tag: name, attrs: tag.attrs, tagStart: lt, contentStart: tag.end, contentEnd: close.contentEnd, tagEnd: close.tagEnd, selfClosing: false });
    i = close.tagEnd;
  }
  const scripts = blocks.filter((block) => block.tag === "script" && !block.selfClosing);
  const template = blocks.find((block) => block.tag === "template" && !block.selfClosing);
  return { scripts, template };
}

function attrValue(block: SfcBlock, name: string): string | undefined {
  const attr = block.attrs.find((candidate) => candidate.name.toLowerCase() === name);
  return attr?.value;
}

function scriptUsesTsx(sfc: ParsedSfc): boolean {
  return sfc.scripts.some((block) => {
    const lang = (attrValue(block, "lang") ?? "").toLowerCase();
    return lang === "tsx" || lang === "jsx";
  });
}

const maskOutside = (text: string): string => text.replace(/[^\n]/g, " ");

/**
 * Replaces everything outside `<script>` blocks with spaces, keeping newlines and
 * length intact. The TypeScript/TSX grammar then parses only script code while
 * every node position still matches the original SFC.
 */
function maskScripts(source: string, scripts: SfcBlock[]): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const block of scripts) {
    if (block.contentStart < cursor) continue;
    parts.push(maskOutside(source.slice(cursor, block.contentStart)));
    parts.push(source.slice(block.contentStart, block.contentEnd));
    cursor = block.contentEnd;
  }
  parts.push(maskOutside(source.slice(cursor)));
  return parts.join("");
}

// --- Script-level helpers ----------------------------------------------------

interface RawDecl {
  name: string;
  kind: SymbolKind;
  range: Range;
  signature: string;
  doc?: string;
  modifiers?: string[];
}

interface ObjectMember {
  name: string;
  keyNode: Node;
  memberNode: Node;
  valueNode: Node | undefined;
  isMethod: boolean;
}

const FUNCTION_LIKE = new Set(["method_definition", "arrow_function", "function_expression", "function", "function_declaration", "generator_function"]);
const FUNCTION_VALUES = new Set(["arrow_function", "function_expression", "function", "method_definition"]);

function keyName(node: Node | null | undefined, source: string): string | undefined {
  if (!node) return undefined;
  if (node.type === "property_identifier" || node.type === "identifier" || node.type === "shorthand_property_identifier" || node.type === "private_property_identifier") {
    return source.slice(node.startIndex, node.endIndex);
  }
  if (node.type === "string") return stringValue(node, source);
  if (node.type === "number") return source.slice(node.startIndex, node.endIndex);
  return undefined;
}

function stringValue(node: Node | null | undefined, source: string): string | undefined {
  if (!node || node.type !== "string") return undefined;
  const raw = source.slice(node.startIndex, node.endIndex);
  if (!/^["']/.test(raw)) return undefined;
  const fragment = node.namedChild(0);
  if (fragment?.type === "string_fragment") return source.slice(fragment.startIndex, fragment.endIndex);
  return unquote(raw);
}

function objectMembers(object: Node, source: string): ObjectMember[] {
  const members: ObjectMember[] = [];
  for (let i = 0; i < object.namedChildCount; i++) {
    const child = object.namedChild(i);
    if (!child) continue;
    if (child.type === "pair") {
      const key = child.childForFieldName("key");
      const value = child.childForFieldName("value");
      const name = keyName(key, source);
      if (name && value) members.push({ name, keyNode: key ?? child, memberNode: child, valueNode: value, isMethod: false });
    } else if (child.type === "method_definition") {
      const nameNode = child.childForFieldName("name");
      const name = keyName(nameNode, source);
      if (name) members.push({ name, keyNode: nameNode ?? child, memberNode: child, valueNode: child, isMethod: true });
    } else if (child.type === "shorthand_property_identifier") {
      const name = source.slice(child.startIndex, child.endIndex);
      members.push({ name, keyNode: child, memberNode: child, valueNode: child, isMethod: false });
    }
  }
  return members;
}

function unwrapParens(node: Node): Node {
  let current = node;
  while (current.type === "parenthesized_expression") {
    const inner = current.namedChild(0);
    if (!inner) break;
    current = inner;
  }
  return current;
}

function functionBodyOf(node: Node | undefined): Node | undefined {
  if (!node || !FUNCTION_LIKE.has(node.type)) return undefined;
  return node.childForFieldName("body") ?? undefined;
}

function memberSignature(member: ObjectMember, source: string): string {
  const body = functionBodyOf(member.valueNode);
  const end = body?.startIndex ?? member.memberNode.endIndex;
  return firstLine(source.slice(member.memberNode.startIndex, end));
}

function defaultExportValue(root: Node): Node | undefined {
  for (let i = 0; i < root.namedChildCount; i++) {
    const child = root.namedChild(i);
    if (child?.type === "export_statement") {
      const value = child.childForFieldName("value");
      if (value) return value;
    }
  }
  return undefined;
}

function optionsObjectOf(value: Node, source: string): Node | undefined {
  const inner = unwrapParens(value);
  if (inner.type === "object") return inner;
  if (inner.type === "as_expression" || inner.type === "satisfies_expression") {
    const expression = inner.childForFieldName("expression") ?? inner.namedChild(0);
    return expression && expression.id !== inner.id ? optionsObjectOf(expression, source) : undefined;
  }
  if (inner.type === "call_expression") {
    const callee = inner.childForFieldName("function");
    const name = callee ? source.slice(callee.startIndex, callee.endIndex).trim() : "";
    if (!/(?:^|\.)(defineComponent|extend)$/.test(name)) return undefined;
    const args = inner.childForFieldName("arguments");
    if (!args) return undefined;
    for (let i = 0; i < args.namedChildCount; i++) {
      const arg = args.namedChild(i);
      if (!arg) continue;
      const unwrapped = unwrapParens(arg);
      if (unwrapped.type === "object") return unwrapped;
    }
  }
  return undefined;
}

function returnedObjects(fn: Node): Node[] {
  const body = functionBodyOf(fn);
  if (!body) return [];
  const direct = unwrapParens(body);
  if (direct.type === "object") return [direct];
  if (body.type !== "statement_block") return [];
  const objects: Node[] = [];
  const visit = (node: Node): void => {
    if (node.type === "return_statement") {
      const arg = node.namedChild(0);
      if (arg) {
        const unwrapped = unwrapParens(arg);
        if (unwrapped.type === "object") objects.push(unwrapped);
      }
      return;
    }
    if (FUNCTION_LIKE.has(node.type)) return;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) visit(child);
    }
  };
  visit(body);
  return objects;
}

function returnedDecls(fn: Node, source: string): RawDecl[] {
  const decls: RawDecl[] = [];
  for (const object of returnedObjects(fn)) {
    for (const member of objectMembers(object, source)) {
      const isFunction = member.isMethod || (member.valueNode !== undefined && FUNCTION_VALUES.has(member.valueNode.type));
      decls.push({
        name: member.name,
        kind: isFunction ? "method" : "property",
        range: rangeOf(member.memberNode),
        signature: memberSignature(member, source),
        doc: docCommentAbove(member.memberNode, source),
      });
    }
  }
  return decls;
}

function collectOptions(root: Node, source: string): { name?: string; members: RawDecl[] } {
  const result: { name?: string; members: RawDecl[] } = { members: [] };
  const exported = defaultExportValue(root);
  if (!exported) return result;
  const object = optionsObjectOf(exported, source);
  if (!object) return result;
  for (const entry of objectMembers(object, source)) {
    switch (entry.name) {
      case "name": {
        const name = stringValue(entry.valueNode, source);
        if (name) result.name = name;
        break;
      }
      case "methods": {
        const obj = entry.valueNode ? unwrapParens(entry.valueNode) : undefined;
        if (obj?.type !== "object") break;
        for (const member of objectMembers(obj, source)) {
          result.members.push({
            name: member.name,
            kind: "method",
            range: rangeOf(member.memberNode),
            signature: memberSignature(member, source),
            doc: docCommentAbove(member.memberNode, source),
          });
        }
        break;
      }
      case "computed": {
        const obj = entry.valueNode ? unwrapParens(entry.valueNode) : undefined;
        if (obj?.type !== "object") break;
        for (const member of objectMembers(obj, source)) {
          result.members.push({
            name: member.name,
            kind: "property",
            range: rangeOf(member.memberNode),
            signature: memberSignature(member, source),
            doc: docCommentAbove(member.memberNode, source),
          });
        }
        break;
      }
      case "props": {
        const value = entry.valueNode ? unwrapParens(entry.valueNode) : undefined;
        if (!value) break;
        if (value.type === "array") {
          for (let i = 0; i < value.namedChildCount; i++) {
            const item = value.namedChild(i);
            if (item?.type !== "string") continue;
            const name = stringValue(item, source);
            if (name) {
              result.members.push({
                name,
                kind: "property",
                range: rangeOf(item),
                signature: firstLine(source.slice(item.startIndex, item.endIndex)),
              });
            }
          }
        } else if (value.type === "object") {
          for (const member of objectMembers(value, source)) {
            result.members.push({
              name: member.name,
              kind: "property",
              range: rangeOf(member.memberNode),
              signature: memberSignature(member, source),
              doc: docCommentAbove(member.memberNode, source),
            });
          }
        }
        break;
      }
      case "data":
      case "setup": {
        if (entry.valueNode) result.members.push(...returnedDecls(entry.valueNode, source));
        break;
      }
      default:
        break;
    }
  }
  return result;
}

function collectMacros(root: Node, source: string): { name?: string; props: RawDecl[] } {
  const result: { name?: string; props: RawDecl[] } = { props: [] };
  const seen = new Set<string>();
  const localTypes = new Map<string, Node[]>();
  const visitTypes = (node: Node): void => {
    if (node.type === "interface_declaration" || node.type === "type_alias_declaration") {
      const nameNode = node.childForFieldName("name");
      const container = node.type === "interface_declaration" ? node.childForFieldName("body") : node.childForFieldName("value");
      const name = nameNode ? source.slice(nameNode.startIndex, nameNode.endIndex) : "";
      if (name && container && (container.type === "interface_body" || container.type === "object_type")) {
        const members: Node[] = [];
        for (let i = 0; i < container.namedChildCount; i++) {
          const member = container.namedChild(i);
          if (member?.type === "property_signature") members.push(member);
        }
        localTypes.set(name, members);
      }
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) visitTypes(child);
    }
  };
  visitTypes(root);
  const visit = (node: Node): void => {
    if (node.type === "call_expression") {
      const callee = node.childForFieldName("function");
      const calleeName = callee ? source.slice(callee.startIndex, callee.endIndex).trim() : "";
      const last = calleeName.split(".").at(-1) ?? "";
      if (last === "defineProps") collectDefineProps(node, source, result.props, seen, localTypes);
      else if (last === "defineOptions") collectDefineOptions(node, source, result);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) visit(child);
    }
  };
  visit(root);
  return result;
}

function collectDefineProps(call: Node, source: string, props: RawDecl[], seen: Set<string>, localTypes: Map<string, Node[]>): void {
  const add = (name: string | undefined, node: Node, signature?: string): void => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    props.push({
      name,
      kind: "property",
      range: rangeOf(node),
      signature: signature ?? firstLine(source.slice(node.startIndex, node.endIndex)),
    });
  };
  const addObjectType = (type: Node): void => {
    for (let j = 0; j < type.namedChildCount; j++) {
      const member = type.namedChild(j);
      if (member?.type !== "property_signature") continue;
      add(keyName(member.childForFieldName("name"), source), member, firstLine(source.slice(member.startIndex, member.endIndex)));
    }
  };
  // `defineProps<{ title: string; count?: number }>()`, plus local `interface` / `type` references.
  const typeArgs = call.childForFieldName("type_arguments");
  if (typeArgs) {
    for (let i = 0; i < typeArgs.namedChildCount; i++) {
      const type = typeArgs.namedChild(i);
      if (!type) continue;
      if (type.type === "object_type") {
        addObjectType(type);
        continue;
      }
      const reference = type.type === "generic_type" ? type.childForFieldName("name") : type;
      if (reference?.type === "type_identifier") {
        const name = source.slice(reference.startIndex, reference.endIndex);
        for (const member of localTypes.get(name) ?? []) {
          add(keyName(member.childForFieldName("name"), source), member, firstLine(source.slice(member.startIndex, member.endIndex)));
        }
      }
    }
  }
  // `defineProps(['title'])` and `defineProps({ title: String })`
  const args = call.childForFieldName("arguments");
  if (args) {
    for (let i = 0; i < args.namedChildCount; i++) {
      const arg = args.namedChild(i);
      if (!arg) continue;
      if (arg.type === "array") {
        for (let j = 0; j < arg.namedChildCount; j++) {
          const item = arg.namedChild(j);
          if (item?.type !== "string") continue;
          add(stringValue(item, source), item, firstLine(source.slice(item.startIndex, item.endIndex)));
        }
      } else if (arg.type === "object") {
        for (const member of objectMembers(arg, source)) {
          add(member.name, member.memberNode, memberSignature(member, source));
        }
      }
    }
  }
}

function collectDefineOptions(call: Node, source: string, result: { name?: string }): void {
  const args = call.childForFieldName("arguments");
  if (!args) return;
  for (let i = 0; i < args.namedChildCount; i++) {
    const arg = args.namedChild(i);
    if (arg?.type !== "object") continue;
    for (const member of objectMembers(arg, source)) {
      if (member.name !== "name") continue;
      const name = stringValue(member.valueNode, source);
      if (name) result.name ??= name;
    }
  }
}

function pascalCase(value: string): string {
  return value
    .split(/[^A-Za-z0-9$]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");
}

function resolveComponentName(explicit: string | undefined, path: string | undefined): string | undefined {
  const cleaned = explicit?.trim();
  if (cleaned) {
    if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) return cleaned;
    const pascal = pascalCase(cleaned);
    if (/^[A-Za-z_$][\w$]*$/.test(pascal)) return pascal;
  }
  if (!path) return undefined;
  const parts = path.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  const stem = base.replace(/\.[^.]+$/, "");
  let raw = stem;
  if (stem.toLowerCase() === "index" && parts.length >= 2) raw = parts[parts.length - 2]!;
  const name = pascalCase(raw);
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined;
}

function fileEnd(source: string): Position {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: source.slice(lineStart).replace(/\r$/, "").length + 1 };
}

function componentSymbol(name: string, source: string): SymbolDef {
  return {
    name,
    kind: "object",
    container: "",
    qualifiedName: name,
    range: { start: { line: 1, column: 1 }, end: fileEnd(source) },
    signature: `component ${name}`,
    modifiers: [],
  };
}

function collectImportBindings(root: Node, source: string): Set<string> {
  const names = new Set<string>();
  const collectClause = (node: Node): void => {
    if (node.type === "identifier") {
      names.add(source.slice(node.startIndex, node.endIndex));
      return;
    }
    if (node.type === "namespace_import") {
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child?.type === "identifier") names.add(source.slice(child.startIndex, child.endIndex));
      }
      return;
    }
    if (node.type === "import_specifier") {
      const binding = node.childForFieldName("alias") ?? node.childForFieldName("name");
      if (binding?.type === "identifier") names.add(source.slice(binding.startIndex, binding.endIndex));
      return;
    }
    if (node.type === "import_clause" || node.type === "named_imports") {
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child) collectClause(child);
      }
    }
  };
  const visit = (node: Node): void => {
    if (node.type === "import_statement") {
      for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child?.type === "import_clause") collectClause(child);
      }
      return;
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) visit(child);
    }
  };
  visit(root);
  return names;
}

function rangeContains(outer: Range, point: Position): boolean {
  const afterStart = point.line > outer.start.line || (point.line === outer.start.line && point.column >= outer.start.column);
  const beforeEnd = point.line < outer.end.line || (point.line === outer.end.line && point.column < outer.end.column);
  return afterStart && beforeEnd;
}

function rangeSpan(range: Range): number {
  return range.end.line - range.start.line;
}

/** Attributes refs inside Options API / macro members to those members so call trees can expand them. */
function attributeMemberRefs(refs: Ref[], members: SymbolDef[], container: string): void {
  if (members.length === 0) return;
  const ordered = [...members].sort((a, b) => rangeSpan(a.range) - rangeSpan(b.range));
  for (const ref of refs) {
    if (ref.container !== container) continue;
    if (ref.kind !== "call" && ref.kind !== "new" && ref.kind !== "value") continue;
    const owner = ordered.find((member) => rangeContains(member.range, ref.range.start));
    if (owner) ref.container = owner.qualifiedName;
  }
}

// --- Template scanning -------------------------------------------------------

type EmitRef = (name: string, kind: RefKind, start: number, end: number, receiver?: string) => void;

interface TemplateRefDraft {
  name: string;
  kind: RefKind;
  start: number;
  end: number;
  receiver: string;
}

const JS_KEYWORDS = new Set([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum",
  "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "let", "new", "null",
  "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
]);

const VALUE_END_KEYWORDS = new Set(["this", "true", "false", "null"]);

// HTML void elements never have a closing tag, so a `v-for` on one must not leak its locals.
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

// Hyphenated legacy SVG element names that are not components.
const NON_COMPONENT_HYPHENS = new Set([
  "annotation-xml", "color-profile", "font-face", "font-face-format", "font-face-name", "font-face-src", "font-face-uri", "missing-glyph",
]);

function componentRefName(tag: string): string | undefined {
  if (/^[A-Z]/.test(tag)) return tag;
  if (tag.includes("-") && !NON_COMPONENT_HYPHENS.has(tag.toLowerCase())) {
    const name = tag
      .split("-")
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join("");
    return /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined;
  }
  return undefined;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[\w$]/.test(ch);
}

function skipQuoted(expr: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "\\") i += 2;
    else if (ch === quote) return i + 1;
    else i++;
  }
  return expr.length;
}

function skipRegex(expr: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "\\") i += 2;
    else if (ch === "[") { inClass = true; i++; }
    else if (ch === "]") { inClass = false; i++; }
    else if (ch === "/" && !inClass) {
      i++;
      while (i < expr.length && /[a-z]/i.test(expr[i]!)) i++;
      return i;
    } else i++;
  }
  return expr.length;
}

function findMatchingBrace(expr: string, open: number): number {
  let depth = 1;
  let i = open + 1;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "'" || ch === '"') {
      i = skipQuoted(expr, i, ch);
      continue;
    }
    if (ch === "`") {
      i = skipTemplateRaw(expr, i);
      continue;
    }
    if (ch === "/" && expr[i + 1] === "/") {
      const nl = expr.indexOf("\n", i + 2);
      i = nl < 0 ? expr.length : nl + 1;
      continue;
    }
    if (ch === "/" && expr[i + 1] === "*") {
      const end = expr.indexOf("*/", i + 2);
      i = end < 0 ? expr.length : end + 2;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function skipTemplateRaw(expr: string, start: number): number {
  let i = start + 1;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "\\") i += 2;
    else if (ch === "`") return i + 1;
    else if (ch === "$" && expr[i + 1] === "{") {
      const close = findMatchingBrace(expr, i + 1);
      if (close < 0) return expr.length;
      i = close + 1;
    } else i++;
  }
  return expr.length;
}

/** Textual receiver of `obj.method` at `identStart` (`obj` in `a.b.c` it is `a.b`). */
function memberReceiver(expr: string, identStart: number): string {
  let end = identStart - 1;
  while (end >= 0 && /\s/.test(expr[end]!)) end--;
  if (expr[end] !== ".") return "";
  const cursor = end;
  let start = end;
  let dot = cursor;
  while (true) {
    let j = dot - 1;
    if (j >= 0 && expr[j] === "?") j--;
    while (j >= 0 && /\s/.test(expr[j]!)) j--;
    const segEnd = j + 1;
    while (j >= 0 && /[\w$]/.test(expr[j]!)) j--;
    const segStart = j + 1;
    if (segStart === segEnd) break;
    start = segStart;
    let k = j;
    while (k >= 0 && /\s/.test(expr[k]!)) k--;
    if (k >= 0 && expr[k] === ".") {
      dot = k;
      continue;
    }
    break;
  }
  return expr.slice(start, end).replace(/[\s?]+/g, "");
}

/** Extracts identifier / call references from a JavaScript expression embedded in a template. */
function scanJsExpression(expr: string, absStart: number, emit: EmitRef, isLocal: (name: string) => boolean): void {
  const n = expr.length;
  let i = 0;
  let braceDepth = 0;
  let prevSig = "";
  let regexAllowed = true;
  const emitIdent = (name: string, kind: RefKind, start: number, length: number, receiver = ""): void => {
    if (isLocal(name)) return;
    emit(name, kind, absStart + start, absStart + start + length, receiver);
  };
  while (i < n) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(expr, i, ch);
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(expr, i, absStart, emit, isLocal);
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (ch === "/") {
      const next = expr[i + 1];
      if (next === "/") {
        const nl = expr.indexOf("\n", i + 2);
        i = nl < 0 ? n : nl + 1;
        continue;
      }
      if (next === "*") {
        const end = expr.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (regexAllowed) {
        i = skipRegex(expr, i);
        prevSig = "v";
        regexAllowed = false;
        continue;
      }
      i++;
      prevSig = "/";
      regexAllowed = true;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] ?? ""))) {
      i++;
      while (i < n && /[0-9a-fA-FxXoObBn_.]/.test(expr[i]!)) i++;
      while (i < n && /[eE]/.test(expr[i - 1]!) && /[+-]/.test(expr[i]!)) {
        i++;
        while (i < n && /[0-9]/.test(expr[i]!)) i++;
      }
      prevSig = "v";
      regexAllowed = false;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < n && isIdentPart(expr[j]!)) j++;
      const word = expr.slice(i, j);
      const prev = prevSig;
      let k = j;
      while (k < n && /\s/.test(expr[k]!)) k++;
      const nextChar = expr[k] ?? "";
      if (prev === ".") {
        if (nextChar === "(") {
          const receiver = memberReceiver(expr, i);
          if (receiver) emitIdent(word, "call", i, word.length, receiver);
        }
        prevSig = "v";
        regexAllowed = false;
        i = j;
        continue;
      }
      if (JS_KEYWORDS.has(word)) {
        prevSig = "k";
        regexAllowed = !VALUE_END_KEYWORDS.has(word);
        i = j;
        continue;
      }
      const isKey = braceDepth > 0 && (prev === "{" || prev === ",") && nextChar === ":";
      if (isKey) {
        prevSig = "v";
        regexAllowed = false;
        i = j;
        continue;
      }
      emitIdent(word, nextChar === "(" ? "call" : "value", i, word.length);
      prevSig = "v";
      regexAllowed = false;
      i = j;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      prevSig = "{";
      regexAllowed = true;
      i++;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      prevSig = "v";
      regexAllowed = false;
      i++;
      continue;
    }
    if (ch === ")" || ch === "]") {
      prevSig = "v";
      regexAllowed = false;
      i++;
      continue;
    }
    if (ch === "?") {
      if (expr[i + 1] === ".") {
        prevSig = ".";
        i += 2;
        regexAllowed = true;
        continue;
      }
      prevSig = "?";
      regexAllowed = true;
      i++;
      continue;
    }
    if (ch === ".") {
      if (expr[i + 1] === "." && expr[i + 2] === ".") {
        i += 3;
        regexAllowed = true;
        continue;
      }
      prevSig = ".";
      regexAllowed = true;
      i++;
      continue;
    }
    prevSig = ch;
    regexAllowed = !/[)\]}v]/.test(ch);
    i++;
  }
}

function skipTemplate(expr: string, start: number, absStart: number, emit: EmitRef, isLocal: (name: string) => boolean): number {
  let i = start + 1;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (ch === "\\") i += 2;
    else if (ch === "`") return i + 1;
    else if (ch === "$" && expr[i + 1] === "{") {
      const close = findMatchingBrace(expr, i + 1);
      if (close < 0) return expr.length;
      scanJsExpression(expr.slice(i + 2, close), absStart + i + 2, emit, isLocal);
      i = close + 1;
    } else i++;
  }
  return expr.length;
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipQuoted(text, i, ch);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  parts.push(text.slice(start));
  return parts;
}

function findTopLevelChar(text: string, target: string): number {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipQuoted(text, i, ch);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === target && depth === 0) return i;
    i++;
  }
  return -1;
}

/** Names bound by a v-for / v-slot binding pattern (`item`, `(item, index)`, `{ id, row }`). */
function parseBindingPattern(text: string, out: string[]): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("...")) return parseBindingPattern(trimmed.slice(3), out);
  for (const part of splitTopLevel(trimmed, ",")) {
    const piece = part.trim();
    if (!piece) continue;
    if ((piece.startsWith("(") && piece.endsWith(")")) || (piece.startsWith("[") && piece.endsWith("]"))) {
      parseBindingPattern(piece.slice(1, -1), out);
    } else if (piece.startsWith("{") && piece.endsWith("}")) {
      for (const rawEntry of splitTopLevel(piece.slice(1, -1), ",")) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        if (entry.startsWith("...")) {
          parseBindingPattern(entry.slice(3), out);
          continue;
        }
        const colon = findTopLevelChar(entry, ":");
        if (colon >= 0) {
          const target = entry.slice(colon + 1);
          const eq = findTopLevelChar(target, "=");
          parseBindingPattern(eq >= 0 ? target.slice(0, eq) : target, out);
        } else {
          const eq = findTopLevelChar(entry, "=");
          parseBindingPattern(eq >= 0 ? entry.slice(0, eq) : entry, out);
        }
      }
    } else {
      const eq = findTopLevelChar(piece, "=");
      const name = (eq >= 0 ? piece.slice(0, eq) : piece).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name) && !JS_KEYWORDS.has(name)) out.push(name);
    }
  }
}

function parseVFor(value: string): { locals: string[]; rhsStart: number } | undefined {
  const match = /\s+(?:in|of)\s+/.exec(value);
  if (!match) return undefined;
  const locals: string[] = [];
  parseBindingPattern(value.slice(0, match.index), locals);
  return { locals, rhsStart: match.index + match[0].length };
}

function scanEventHandler(value: string, valueStart: number, emit: EmitRef, isLocal: (name: string) => boolean): void {
  const lead = value.length - value.trimStart().length;
  const trimmed = value.trim();
  if (!trimmed) return;
  if (/^[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*$/.test(trimmed)) {
    const ids = [...trimmed.matchAll(/[A-Za-z_$][\w$]*/g)];
    const first = ids[0];
    const last = ids[ids.length - 1];
    if (!first || !last) return;
    const base = valueStart + lead;
    if (ids.length > 1) {
      const name = first[0];
      if (!isLocal(name)) emit(name, "value", base + (first.index ?? 0), base + (first.index ?? 0) + name.length);
    }
    const name = last[0];
    const receiver = ids.length > 1 ? trimmed.slice(0, last.index).replace(/\s+/g, "").replace(/[?.]+$/, "") : "";
    if (!isLocal(name)) emit(name, "call", base + (last.index ?? 0), base + (last.index ?? 0) + name.length, receiver);
    return;
  }
  scanJsExpression(value, valueStart, emit, isLocal);
}

function isExpressionAttrName(name: string): boolean {
  if (name.startsWith(":") || name.startsWith(".")) return true;
  const lower = name.toLowerCase();
  if (!lower.startsWith("v-")) return false;
  if (lower === "v-for" || lower === "v-slot" || lower.startsWith("v-slot:") || lower === "v-pre" || lower === "v-once" || lower === "v-cloak" || lower === "v-else") {
    return false;
  }
  return true;
}

function scanTemplate(source: string, block: SfcBlock): TemplateRefDraft[] {
  const drafts: TemplateRefDraft[] = [];
  const frames: Array<{ tag: string; names: string[] }> = [];
  const end = block.contentEnd;
  const isLocal = (name: string): boolean => frames.some((frame) => frame.names.includes(name));
  const emit: EmitRef = (name, kind, start, finish, receiver = "") => {
    if (isLocal(name)) return;
    drafts.push({ name, kind, start, end: finish, receiver });
  };
  const popFrames = (tag: string): void => {
    while (frames.length > 0) {
      const frame = frames.pop()!;
      if (frame.tag === tag) break;
    }
  };
  let pos = block.contentStart;
  while (pos < end) {
    const ch = source[pos]!;
    if (ch === "<") {
      if (source.startsWith("<!--", pos)) {
        const close = source.indexOf("-->", pos + 4);
        pos = close < 0 || close + 3 > end ? end : close + 3;
        continue;
      }
      if (source.startsWith("</", pos)) {
        const nameStart = pos + 2;
        const nameEnd = readTagName(source, nameStart);
        const tag = source.slice(nameStart, nameEnd).toLowerCase();
        const gt = source.indexOf(">", nameEnd);
        pos = gt < 0 || gt >= end ? end : gt + 1;
        popFrames(tag);
        continue;
      }
      const tag = parseTag(source, pos, end);
      if (!tag) {
        pos++;
        continue;
      }
      const lower = tag.name.toLowerCase();
      const component = componentRefName(tag.name);
      if (component) emit(component, "value", tag.nameStart, tag.nameStart + tag.name.length);
      // First pass: v-for / v-slot declare bindings that are visible on this tag's other attributes and children.
      const declared: string[] = [];
      for (const attr of tag.attrs) {
        const attrLower = attr.name.toLowerCase();
        if (attrLower === "v-for" && attr.value !== undefined && attr.valueStart !== undefined) {
          const parsed = parseVFor(attr.value);
          if (parsed) {
            declared.push(...parsed.locals);
            scanJsExpression(attr.value.slice(parsed.rhsStart), attr.valueStart + parsed.rhsStart, emit, isLocal);
          } else {
            scanJsExpression(attr.value, attr.valueStart, emit, isLocal);
          }
        } else if ((attrLower === "v-slot" || attrLower.startsWith("v-slot:") || attr.name.startsWith("#")) && attr.value !== undefined) {
          parseBindingPattern(attr.value, declared);
        }
      }
      const closesOnSelf = tag.selfClosing || VOID_ELEMENTS.has(lower);
      frames.push({ tag: lower, names: declared });
      // Second pass: expression attributes see the bindings declared above.
      for (const attr of tag.attrs) {
        const name = attr.name;
        const attrLower = name.toLowerCase();
        const bracket = /\[([^\]]+)\]/.exec(name);
        if (bracket) {
          const inner = bracket[1]!;
          const offset = attr.nameStart + bracket.index + 1;
          scanJsExpression(inner, offset, emit, isLocal);
        }
        if (attrLower === "v-for" || attrLower === "v-slot" || attrLower.startsWith("v-slot:") || name.startsWith("#")) continue;
        if (attr.value === undefined || attr.valueStart === undefined) continue;
        if (name.startsWith("@") || attrLower.startsWith("v-on:")) {
          scanEventHandler(attr.value, attr.valueStart, emit, isLocal);
        } else if (isExpressionAttrName(name)) {
          scanJsExpression(attr.value, attr.valueStart, emit, isLocal);
        }
      }
      if (closesOnSelf) frames.pop();
      pos = tag.end;
      continue;
    }
    if (ch === "{" && source[pos + 1] === "{") {
      const close = source.indexOf("}}", pos + 2);
      if (close < 0 || close > end) {
        pos += 2;
        continue;
      }
      scanJsExpression(source.slice(pos + 2, close), pos + 2, emit, isLocal);
      pos = close + 2;
      continue;
    }
    pos++;
  }
  return drafts;
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function positionAt(starts: number[], index: number): Position {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid]! <= index) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: index - starts[low]! + 1 };
}

// --- Extractor ---------------------------------------------------------------

function extractVue(tree: Tree, source: string, path: string | undefined): FileIndexData {
  const sfc = parseSfc(source);
  const base = (scriptUsesTsx(sfc) ? tsxExtractor : typescriptExtractor).extract(tree, source);
  const root = tree.rootNode;

  const options = collectOptions(root, source);
  const macros = collectMacros(root, source);
  const componentName = resolveComponentName(macros.name ?? options.name, path);

  let symbols = base.symbols;
  let refs = base.refs;
  let componentQName = "";

  if (componentName) {
    componentQName = componentName;
    const existing = symbols.find((symbol) => symbol.container === "" && symbol.name.toLowerCase() === componentName.toLowerCase());
    if (existing) {
      componentQName = existing.qualifiedName;
      const existingQ = existing.qualifiedName;
      const mapped = new Map<string, string>();
      symbols = symbols.map((symbol) => {
        if (symbol === existing || symbol.container === existingQ || symbol.container.startsWith(`${existingQ}.`)) {
          mapped.set(symbol.qualifiedName, symbol.qualifiedName);
          return symbol;
        }
        const qualifiedName = `${componentQName}.${symbol.qualifiedName}`;
        mapped.set(symbol.qualifiedName, qualifiedName);
        return { ...symbol, container: symbol.container ? `${componentQName}.${symbol.container}` : componentQName, qualifiedName };
      });
      refs = refs.map((ref) => ({
        ...ref,
        container: remapContainer(ref.container, mapped, componentQName, existingQ),
      }));
    } else {
      const mapped = new Map<string, string>();
      const remapped = symbols.map((symbol) => {
        const qualifiedName = `${componentQName}.${symbol.qualifiedName}`;
        mapped.set(symbol.qualifiedName, qualifiedName);
        return { ...symbol, container: symbol.container ? `${componentQName}.${symbol.container}` : componentQName, qualifiedName };
      });
      symbols = [componentSymbol(componentQName, source), ...remapped];
      refs = refs.map((ref) => ({
        ...ref,
        container: remapContainer(ref.container, mapped, componentQName),
      }));
    }
  }

  const added: SymbolDef[] = [];
  const seen = new Set(symbols.map((symbol) => `${symbol.container.toLowerCase()}\u0000${symbol.name.toLowerCase()}`));
  const addMember = (decl: RawDecl): void => {
    const key = `${componentQName.toLowerCase()}\u0000${decl.name.toLowerCase()}`;
    if (!decl.name || seen.has(key)) return;
    seen.add(key);
    const symbol: SymbolDef = {
      name: decl.name,
      kind: decl.kind,
      container: componentQName,
      qualifiedName: componentQName ? `${componentQName}.${decl.name}` : decl.name,
      range: decl.range,
      signature: decl.signature,
      ...(decl.doc ? { doc: decl.doc } : {}),
      modifiers: decl.modifiers ?? [],
    };
    symbols.push(symbol);
    added.push(symbol);
  };
  for (const member of options.members) addMember(member);
  for (const prop of macros.props) addMember(prop);
  attributeMemberRefs(refs, added, componentQName);

  const templateRefs: Ref[] = [];
  if (sfc.template) {
    const candidates = new Set<string>();
    for (const symbol of symbols) candidates.add(symbol.name);
    if (componentName) candidates.add(componentName);
    if (componentQName) candidates.add(componentQName);
    for (const binding of collectImportBindings(root, source)) candidates.add(binding);
    const lineStarts = buildLineStarts(source);
    for (const draft of scanTemplate(source, sfc.template)) {
      if (!candidates.has(draft.name)) continue;
      templateRefs.push({
        name: draft.name,
        kind: draft.kind,
        range: { start: positionAt(lineStarts, draft.start), end: positionAt(lineStarts, draft.end) },
        receiver: draft.receiver,
        container: componentQName,
      });
    }
  }

  return { lang: "vue", package: "", symbols, refs: [...refs, ...templateRefs], imports: base.imports };
}

function remapContainer(container: string, mapped: Map<string, string>, componentQName: string, existingQ?: string): string {
  if (container === "") return componentQName;
  const known = mapped.get(container);
  if (known !== undefined) return known;
  if (existingQ && container === existingQ) return existingQ;
  return `${componentQName}.${container}`;
}

export const vueExtractor: LanguageExtractor = {
  lang: "vue",
  extensions: ["vue"],
  grammarFile: TS_GRAMMAR,
  prepare(source): PreparedSource {
    const sfc = parseSfc(source);
    return { source: maskScripts(source, sfc.scripts), grammarFile: scriptUsesTsx(sfc) ? TSX_GRAMMAR : TS_GRAMMAR };
  },
  extract(tree, source, path) {
    return extractVue(tree, source, path);
  },
};
