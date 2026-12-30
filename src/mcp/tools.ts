import { isDocLang } from "../extract/documents.js";
import type { IndexPipeline, IndexStatus } from "../index/pipeline.js";
import type { RefRow, SymbolRow } from "../index/store.js";
import { buildDocOutline, findDocMatches, splitDocTerms } from "../query/docs.js";
import { callTree, contextFor, locateSymbol, rangeCovers, referencesOf, resolveRef, type SymbolLocator } from "../query/resolve.js";

export interface ToolContext {
  pipeline: IndexPipeline;
  projectRoot: string;
}

export interface SymbolHit {
  id: number;
  name: string;
  kind: string;
  qualifiedName: string;
  container: string;
  file: string;
  line: number;
  column: number;
  endLine: number;
  signature: string;
  doc?: string;
  modifiers: string[];
}

interface IndexSummary {
  state: IndexStatus["state"];
  filesIndexed: number;
  filesPending: number;
  symbols: number;
  /** True while files are still waiting: results may be incomplete. */
  partial: boolean;
  /** True when the file list was not refreshed recently (new files may be missing). */
  stale: boolean;
  progress?: { done: number; total: number; filesPerSecond: number };
  /** Source folders when the project has more than one (stored paths are then absolute). */
  roots?: string[];
}

export function indexSummary(status: IndexStatus): IndexSummary {
  const summary: IndexSummary = {
    state: status.state,
    filesIndexed: status.filesIndexed,
    filesPending: status.filesPending,
    symbols: status.symbols,
    partial: status.filesPending > 0,
    stale: status.scanAgeMs !== null && status.scanAgeMs > 120_000,
  };
  if (status.indexing) summary.progress = { done: status.indexing.done, total: status.indexing.total, filesPerSecond: status.indexing.filesPerSecond };
  if (status.projectRoots.length > 1) summary.roots = status.projectRoots;
  return summary;
}

function symbolHit(symbol: SymbolRow): SymbolHit {
  const hit: SymbolHit = {
    id: symbol.id,
    name: symbol.name,
    kind: symbol.kind,
    qualifiedName: symbol.qualifiedName,
    container: symbol.container,
    file: symbol.file,
    line: symbol.line,
    column: symbol.column,
    endLine: symbol.endLine,
    signature: symbol.signature,
    modifiers: symbol.modifiers,
  };
  if (symbol.doc) hit.doc = symbol.doc;
  return hit;
}

export function normalizeRelative(ctx: ToolContext, path: string): string {
  return ctx.pipeline.normalizeFilePath(path);
}

function normalizePrefixes(ctx: ToolContext, paths: string[] | undefined): string[] {
  return ctx.pipeline.expandPathPrefixes(paths ?? []).filter(Boolean);
}

function withinPrefixes(file: string, prefixes: string[]): boolean {
  if (prefixes.length === 0) return true;
  return prefixes.some((prefix) => file === prefix || file.startsWith(`${prefix}/`));
}

export async function indexStatus(ctx: ToolContext): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh({ maxWaitMs: 0 });
  const files = ctx.pipeline.listFiles();
  return {
    projectRoot: ctx.projectRoot,
    roots: status.projectRoots,
    indexVersion: status.indexVersion,
    state: status.state,
    filesDiscovered: status.filesDiscovered,
    filesIndexed: status.filesIndexed,
    filesPending: status.filesPending,
    filesFailed: status.filesFailed,
    filesTooLarge: status.filesTooLarge,
    symbols: status.symbols,
    references: status.refs,
    docSections: status.docSections,
    scannedAgoSeconds: status.scanAgeMs === null ? null : Math.round(status.scanAgeMs / 1000),
    indexedAt: status.indexedAt ? new Date(status.indexedAt).toISOString() : null,
    progress: status.indexing,
    lock: status.lock,
    workerMode: status.workerMode,
    totalFilesInListing: files.length,
    error: status.error,
  };
}

