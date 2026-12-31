import { isDocLang } from "../extract/documents.js";
import type { IndexPipeline, IndexStatus } from "../index/pipeline.js";
import type { IndexStore, RefRow, SymbolRow } from "../index/store.js";
import { buildDocOutline, findDocMatches, splitDocTerms, type DocOutlineNode } from "../query/docs.js";
import { callTree, contextFor, isCallable, locateSymbol, rangeCovers, referencesOf, resolveRef, type SymbolLocator } from "../query/resolve.js";
import { DEFAULT_CHARS, DEFAULT_LINES, readDeclaration, scanText, type TextOptions } from "../query/source.js";

export interface ToolContext {
  pipeline: IndexPipeline;
  projectRoot: string;
}

/**
 * Compact listing form of a declaration. `qualifiedName` is always
 * `container + "." + name` and the modifiers open the signature, so neither is
 * repeated; `container` drops the file's package prefix because the tools that
 * take a `container` match it by suffix.
 */
export interface SymbolEntry {
  name: string;
  kind: string;
  container?: string;
  file: string;
  line: number;
  /** Last line of the declaration; omitted when it fits on one line. */
  endLine?: number;
  signature: string;
  doc?: string;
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

/**
 * Serialized size a list result may reach before its trailing (least relevant)
 * entries are dropped, so a broad query cannot flood the model's context.
 */
const RESULT_BUDGET_CHARS = 12_000;
const MIN_BUDGET_ENTRIES = 5;
/** Best any-term sections returned when a strict documentation search finds nothing. */
const PARTIAL_MATCHES = 5;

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

/** Package declared by a symbol's file, cached per call; strips the package from containers in results. */
function packageLookup(store: IndexStore): (file: string) => string {
  const cache = new Map<string, string>();
  return (file) => {
    let pkg = cache.get(file);
    if (pkg === undefined) {
      pkg = store.fileByPath(file)?.package ?? "";
      cache.set(file, pkg);
    }
    return pkg;
  };
}

function symbolEntry(symbol: SymbolRow, pkg = ""): SymbolEntry {
  // Java/Kotlin put the package in every container: a top-level type's container is the package itself.
  const inPackage = pkg !== "" && (symbol.container === pkg || symbol.container.startsWith(`${pkg}.`));
  const container = inPackage ? symbol.container.slice(pkg.length + 1) : symbol.container;
  const entry: SymbolEntry = { name: symbol.name, kind: symbol.kind, file: symbol.file, line: symbol.line, signature: symbol.signature };
  if (container) entry.container = container;
  if (symbol.endLine !== symbol.line) entry.endLine = symbol.endLine;
  if (symbol.doc) entry.doc = symbol.doc;
  return entry;
}

/** Single-symbol form (go-to-definition, the target of a reference or call query): keeps the fully qualified name. */
function symbolDetail(symbol: SymbolRow, pkg = ""): SymbolEntry & { qualifiedName: string } {
  return { ...symbolEntry(symbol, pkg), qualifiedName: symbol.qualifiedName };
}

/** Drops trailing (least relevant) entries once the serialized list passes the budget, keeping at least MIN_BUDGET_ENTRIES. */
function fitBudget<T>(entries: T[]): T[] {
  if (entries.length <= MIN_BUDGET_ENTRIES) return entries;
  let used = 0;
  for (let index = 0; index < entries.length; index++) {
    used += JSON.stringify(entries[index]).length + 1;
    if (used > RESULT_BUDGET_CHARS) return entries.slice(0, Math.max(MIN_BUDGET_ENTRIES, index));
  }
  return entries;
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
  const limit = clamp(input.limit ?? 30, 1, 200);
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
  const pkgOf = packageLookup(store);
  const hits = fitBudget(filtered.slice(0, limit).map((symbol) => symbolEntry(symbol, pkgOf(symbol.file))));
  const result: Record<string, unknown> = {
    index: indexSummary(status),
    query: wanted,
    matched,
    total: filtered.length,
    truncated: filtered.length > hits.length,
    symbols: hits,
  };
  if (hits.length === 0) {
    result.hint = "No declaration with that name. Try mode 'contains', a shorter fragment, or check index.partial/filesPending.";
  } else if (hits.length < Math.min(limit, filtered.length)) {
    result.hint = `Size cap reached: ${hits.length} of the ${Math.min(limit, filtered.length)} ranked matches fit in about ${RESULT_BUDGET_CHARS / 1000}k characters. Narrow with paths, kind or a longer query.`;
  }
  return result;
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
 * ranked by how many terms matched. `mode: "any"` opts into partial matches
 * directly. `mode: "all"` keeps strict AND but, when no section contains every
 * term, still returns the best any-term sections as `partialMatches`.
 */
export async function searchDocs(
  ctx: ToolContext,
  input: { query: string; paths?: string[]; limit?: number; mode?: "auto" | "all" | "any" },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const query = input.query.trim();
  const terms = splitDocTerms(query);
  if (terms.length === 0) return { index: indexSummary(status), error: "Provide one or more keywords to search in documentation." };
  const limit = clamp(input.limit ?? 15, 1, 100);
  const prefixes = normalizePrefixes(ctx, input.paths);
  const termsLower = terms.map((term) => term.toLowerCase());
  const requestedMode = input.mode === "all" || input.mode === "any" ? input.mode : "auto";
  const fetchRows = (match: "all" | "any") =>
    ctx.pipeline.store.searchDocSections(termsLower, prefixes, match).filter((row) => withinPrefixes(row.file, prefixes));
  const anyTerm = () => findDocMatches(fetchRows("any"), terms, limit, { requireAll: false });
  const multi = terms.length > 1;
  let fallback = false;
  let relaxed = requestedMode === "any" && multi;
  let found = findDocMatches(fetchRows(relaxed ? "any" : "all"), terms, limit, { requireAll: !relaxed });
  if (!relaxed && requestedMode === "auto" && multi && found.total === 0) {
    const partial = anyTerm();
    if (partial.total > 0) {
      relaxed = true;
      fallback = true;
      found = partial;
    }
  }
  const matches = fitBudget(found.matches);
  const result: Record<string, unknown> = {
    index: indexSummary(status),
    query,
    terms,
    total: found.total,
    truncated: found.total > matches.length,
    matches,
  };
  if (relaxed) result.relaxed = true;
  const noneMatched = "No section contains any of the terms. Try fewer or broader terms, check index.partial/filesPending, or use paths to narrow.";
  const hints: string[] = [];
  if (matches.length > 0 && fallback) {
    hints.push(
      "No section contains all terms; showing sections that match at least one term, ranked by matched term count (`matchedTerms` lists them). Quote a phrase or use mode 'all' for strict AND.",
    );
  }
  if (matches.length > 0 && matches.length < Math.min(limit, found.total)) {
    hints.push(`Size cap reached: ${matches.length} of the ${Math.min(limit, found.total)} ranked sections fit in about ${RESULT_BUDGET_CHARS / 1000}k characters. Narrow with paths or fewer terms.`);
  }
  if (matches.length === 0) {
    if (requestedMode === "all" && multi) {
      const partial = anyTerm();
      if (partial.total > 0) {
        result.partialMatches = fitBudget(partial.matches.slice(0, PARTIAL_MATCHES));
        hints.push(
          "No section contains all terms. `partialMatches` lists the best sections containing at least one term (`matchedTerms`); drop a term or use mode 'auto'/'any' for more.",
        );
      } else {
        hints.push(noneMatched);
      }
    } else {
      hints.push(
        multi
          ? noneMatched
          : "No matching documentation section. Indexed docs are Markdown (.md/.markdown/.mdx) and plain text (.txt); use paths to narrow or check index.partial/filesPending.",
      );
    }
  }
  if (hints.length > 0) result.hint = hints.join(" ");
  return result;
}

interface CompactNode {
  name: string;
  kind: string;
  line: number;
  endLine?: number;
  signature?: string;
  doc?: string;
  children?: CompactNode[];
}

function sourceOutline(symbols: SymbolRow[], minimal: boolean, kinds?: string[]): CompactNode[] {
  const selected = kinds?.length ? new Set(kinds) : undefined;
  const roots: CompactNode[] = [];
  const parents = new Map<string, CompactNode>();
  // The store returns parents before members, in source order.
  for (const symbol of symbols) {
    const node: CompactNode = { name: symbol.name, kind: symbol.kind, line: symbol.line };
    if (minimal || symbol.endLine !== symbol.line) node.endLine = symbol.endLine;
    if (!minimal) {
      node.signature = symbol.signature;
      if (symbol.doc) node.doc = symbol.doc;
    }
    const parent = parents.get(symbol.container);
    if (parent) (parent.children ??= []).push(node);
    else roots.push(node);
    parents.set(symbol.qualifiedName, node);
  }
  if (!selected) return roots;
  const keep = (node: CompactNode): boolean => {
    if (node.children) {
      node.children = node.children.filter(keep);
      if (!node.children.length) delete node.children;
    }
    return selected.has(node.kind) || !!node.children;
  };
  return roots.filter(keep);
}

type CompactHeading = Omit<DocOutlineNode, "kind" | "children"> & { children?: CompactHeading[] };

function compactHeading(node: DocOutlineNode): CompactHeading {
  const compact: CompactHeading = { name: node.name, level: node.level, line: node.line, endLine: node.endLine };
  if (node.children.length > 0) compact.children = node.children.map(compactHeading);
  return compact;
}

export async function getFileStructure(ctx: ToolContext, input: { file: string; detail?: "full" | "minimal"; kinds?: string[] }): Promise<unknown> {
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
      outline: buildDocOutline(sections).map(compactHeading),
    };
    if (row.status !== "indexed") result.hint = `This file is ${row.status}, so its sections may be missing or stale. Retry after indexing completes or check index_status.`;
    return result;
  }
  const symbols = ctx.pipeline.store.symbolsInFile(row.id);
  return {
    index: indexSummary(status),
    file,
    language: row.lang,
    package: row.package,
    status: row.status,
    declarations: symbols.length,
    outline: sourceOutline(symbols, input.detail === "minimal", input.kinds),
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
  const pkgOf = packageLookup(store);
  const covering = store
    .symbolsInFile(row.id)
    .filter((symbol) => rangeCovers(symbol, input.line))
    .sort((a, b) => span(a) - span(b));
  const innermost = covering[0];
  const enclosingChain = covering.map((symbol) => symbolEntry(symbol, pkgOf(symbol.file)));
  const candidates = store.refsInFileRange(row.id, input.line, input.line).filter((ref) => column >= ref.column && column < Math.max(ref.endColumn, ref.column + 1));
  const reference = candidates.sort((a, b) => a.column - b.column)[0];
  let resolved: unknown;
  if (reference) {
    const context = contextFor(store, row.id);
    const resolutions = resolveRef(store, reference, context);
    resolved = {
      reference: { name: reference.name, kind: reference.kind, receiver: reference.receiver, range: { startLine: reference.line, startColumn: reference.column, endLine: reference.endLine, endColumn: reference.endColumn } },
      resolutions: resolutions.slice(0, 5).map((entry) => ({ confidence: entry.confidence, symbol: symbolDetail(entry.candidate, pkgOf(entry.candidate.file)) })),
    };
  }
  const result: Record<string, unknown> = {
    index: indexSummary(status),
    file,
    position: { line: input.line, column },
  };
  if (innermost) result.symbol = symbolDetail(innermost, pkgOf(innermost.file));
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
  const candidates = locateSymbol(ctx.pipeline.store, locator);
  return { chosen: candidates[0], candidates: candidates.slice(0, 8) };
}

export async function readSymbol(
  ctx: ToolContext,
  input: {
    name?: string; container?: string; file?: string; line?: number; column?: number; kind?: string;
    maxLines?: number; maxChars?: number; includeCalls?: boolean;
  },
): Promise<unknown> {
  const locator = locatorFrom(input);
  if (typeof locator === "string") return { error: locator };
  if ((input.line !== undefined && !locator.file) || (input.column !== undefined && !input.line)) {
    return { error: "A position requires file + line. Column is optional." };
  }
  if (input.file !== undefined) {
    if (!ctx.pipeline.isProjectPath(input.file)) return { error: "Invalid project file path." };
    locator.file = normalizeRelative(ctx, input.file);
    if (!locator.file) return { error: "Provide a file, not a project root." };
    locator.column = input.column;
    ctx.pipeline.prioritize([locator.file]);
  }
  const status = await ctx.pipeline.ensureFresh();
  if (input.file && ctx.pipeline.isAmbiguousFile(input.file)) {
    return { error: "Ambiguous project file. Use search_file and retry read_symbol with an absolute path." };
  }
  return readDeclaration(ctx.pipeline, indexSummary(status), locator,
    clamp(input.maxLines ?? DEFAULT_LINES, 1, 400), clamp(input.maxChars ?? DEFAULT_CHARS, 512, 24000), input.includeCalls);
}

export async function searchText(ctx: ToolContext, input: TextOptions): Promise<unknown> {
  if (!input.query.trim() || /[\r\n]/.test(input.query) || input.query.length > 256) return { error: "Provide a single-line literal of 1–256 characters." };
  if (input.paths?.some((path) => !ctx.pipeline.isProjectPath(path))) return { error: "Invalid project path filter." };
  if (input.context !== undefined && !Number.isSafeInteger(input.context)) return { error: "context must be an integer." };
  const adjusted: Record<string, number> = {};
  const bounded = (key: "context" | "limit" | "maxChars", fallback: number, min: number, max: number) => {
    const requested = input[key] ?? fallback;
    const value = clamp(requested, min, max);
    if (value !== requested) adjusted[key] = value;
    return value;
  };
  const status = await ctx.pipeline.ensureFresh({ maxWaitMs: 0 });
  const prefixes = normalizePrefixes(ctx, input.paths);
  const index = { ...indexSummary(status), ...(status.filesTooLarge ? { filesTooLarge: status.filesTooLarge } : {}) };
  return scanText(ctx.pipeline, index, (file) => withinPrefixes(file, prefixes), {
    ...input,
    maxChars: bounded("maxChars", DEFAULT_CHARS, 512, 24000),
    limit: bounded("limit", 30, 1, 200),
    context: bounded("context", 0, 0, 5),
    pathFilter: prefixes.length > 0,
    adjusted: Object.keys(adjusted).length ? adjusted : undefined,
  });
}

export async function findReferences(
  ctx: ToolContext,
  input: { name?: string; container?: string; file?: string; line?: number; kind?: string; limit?: number },
): Promise<unknown> {
  const status = await ctx.pipeline.ensureFresh();
  const locator = locatorFrom(input);
  if (typeof locator === "string") return { index: indexSummary(status), error: locator };
  const locatorWithContext = locator.file ? { ...locator, file: normalizeRelative(ctx, locator.file) } : locator;
  const pkgOf = packageLookup(ctx.pipeline.store);
  const entries = (symbols: SymbolRow[]) => symbols.map((symbol) => symbolEntry(symbol, pkgOf(symbol.file)));
  const { chosen, candidates } = pickSymbol(ctx, locatorWithContext);
  if (!chosen) {
    return { index: indexSummary(status), error: "No declaration matches. Pass a broader `name`, or drop `container`/`file`.", candidates: entries(candidates) };
  }
  const limit = clamp(input.limit ?? 100, 1, 1000);
  const found = referencesOf(ctx.pipeline.store, chosen, { limit });
  const grouped = new Map<string, number>();
  for (const reference of found.references) grouped.set(reference.file, (grouped.get(reference.file) ?? 0) + 1);
  return {
    index: indexSummary(status),
    symbol: symbolDetail(chosen, pkgOf(chosen.file)),
    otherDeclarations: entries(candidates.filter((candidate) => candidate.id !== chosen.id)),
    references: found.references.map((reference) => ({
      file: reference.file,
      line: reference.line,
      kind: reference.kind,
      ...(reference.receiver ? { receiver: reference.receiver } : {}),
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
  const pkgOf = packageLookup(ctx.pipeline.store);
  const { chosen, candidates } = pickSymbol(ctx, locator);
  if (!chosen) return { index: indexSummary(status), error: "No callable declaration matches.", candidates: candidates.map((symbol) => symbolEntry(symbol, pkgOf(symbol.file))) };
  if (!isCallable(chosen)) {
    return { index: indexSummary(status), error: `analyze_calls needs a function, method or constructor, got ${chosen.kind} '${chosen.qualifiedName}'. Use find_references instead.`, candidates: candidates.map((symbol) => symbolEntry(symbol, pkgOf(symbol.file))) };
  }
  const depth = clamp(input.depth ?? 2, 1, 5);
  const tree = callTree(ctx.pipeline.store, chosen, input.direction, { depth, maxNodes: clamp(input.maxNodes ?? 200, 1, 1000) });
  return {
    index: indexSummary(status),
    root: symbolDetail(chosen, pkgOf(chosen.file)),
    ...(candidates.length > 1 ? { otherDeclarations: candidates.slice(1).map((s) => symbolEntry(s, pkgOf(s.file))) } : {}),
    direction: input.direction,
    depth,
    nodes: tree.nodes,
    truncated: tree.truncated,
    ...(tree.truncated ? { hint: "Node, child, candidate or call-site limit reached. Narrow to one branch." } : {}),
    tree: render(tree.root),
  };
}

interface RenderedNode {
  symbol?: string;
  kind?: string;
  file?: string;
  line?: number;
  fileLevel?: string;
  via: { file: string; line: number; column: number; kind: string; receiver?: string; confidence: string }[];
  children?: RenderedNode[];
}

function render(node: ReturnType<typeof callTree>["root"]): RenderedNode {
  // Call sites with no receiver omit it; leaves omit `children`.
  const rendered: RenderedNode = {
    via: node.via.map(({ receiver, ...edge }) => (receiver ? { ...edge, receiver } : edge)),
  };
  if (node.children.length > 0) rendered.children = node.children.map(render);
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
    folders: groupByFolder(matches.slice(0, limit)),
    ...(matches.length > limit ? { hint: `${limit} of ${matches.length} files shown; narrow with paths or a more specific pattern.` } : {}),
  };
}

/** Files grouped by folder (`dir` + "/" + name is the full path), so a long shared prefix is printed once. */
function groupByFolder(files: string[]): { dir: string; files: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const slash = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
    const dir = slash < 0 ? "" : file.slice(0, slash);
    const name = slash < 0 ? file : file.slice(slash + 1);
    const list = groups.get(dir);
    if (list) list.push(name);
    else groups.set(dir, [name]);
  }
  return [...groups].map(([dir, names]) => ({ dir, files: names }));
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
