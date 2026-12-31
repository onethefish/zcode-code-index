import { dirname, posix } from "node:path";
import type { RefKind, SymbolKind } from "../extract/types.js";
import type { IndexStore, RefRow, SymbolRow } from "../index/store.js";
import { JavaLookup } from "./java.js";

const CALLABLE = new Set<SymbolKind>(["function", "method", "constructor"]);
const TYPE_LIKE = new Set<SymbolKind>(["class", "interface", "struct", "record", "enum", "annotation", "trait", "type", "type_alias", "namespace", "object"]);
const VALUE_LIKE = new Set<SymbolKind>(["variable", "constant", "property", "field", "function", "class", "enum", "object", "struct", "record", "interface"]);

export const isCallable = (symbol: SymbolRow) => CALLABLE.has(symbol.kind);
export const isTypeLike = (symbol: SymbolRow) => TYPE_LIKE.has(symbol.kind);

export type Confidence = "high" | "medium" | "low";

export interface SymbolLocator {
  id?: number;
  name?: string;
  /** Suffix of the container: `FileBasedIndexImpl` matches `com.intellij.util.indexing.FileBasedIndexImpl`. */
  container?: string;
  file?: string;
  line?: number;
  column?: number;
  kind?: SymbolKind;
}

export interface Resolution {
  candidate: SymbolRow;
  score: number;
  confidence: Confidence;
}

export interface RefContext {
  java?: JavaLookup;
  fileId: number;
  file: string;
  package: string;
  lang: string;
  imports: { module: string; items: string[] }[];
}

export interface ReferenceHit {
  fileId: number;
  file: string;
  line: number;
  column: number;
  kind: RefKind;
  receiver: string;
  container: string;
  confidence: Confidence;
}

export interface ReferencesResult {
  references: ReferenceHit[];
  files: number;
  truncated: boolean;
  /** Files naming the symbol in type position, without positions. */
  typeMentions: { file: string; count: number }[];
}

export interface CallEdge {
  file: string;
  line: number;
  column: number;
  kind: RefKind;
  receiver: string;
  confidence: Confidence;
}

export interface CallNode {
  /** null for references in file-level code (script, top-level initializers). */
  symbol: SymbolRow | null;
  file?: string;
  via: CallEdge[];
  children: CallNode[];
}

export function rangeCovers(symbol: SymbolRow, line: number, column?: number): boolean {
  return symbol.line <= line && symbol.endLine >= line &&
    (column === undefined || ((symbol.line !== line || column >= symbol.column) && (symbol.endLine !== line || column < symbol.endColumn)));
}

/** Declarations matching a locator, best first. */
export function locateSymbol(store: IndexStore, locator: SymbolLocator): SymbolRow[] {
  let candidates: SymbolRow[];
  if (locator.id !== undefined) {
    const byId = store.symbolById(locator.id);
    candidates = byId ? [byId] : [];
  } else if (locator.file && locator.line !== undefined) {
    const file = store.fileByPath(locator.file);
    const wanted = locator.name?.toLowerCase();
    const line = locator.line;
    const column = locator.column;
    candidates = file
      ? store.symbolsInFile(file.id).filter((symbol) => (!wanted || symbol.name.toLowerCase() === wanted) && rangeCovers(symbol, line, column))
      : [];
  } else if (locator.name) {
    candidates = store.symbolsByNameLower(locator.name.toLowerCase());
  } else {
    return [];
  }
  if (locator.kind) candidates = candidates.filter((symbol) => symbol.kind === locator.kind);
  if (locator.file) {
    const file = locator.file;
    candidates = candidates.filter((symbol) => symbol.file === file || (!posix.extname(file) && sameStem(symbol.file, file)));
  }
  if (locator.container) {
    const wanted = locator.container.toLowerCase();
    candidates = candidates.filter((symbol) => matchesContainer(symbol, wanted));
  }
  if (locator.file && locator.line !== undefined && !locator.name) {
    // Keep innermost declarations. Multiple siblings on one line still require disambiguation.
    const containers = new Set(candidates.map((symbol) => symbol.container));
    candidates = candidates.filter((outer) => !containers.has(outer.qualifiedName));
  }
  return candidates
    .map((symbol) => ({ symbol, score: rankScore(symbol, locator) }))
    .sort((a, b) => b.score - a.score || a.symbol.qualifiedName.localeCompare(b.symbol.qualifiedName))
    .map((entry) => entry.symbol);
}