export async function searchSymbol(
  ctx: ToolContext,
  input: { query: string; kind?: string; paths?: string[]; limit?: number; mode?: "exact" | "prefix" | "contains" | "auto" },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const store = ctx.pipeline.store;
  const limit = clamp(input.limit ?? 50, 1, 500);
  const prefixes = normalizePrefixes(ctx, input.paths);
  const wanted = input.query.trim();
  const lower = wanted.toLowerCase();
  const kind = input.kind?.trim() || undefined;
  const mode = input.mode ?? "auto";

  let rows: SymbolRow[] = store.symbolsByNameLower(lower);
  let matched: "exact" | "prefix" | "contains" = "exact";
  const enough = (list: SymbolRow[]): boolean => list.filter((row) => withinPrefixes(row.file, prefixes) && (!kind || row.kind === kind)).length >= limit;
  if (mode !== "exact" && !enough(rows)) {
    const prefix = store.symbolsByNamePrefix(lower, limit * 20);
    if (prefix.length > rows.length || mode === "prefix") {
      rows = prefix;
      matched = "prefix";
    }
    if (mode === "contains" || (mode === "auto" && !enough(rows))) {
      const contains = store.symbolsByNameInfix(lower, limit * 20);
      if (contains.length > rows.length) {
        rows = contains;
        matched = "contains";
      }
    }
  }
  const filtered = rows
    .filter((row) => withinPrefixes(row.file, prefixes) && (!kind || row.kind === kind))
    .sort((a, b) => relevance(a, lower) - relevance(b, lower) || a.qualifiedName.localeCompare(b.qualifiedName));
  const hits = filtered.slice(0, limit).map(symbolHit);
  return {
    index: indexSummary(status),
    query: wanted,
    matched,
    total: filtered.length,
    truncated: filtered.length > limit,
    symbols: hits,
    ...(hits.length === 0 ? { hint: "No declaration with that name. Try mode 'contains', a shorter fragment, or check index.partial/filesPending." } : {}),
  };
}

function relevance(symbol: SymbolRow, lower: string): number {
  let score = symbol.name.toLowerCase() === lower ? 0 : symbol.name.toLowerCase().startsWith(lower) ? 1 : 2;
  if (symbol.kind === "class" || symbol.kind === "interface" || symbol.kind === "struct") score -= 0.5;
  return score + symbol.name.length / 1000;
}

/**
 * Keyword search across indexed documentation (Markdown/MDX and plain text).
 * By default whitespace-separated terms are AND-ed within a section; when that
 * finds nothing (`mode: "auto"`), it falls back to sections matching any term,
 * ranked by how many terms matched. `mode: "all"` keeps strict AND and
 * `mode: "any"` opts into partial matches directly.
 */
export async function searchDocs(
  ctx: ToolContext,
  input: { query: string; paths?: string[]; limit?: number; mode?: "auto" | "all" | "any" },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const query = input.query.trim();
  const terms = splitDocTerms(query);
  if (terms.length === 0) return { index: indexSummary(status), error: "Provide one or more keywords to search in documentation." };
  const limit = clamp(input.limit ?? 20, 1, 200);
  const prefixes = normalizePrefixes(ctx, input.paths);
  const termsLower = terms.map((term) => term.toLowerCase());
  const requestedMode = input.mode === "all" || input.mode === "any" ? input.mode : "auto";
  const fetchRows = (match: "all" | "any") =>
    ctx.pipeline.store.searchDocSections(termsLower, prefixes, match).filter((row) => withinPrefixes(row.file, prefixes));
  let fallback = false;
  let relaxed = requestedMode === "any" && terms.length > 1;
  let found = findDocMatches(fetchRows(relaxed ? "any" : "all"), terms, limit, { requireAll: !relaxed });
  if (!relaxed && requestedMode === "auto" && terms.length > 1 && found.total === 0) {
    const relaxedFound = findDocMatches(fetchRows("any"), terms, limit, { requireAll: false });
    if (relaxedFound.total > 0) {
      relaxed = true;
      fallback = true;
      found = relaxedFound;
    }
  }
  let hint: string | undefined;
  if (found.matches.length === 0) {
    hint =
      terms.length > 1
        ? requestedMode === "all"
          ? "No section contains all terms (terms are AND-ed; quote a phrase for exact wording). Remove a term, or use mode 'auto'/'any' to allow partial matches."
          : "No section contains any of the terms. Try fewer or broader terms, check index.partial/filesPending, or use paths to narrow."
        : "No matching documentation section. Indexed docs are Markdown (.md/.markdown/.mdx) and plain text (.txt); use paths to narrow or check index.partial/filesPending.";
  } else if (fallback) {
    hint =
      "No section contains all terms; showing sections that match at least one term, ranked by matched term count (`matchedTerms` lists them). Quote a phrase or use mode 'all' for strict AND.";
  }
  const result: Record<string, unknown> = {
    index: indexSummary(status),
    query,
    terms,
    total: found.total,
    truncated: found.total > found.matches.length,
    matches: found.matches,
  };
  if (relaxed) result.relaxed = true;
  if (hint) result.hint = hint;
  return result;
}