function matchesContainer(symbol: SymbolRow, wanted: string): boolean {
  const container = symbol.container.toLowerCase();
  return container === wanted || container.endsWith(`.${wanted}`) || container.split(".").includes(wanted);
}

function rankScore(symbol: SymbolRow, locator: SymbolLocator): number {
  let score = 0;
  if (locator.name && symbol.name === locator.name) score += 4;
  if (locator.container && symbol.container.toLowerCase().endsWith(locator.container.toLowerCase())) score += 2;
  if (locator.file && symbol.file === locator.file) score += 3;
  if (locator.line !== undefined) score += rangeCovers(symbol, locator.line) ? 6 : -2;
  return score - symbol.qualifiedName.length / 1000;
}

export function contextFor(store: IndexStore, fileId: number, cache?: Map<number, RefContext>): RefContext {
  const cached = cache?.get(fileId);
  if (cached) return cached;
  const info = store.fileInfo(fileId);
  const context: RefContext = {
    fileId,
    file: info?.path ?? "",
    package: info?.package ?? "",
    lang: info?.lang ?? "",
    imports: store.importsOfFile(fileId),
  };
  cache?.set(fileId, context);
  return context;
}

function kindsForRef(kind: RefKind): Set<SymbolKind> | undefined {
  switch (kind) {
    case "call":
      return CALLABLE;
    case "new":
      return new Set<SymbolKind>(["class", "struct", "record", "constructor", "interface", "object", "enum"]);
    case "type":
    case "extends":
    case "implements":
    case "annotation":
      return TYPE_LIKE;
    case "value":
      return VALUE_LIKE;
    default:
      return undefined;
  }
}

function kindsForSymbol(kind: SymbolKind): RefKind[] {
  if (CALLABLE.has(kind)) return kind === "constructor" ? ["call", "new"] : ["call"];
  if (TYPE_LIKE.has(kind)) return ["new", "extends", "implements", "annotation", "value"];
  return ["value", "call"];
}

/**
 * Declarations a reference may point at, best first. Names alone are ambiguous, so
 * candidates are scored by what the referencing file can actually see: same file,
 * receiver type, imports and the package rules of the language family.
 */