interface OutlineNode {
  name: string;
  kind: string;
  line: number;
  endLine: number;
  signature: string;
  doc?: string;
  children: OutlineNode[];
}

export async function getFileStructure(ctx: ToolContext, input: { file: string }): Promise<unknown> {
  const file = normalizeRelative(ctx, input.file);
  ctx.pipeline.prioritize([file]);
  const status = await ctx.pipeline.ensureFresh();
  const row = ctx.pipeline.store.fileByPath(file);
  if (!row) {
    const listed = ctx.pipeline.listFiles();
    const near = listed.filter((path) => path.toLowerCase().endsWith(file.toLowerCase())).slice(0, 5);
    return { index: indexSummary(status), file, error: "File is not in the index (unsupported language, ignored by git, missing, or not indexed yet).", suggestions: near };
  }
  if (isDocLang(row.lang)) {
    const sections = ctx.pipeline.store.docSectionsInFile(row.id);
    const result: Record<string, unknown> = {
      index: indexSummary(status),
      file,
      language: row.lang,
      kind: "document",
      status: row.status,
      sections: sections.length,
      outline: buildDocOutline(sections),
    };
    if (row.status !== "indexed") result.hint = `This file is ${row.status}, so its sections may be missing or stale. Retry after indexing completes or check index_status.`;
    return result;
  }
  const symbols = ctx.pipeline.store.symbolsInFile(row.id);
  const roots: OutlineNode[] = [];
  const byId = new Map<number, OutlineNode>();
  const sorted = symbols.slice().sort((a, b) => a.line - b.line || a.column - b.column);
  // Containers precede their members in source order, so a single pass builds the tree.
  for (const symbol of sorted) {
    const node: OutlineNode = { name: symbol.name, kind: symbol.kind, line: symbol.line, endLine: symbol.endLine, signature: symbol.signature, children: [] };
    if (symbol.doc) node.doc = symbol.doc;
    byId.set(symbol.id, node);
    const parent = sorted.find((candidate) => candidate.id !== symbol.id && candidate.qualifiedName === symbol.container);
    if (parent) byId.get(parent.id)?.children.push(node);
    else roots.push(node);
  }
  return {
    index: indexSummary(status),
    file,
    language: row.lang,
    package: row.package,
    status: row.status,
    declarations: symbols.length,
    outline: roots,
  };
}

export async function getSymbolAt(ctx: ToolContext, input: { file: string; line: number; column?: number }): Promise<unknown> {
  const file = normalizeRelative(ctx, input.file);
  ctx.pipeline.prioritize([file]);
  const status = await ctx.pipeline.ensureFresh();
  const store = ctx.pipeline.store;
  const row = store.fileByPath(file);
  if (!row) return { index: indexSummary(status), file, error: "File is not in the index." };
  const column = input.column ?? 1;
  if (isDocLang(row.lang)) {
    return {
      index: indexSummary(status),
      file,
      position: { line: input.line, column },
      hint: "This is a documentation file; it has no symbol declarations. Use get_file_structure for its heading outline or search_docs for its text.",
    };
  }
  const covering = store
    .symbolsInFile(row.id)
    .filter((symbol) => rangeCovers(symbol, input.line))
    .sort((a, b) => span(a) - span(b));
  const innermost = covering[0];
  const enclosingChain = covering.map((symbol) => symbolHit(symbol));
  const candidates = store.refsInFileRange(row.id, input.line, input.line).filter((ref) => column >= ref.column && column < Math.max(ref.endColumn, ref.column + 1));
  const reference = candidates.sort((a, b) => a.column - b.column)[0];
  let resolved: unknown;
  if (reference) {
    const context = contextFor(store, row.id);
    const resolutions = resolveRef(store, reference, context);
    resolved = {
      reference: { name: reference.name, kind: reference.kind, receiver: reference.receiver, range: { startLine: reference.line, startColumn: reference.column, endLine: reference.endLine, endColumn: reference.endColumn } },
      resolutions: resolutions.slice(0, 5).map((entry) => ({ confidence: entry.confidence, symbol: symbolHit(entry.candidate) })),
    };
  }
  const result: Record<string, unknown> = {
    index: indexSummary(status),
    file,
    position: { line: input.line, column },
  };
  if (innermost) result.symbol = symbolHit(innermost);
  if (covering.length > 1) result.enclosing = enclosingChain;
  if (resolved) result.resolved = resolved;
  if (!innermost && !resolved) result.hint = "No declaration or reference at this position (blank line, comment, or a name the index does not track).";
  return result;
}

function span(symbol: SymbolRow): number {
  return symbol.endLine - symbol.line;
}

function locatorFrom(input: { name?: string; container?: string; file?: string; line?: number; kind?: string }): SymbolLocator | string {
  if (!input.name?.trim() && !(input.file && input.line !== undefined)) {
    return "Provide `name`, or `file` + `line` for the declaration.";
  }
  const locator: SymbolLocator = {};
  if (input.name?.trim()) locator.name = input.name.trim();
  if (input.container?.trim()) locator.container = input.container.trim();
  if (input.file?.trim()) locator.file = input.file.trim();
  if (input.line !== undefined) locator.line = input.line;
  if (input.kind?.trim()) locator.kind = input.kind.trim() as SymbolRow["kind"];
  return locator;
}

function pickSymbol(ctx: ToolContext, locator: SymbolLocator): { chosen?: SymbolRow; candidates: SymbolRow[] } {
  const candidates = locateSymbol(ctx.pipeline.store, locator).map((symbol) => ({ ...symbol, file: symbol.file }));
  return { chosen: candidates.length === 1 || candidates[0] ? candidates[0] : undefined, candidates: candidates.slice(0, 8) };
}

export async function findReferences(
  ctx: ToolContext,
  input: { name?: string; container?: string; file?: string; line?: number; kind?: string; limit?: number },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const locator = locatorFrom(input);
  if (typeof locator === "string") return { index: indexSummary(status), error: locator };
  const locatorWithContext = locator.file ? { ...locator, file: normalizeRelative(ctx, locator.file) } : locator;
  const { chosen, candidates } = pickSymbol(ctx, locatorWithContext);
  if (!chosen) {
    return { index: indexSummary(status), error: "No declaration matches. Pass a broader `name`, or drop `container`/`file`.", candidates };
  }
  const limit = clamp(input.limit ?? 100, 1, 1000);
  const found = referencesOf(ctx.pipeline.store, chosen, { limit });
  const grouped = new Map<string, number>();
  for (const reference of found.references) grouped.set(reference.file, (grouped.get(reference.file) ?? 0) + 1);
  return {
    index: indexSummary(status),
    symbol: symbolHit(chosen),
    otherDeclarations: candidates.filter((candidate) => candidate.id !== chosen.id).map((candidate) => symbolHit(candidate)),
    references: found.references.map((reference) => ({
      file: reference.file,
      line: reference.line,
      column: reference.column,
      kind: reference.kind,
      receiver: reference.receiver,
      in: reference.container,
      confidence: reference.confidence,
    })),
    files: found.files,
    filesList: [...grouped.entries()].sort((a, b) => b[1] - a[1]).map(([file, count]) => ({ file, count })),
    truncated: found.truncated,
    typeMentions: found.typeMentions,
  };
}