export function resolveRef(store: IndexStore, ref: RefRow, context: RefContext, cache?: Map<number, RefContext>): Resolution[] {
  const javaCall = ref.kind === "call" && context.lang === "java";
  if (javaCall || (context.lang === "java" && (ref.kind === "extends" || ref.kind === "implements"))) {
    context.java ??= new JavaLookup(store, (id) => id === context.fileId ? context : contextFor(store, id, cache));
    const result = context.java.resolve(ref);
    if (result) return result;
  }
  const kinds = kindsForRef(ref.kind);
  let candidates = store.symbolsByNameLower(ref.name.toLowerCase());
  if (kinds) candidates = candidates.filter((symbol) => kinds.has(symbol.kind));
  if (context.lang === "java") candidates = candidates.filter((symbol) => symbol.name === ref.name);
  const scored = candidates
    .map((candidate) => ({ candidate, score: scoreCandidate(store, ref, candidate, context, cache) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.candidate.qualifiedName.localeCompare(b.candidate.qualifiedName));
  return scored.map((entry, index) => ({ ...entry, confidence: javaCall ? "low" : confidenceAt(scored, index) }));
}

function confidenceAt(scored: { score: number }[], index: number): Confidence {
  if (index > 0) return "low";
  const mine = scored[index]!.score;
  const rival = scored[index + 1]?.score ?? -Infinity;
  if (rival === -Infinity) return "high";
  return mine - rival >= 3 ? "high" : mine - rival >= 0.5 ? "medium" : "low";
}

function scoreCandidate(store: IndexStore, ref: RefRow, candidate: SymbolRow, context: RefContext, cache?: Map<number, RefContext>): number {
  const sameFile = candidate.fileId === ref.fileId;
  let score = sameFile ? 8 : 0;
  const receiver = ref.receiver;
  if (receiver && receiver !== "this" && receiver !== "super") {
    if (lastSegment(candidate.container) === lastSegment(receiver)) score += 4;
    if (candidate.kind === "method") score += 1;
  } else if (receiver === "this" || receiver === "super") {
    if (sameFile) score += 3;
  } else {
    if (candidate.kind === "function" || candidate.kind === "constructor") score += 1;
    if (candidate.kind === "method" && candidate.modifiers.includes("static")) score += 0.5;
  }
  return score + visibilityScore(store, ref, candidate, context, cache);
}

/** How visible the candidate is from the referencing file. Negative scores exclude it. */
function visibilityScore(store: IndexStore, ref: RefRow, candidate: SymbolRow, context: RefContext, cache?: Map<number, RefContext>): number {
  const candidateContext = contextFor(store, candidate.fileId, cache);
  const sameFile = candidate.fileId === ref.fileId;
  if (context.lang === "java" || context.lang === "kotlin") {
    if (context.package === candidateContext.package && (context.package !== "" || context.lang === candidateContext.lang)) return sameFile ? 0 : 3;
    const typeName = topTypeName(candidate, candidateContext.package);
    const imported = context.imports.some(
      (imp) =>
        imp.items.includes(typeName) || (imp.items.includes("*") && (imp.module === candidateContext.package || imp.module.endsWith(`.${typeName}`))),
    );
    // Java and Kotlin cannot name a type from another package without importing it.
    return imported ? 3 : -100;
  }
  if (context.lang === "go") {
    if (dirname(context.file) === dirname(candidateContext.file)) return sameFile ? 0 : 2;
    const pkg = candidateContext.package;
    const imported = context.imports.some((imp) => imp.items.includes(pkg) || lastSegment(imp.module) === pkg);
    if (!imported) return -100;
    return /^[A-Z]/.test(candidate.name) || candidate.kind === "method" ? 3 : -100;
  }
  // Module languages (TS/JS, Python): imports resolving to the candidate's file beat bare guesses;
  // a shared directory is a weaker hint.
  let score = 0;
  if (!sameFile && dirname(context.file) === dirname(candidateContext.file)) score += 2;
  for (const imp of context.imports) {
    if (matchesModulePath(context, candidateContext, imp.module)) {
      if (imp.items.includes("*")) return score + 5;
      if (imp.items.includes(candidate.name) || imp.items.includes(topTypeName(candidate, ""))) return score + 5;
    }
    if (imp.module.startsWith(".") && (imp.items.includes(candidate.name) || imp.items.includes(topTypeName(candidate, "")))) score = Math.max(score, 3);
  }
  return score;
}

function matchesModulePath(context: RefContext, candidateContext: RefContext, module: string): boolean {
  if (module.startsWith(".")) {
    const base = posix.normalize(posix.join(dirname(context.file), module));
    return (
      withExtensions(base).includes(candidateContext.file) ||
      ["/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.vue"].some((index) => `${base}${index}` === candidateContext.file)
    );
  }
  const fileSegments = candidateContext.file.split("/").filter(Boolean);
  const tail = module.split("/").filter(Boolean);
  if (tail.length > 0 && tail.every((segment, index) => fileSegments[fileSegments.length - tail.length + index] === segment)) return true;
  // Python: `from a.b import c` maps to .../a/b.py or .../a/b/__init__.py.
  const dotted = module.replace(/^\.+/, "").split(".");
  const fileStem = candidateContext.file.replace(/\/__init__\.py$|\.pyi?$|\/index\.(ts|js|tsx|jsx)$/, "").split("/").filter(Boolean);
  return dotted.length > 0 && dotted.every((segment, index) => fileStem[fileStem.length - dotted.length + index] === segment);
}

function withExtensions(base: string): string[] {
  return ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".mts", ".cts", ".vue"].map((extension) => `${base}${extension}`);
}

/** Name of the top-level type a declaration belongs to (`Bar` for `com.foo.Bar.Inner.m`), or the declaration itself. */
function topTypeName(candidate: SymbolRow, pkg: string): string {
  let container = candidate.container;
  if (pkg && container === pkg) return candidate.name;
  if (pkg && container.startsWith(`${pkg}.`)) container = container.slice(pkg.length + 1);
  return container === "" ? candidate.name : (container.split(".")[0] ?? candidate.name);
}

function lastSegment(text: string): string {
  return text.split(/[.\s]+/).filter(Boolean).at(-1) ?? text;
}

function sameStem(a: string, b: string): boolean {
  return a.replace(/\.[^.]+$/, "") === b.replace(/\.[^.]+$/, "");
}

export function referencesOf(store: IndexStore, symbol: SymbolRow, options: { limit?: number } = {}): ReferencesResult {
  const limit = options.limit ?? 200;
  const contexts = new Map<number, RefContext>();
  const refs = store.refsByName(symbol.name.toLowerCase(), kindsForSymbol(symbol.kind));
  const references: ReferenceHit[] = [];
  const files = new Set<number>();
  for (const ref of refs) {
    const resolutions = resolveRef(store, ref, contextFor(store, ref.fileId, contexts), contexts);
    const best = resolutions[0];
    if (!best || best.score < 0) continue;
    const mine = resolutions.find((entry) => entry.candidate.id === symbol.id);
    if (!mine || (mine.candidate.id !== best.candidate.id && mine.score < best.score - 1)) continue;
    references.push({
      fileId: ref.fileId,
      file: ref.file,
      line: ref.line,
      column: ref.column,
      kind: ref.kind,
      receiver: ref.receiver,
      container: ref.container,
      confidence: mine.candidate.id === best.candidate.id ? best.confidence : "low",
    });
    files.add(ref.fileId);
  }
  references.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return {
    references: references.slice(0, limit),
    files: files.size,
    truncated: references.length > limit,
    typeMentions: TYPE_LIKE.has(symbol.kind) ? relevantTypeMentions(store, symbol, contexts) : [],
  };
}

function relevantTypeMentions(store: IndexStore, symbol: SymbolRow, contexts: Map<number, RefContext>): { file: string; count: number }[] {
  const result: { file: string; count: number }[] = [];
  for (const mention of store.typeUsesByName(symbol.name.toLowerCase())) {
    const context = contextFor(store, mention.fileId, contexts);
    const pseudoRef: RefRow = {
      fileId: mention.fileId,
      file: mention.file,
      name: symbol.name,
      kind: "type",
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 0,
      receiver: "",
      container: "",
    };
    if (visibilityScore(store, pseudoRef, symbol, context, contexts) < 0) continue;
    // Without package rules the mention may name an unrelated class: require an import or the same file.
    if (mention.fileId !== symbol.fileId && !["java", "kotlin", "go"].includes(context.lang)) {
      const candidateContext = contextFor(store, symbol.fileId, contexts);
      const importsIt = context.imports.some(
        (imp) =>
          (imp.items.includes("*") || imp.items.includes(symbol.name)) &&
          matchesModulePath(context, candidateContext, imp.module),
      );
      if (!importsIt) continue;
    }
    result.push({ file: mention.file, count: mention.count });
  }
  return result.sort((a, b) => b.count - a.count).slice(0, 50);
}

/** The declaration a position sits in, or null for file-level code. */
export function enclosingSymbol(store: IndexStore, fileId: number, container: string, line: number): SymbolRow | null {
  if (container === "") return null;
  const covering = store.symbolCovering(fileId, container, line);
  if (covering) return covering;
  return store.symbolsByQualifiedName(container).find((symbol) => symbol.fileId === fileId) ?? null;
}

interface Edge {
  target: SymbolRow | null;
  fileLevel?: string;
  via: CallEdge[];
}

export function callTree(
  store: IndexStore,
  root: SymbolRow,
  direction: "incoming" | "outgoing",
  options: { depth?: number; maxNodes?: number; maxChildren?: number; maxOutgoingSites?: number } = {},
): { root: CallNode; nodes: number; truncated: boolean } {
  const depth = Math.min(options.depth ?? 2, 5);
  const maxNodes = Math.max(1, Math.min(Math.trunc(options.maxNodes ?? 200), 1000));
  const maxChildren = Math.min(options.maxChildren ?? 25, 100);
  const contexts = new Map<number, RefContext>();
  let nodes = 1;
  let truncated = false;

  const expand = (symbol: SymbolRow, level: number, ancestors: Set<number>): CallNode => {
    const node: CallNode = { symbol, via: [], children: [] };
    if (level >= depth) return node;
    const edges = new Map<string, Edge>();
    const addEdge = (key: string, target: SymbolRow | null, fileLevel: string | undefined, via: CallEdge): void => {
      const edge = edges.get(key) ?? { target, fileLevel, via: [] };
      if (edge.via.length < 3) edge.via.push(via);
      else truncated = true;
      edges.set(key, edge);
    };
    if (direction === "incoming") {
      const found = referencesOf(store, symbol, { limit: 400 });
      truncated ||= found.truncated;
      for (const reference of found.references) {
        if (reference.confidence === "low") continue;
        const caller = enclosingSymbol(store, reference.fileId, reference.container, reference.line);
        const via = { file: reference.file, line: reference.line, column: reference.column, kind: reference.kind, receiver: reference.receiver, confidence: reference.confidence };
        if (caller) addEdge(String(caller.id), caller, undefined, via);
        else addEdge(`${reference.fileId}:file`, null, reference.file, via);
      }
    } else {
      const limit = options.maxOutgoingSites;
      const sites = store.outgoingCallSites(symbol, limit === undefined ? undefined : limit + 1);
      if (limit !== undefined && sites.length > limit) {
        sites.pop();
        truncated = true;
      }
      for (const ref of sites) {
        const resolutions = resolveRef(store, ref, contextFor(store, ref.fileId, contexts), contexts);
        const best = resolutions[0];
        if (!best || best.score < 0) continue;
        const targets = best.confidence === "high" ? [best] : resolutions.filter((entry) => entry.score >= 0 && entry.score >= best.score - 1);
        if (targets.length > 2) truncated = true;
        for (const { candidate, confidence } of targets.slice(0, 2)) {
          addEdge(String(candidate.id), candidate, undefined, { file: ref.file, line: ref.line, column: ref.column, kind: ref.kind, receiver: ref.receiver, confidence });
        }
      }
    }
    const ordered = [...edges.values()].sort((a, b) => orderKey(a).localeCompare(orderKey(b)));
    for (const edge of ordered) {
      if (nodes >= maxNodes || node.children.length >= maxChildren) {
        truncated = true;
        break;
      }
      nodes++;
      if (!edge.target || ancestors.has(edge.target.id)) {
        // File-level and recursive leaves are visible nodes, too.
        node.children.push({ symbol: edge.target, file: edge.fileLevel, via: edge.via, children: [] });
        continue;
      }
      const child = expand(edge.target, level + 1, new Set([...ancestors, edge.target.id]));
      // Call sites live on the edge, i.e. on the child as seen from its parent.
      child.via = edge.via;
      node.children.push(child);
    }
    return node;
  };

  return { root: expand(root, 0, new Set([root.id])), nodes, truncated };
}

function orderKey(edge: Edge): string {
  return `${edge.via[0]?.file ?? ""}:${String(edge.via[0]?.line ?? 0).padStart(7, "0")}`;
}