export async function analyzeCalls(
  ctx: ToolContext,
  input: { name?: string; container?: string; file?: string; line?: number; kind?: string; direction: "incoming" | "outgoing"; depth?: number; maxNodes?: number },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const locator = locatorFrom(input);
  if (typeof locator === "string") return { index: indexSummary(status), error: locator };
  if (input.file) locator.file = normalizeRelative(ctx, input.file);
  const { chosen, candidates } = pickSymbol(ctx, locator);
  if (!chosen) return { index: indexSummary(status), error: "No callable declaration matches.", candidates };
  if (!["function", "method", "constructor"].includes(chosen.kind)) {
    return { index: indexSummary(status), error: `analyze_calls needs a function, method or constructor, got ${chosen.kind} '${chosen.qualifiedName}'. Use find_references instead.`, candidates };
  }
  const depth = clamp(input.depth ?? 2, 1, 5);
  const tree = callTree(ctx.pipeline.store, chosen, input.direction, { depth, maxNodes: clamp(input.maxNodes ?? 200, 10, 1000) });
  return {
    index: indexSummary(status),
    root: symbolHit(chosen),
    direction: input.direction,
    depth,
    nodes: tree.nodes,
    truncated: tree.truncated,
    tree: render(tree.root),
  };
}

interface RenderedNode {
  symbol?: string;
  kind?: string;
  file?: string;
  line?: number;
  fileLevel?: string;
  via: { file: string; line: number; kind: string; receiver: string }[];
  children: RenderedNode[];
}

function render(node: ReturnType<typeof callTree>["root"]): RenderedNode {
  const rendered: RenderedNode = { via: node.via.map((edge) => ({ ...edge })), children: node.children.map(render) };
  if (node.symbol) {
    rendered.symbol = node.symbol.qualifiedName;
    rendered.kind = node.symbol.kind;
    rendered.file = node.symbol.file;
    rendered.line = node.symbol.line;
  } else {
    rendered.fileLevel = node.file;
  }
  return rendered;
}

export async function searchFile(ctx: ToolContext, input: { pattern: string; paths?: string[]; limit?: number }): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh({ maxWaitMs: 0 });
  const limit = clamp(input.limit ?? 100, 1, 1000);
  const pattern = input.pattern.trim().replace(/^\.\//, "");
  const matcher = pattern.includes("/") ? globToRegExp(pattern) : globToRegExp(`**/${pattern}`);
  const prefixes = normalizePrefixes(ctx, input.paths);
  const all = ctx.pipeline.listFiles();
  const matches = all.filter((path) => withinPrefixes(path, prefixes) && matcher.test(path)).sort();
  return {
    index: indexSummary(status),
    pattern,
    total: matches.length,
    truncated: matches.length > limit,
    files: matches.slice(0, limit),
  };
}

/** Glob with `**`, `*`, `?`, `[...]` and `{a,b}`; `*` and `?` do not cross `/`. */
export function globToRegExp(glob: string): RegExp {
  let source = "^";
  let groupDepth = 0;
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index]!;
    if (character === "*") {
      if (glob[index + 1] === "*") {
        const followedBySlash = glob[index + 2] === "/";
        source += followedBySlash ? "(?:.*/)?" : ".*";
        index += followedBySlash ? 2 : 1;
      } else {
        source += "[^/]*";
      }
    } else if (character === "?") {
      source += "[^/]";
    } else if (character === "[" && glob.indexOf("]", index) > index) {
      const end = glob.indexOf("]", index);
      const body = glob.slice(index + 1, end).replace(/\\/g, "\\");
      source += `[${body}]`;
      index = end;
    } else if (character === "{") {
      groupDepth++;
      source += "(?:";
    } else if (character === "}" && groupDepth > 0) {
      groupDepth--;
      source += ")";
    } else if (character === "," && groupDepth > 0) {
      source += "|";
    } else {
      source += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${source}$`, process.platform === "win32" ? "i" : "");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value) || min));
}

export type { RefRow };
