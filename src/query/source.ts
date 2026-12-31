import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import type { IndexPipeline } from "../index/pipeline.js";
import type { IndexStore, SymbolRow } from "../index/store.js";
import { callTree, isCallable, isTypeLike, locateSymbol, rangeCovers, type SymbolLocator } from "./resolve.js";

export const DEFAULT_LINES = 120;
export const DEFAULT_CHARS = 8000;

// Count the actual compact MCP JSON, including escaped text, paths and metadata.
const size = (value: unknown) => JSON.stringify(value).length;
const tooSmall = { truncated: true, error: "Metadata exceeds maxChars. Increase the budget or narrow the query." };

function decode(raw: Buffer): string | undefined {
  if (raw.includes(0) || !isUtf8(raw)) return undefined;
  return raw.toString("utf8").replace(/^\uFEFF/, "");
}

function position(s: SymbolRow) {
  return { name: s.name, kind: s.kind, container: s.container, file: s.file, line: s.line, column: s.column, endLine: s.endLine, endColumn: s.endColumn };
}

/** Locate the start without allocating an array for every line of a large file. */
function lineStart(text: string, line: number): number {
  let offset = 0;
  for (let i = 1; i < line; i++) {
    offset = text.indexOf("\n", offset) + 1;
    if (!offset) return -1;
  }
  return offset;
}

function matchesContainer(s: SymbolRow, locator: SymbolLocator) {
  return !locator.container || ("." + s.container.toLowerCase()).endsWith("." + locator.container.toLowerCase());
}

function declarations(store: IndexStore, locator: SymbolLocator) {
  // A name or kind must not turn a position inside another method into its enclosing type.
  // Explicitly targeting a type's own start still works when several declarations share a line.
  const matches = locateSymbol(store, locator).filter((s) =>
    (!locator.file || s.file === locator.file) && matchesContainer(s, locator));
  if (!locator.line || !matches.length) return matches;
  const { file, line, column } = locator;
  if (!locator.name && !locator.kind && !locator.container) {
    // A line between methods is not a request for the entire surrounding class.
    return matches.filter((s) => !isTypeLike(s) || s.line === line);
  }
  if (matches.every((s) => s.line === line && (column === undefined || column === s.column))) return matches;
  const inner = locateSymbol(store, { file, line, column });
  return matches.filter((s) => inner.some((i) => i.id === s.id) || (s.line === line && (column === undefined || column === s.column)));
}

type ReadIndex = { state: string; partial: boolean; stale: boolean };

/** Suggestions never feed back into selection. Keep the requested file, even on a name conflict. */
function suggestions(store: IndexStore, locator: SymbolLocator, matches: SymbolRow[], index: ReadIndex, maxChars: number) {
  const wanted = locator.name?.toLowerCase();
  let nearby = matches;
  if (!matches.length) {
    if (locator.file) {
      const file = store.fileByPath(locator.file);
      if (file?.status === "indexed") nearby = store.symbolsInFile(file.id);
    } else if (wanted) nearby = store.symbolsByNameLower(wanted);
    const penalty = (s: SymbolRow) => (wanted && s.name.toLowerCase() !== wanted ? 4 : 0) +
      (matchesContainer(s, locator) ? 0 : 2) + (locator.kind && s.kind !== locator.kind ? 1 : 0);
    const distance = (s: SymbolRow) => locator.line ? Math.abs(s.line - locator.line) : 0;
    nearby.sort((a, b) => penalty(a) - penalty(b) || distance(a) - distance(b) ||
      (locator.column ? Math.abs(a.column - locator.column) - Math.abs(b.column - locator.column) : 0));
  }
  // Count all matches before applying either output limit. A body is syntax evidence only,
  // never proof that the receiver at a particular call site dispatches to this method.
  const bodies = matches.filter(s => s.hasBody);
  const body = bodies.length === 1 && index.state === "ready" && !index.partial && !index.stale &&
    matches.every(s => s.hasBody !== undefined && s.name === bodies[0].name && s.kind === bodies[0].kind)
    ? bodies[0] : undefined;
  if (body) nearby = [body, ...matches.filter(s => s !== body)];
  const candidates = nearby.slice(0, 8).map((s) => ({ ...position(s), signature: s.signature, hasBody: s.hasBody }));
  const retry = body && { file: body.file, line: body.line, column: body.column, name: body.name, kind: body.kind };
  const result = {
    index, candidates, ...(retry && { retry }), total: matches.length, truncated: candidates.length < nearby.length,
    error: matches.length ? "Ambiguous declaration." : "No matching declaration. Check name and position.",
    hint: body ? "One indexed body. Check receiver and signature, then pass retry to read_symbol for its source."
      : bodies.length > 1 ? "Multiple bodies. Check receiver and signature. Retry read_symbol with file, line, column, name and kind."
      : nearby.length ? "Check signature. Retry read_symbol with file, line, column, name and kind."
      : locator.file ? "Check the exact path with search_file and index_status." : "Try search_symbol with a shorter name.",
  };
  while (candidates.length && size(result) > maxChars) {
    if (candidates.length === 1) {
      const { file, line, column, name, kind, endLine, hasBody } = candidates[0]!;
      delete result.retry;
      const compact = { ...result, candidates: [{ file, line, column, name, kind, endLine, hasBody }], truncated: true,
        hint: "Check receiver. Retry with file, line, column, name and kind or raise maxChars." };
      if (size(compact) <= maxChars) return compact;
      const minimal = { ...compact, candidates: [{ file, line, column, name, kind }], hint: "Raise maxChars for signatures." };
      if (size(minimal) <= maxChars) return minimal;
      result.hint = "Raise maxChars for candidates.";
    }
    candidates.pop();
    result.truncated = true;
  }
  return size(result) <= maxChars ? result : tooSmall;
}

function typeOutline(store: IndexStore, index: object, symbol: SymbolRow, reason: string, maxChars: number) {
  const members = store.symbolsInFile(symbol.fileId).filter((s) => s.container === symbol.qualifiedName &&
    rangeCovers(symbol, s.line, s.column) && s.endLine <= symbol.endLine);
  const methods = members.filter(isCallable);
  const rows = methods.length ? methods : members;
  const outline = rows.slice(0, 24).map(({ name, kind, line, column, endLine }) => ({ name, kind, line, column, endLine }));
  const result = {
    index, symbol: position(symbol), mode: "outline", reason, truncated: true,
    outline, total: rows.length, outlineTruncated: rows.length > outline.length,
    hint: rows.length ? "Use read_symbol with symbol.file and a member's line + column."
      : "Use search_text scoped to symbol.file.",
  };
  while (outline.length && size(result) > maxChars) {
    outline.pop();
    result.outlineTruncated = true;
    if (!outline.length) result.hint = "Raise maxChars or use search_symbol to find a method.";
  }
  return size(result) <= maxChars ? result : tooSmall;
}

function directCalls(store: IndexStore, symbol: SymbolRow, budget: number) {
  const tree = callTree(store, symbol, "outgoing", { depth: 1, maxNodes: 9, maxOutgoingSites: 64 });
  const targets = tree.root.children.flatMap(({ symbol: target, via }) => target ? [{
    symbol: target.qualifiedName, kind: target.kind, file: target.file, line: target.line, column: target.column,
    // All outgoing sites are in the selected declaration's file.
    via: via.map(({ line, column, kind, confidence }) => ({ line, column, kind, confidence })),
  }] : []);
  const reasons = tree.truncated ? ["graphLimit"] : [];
  const calls = { direction: "outgoing", targets, truncated: tree.truncated, reasons };
  if (size(calls) > budget) {
    calls.truncated = true;
    reasons.push("maxChars");
    while (targets.length && size(calls) > budget) targets.pop();
  }
  return calls;
}

export async function readDeclaration(
  pipeline: IndexPipeline, index: ReadIndex, locator: SymbolLocator, maxLines: number, maxChars: number, includeCalls = false,
) {
  const find = () => declarations(pipeline.store, locator);
  const matches = find();
  const symbol = matches.length === 1 ? matches[0] : undefined;
  const file = locator.file ?? symbol?.file;
  const stamp = file && pipeline.store.fileStamp(file);
  if (!file || (!stamp && !symbol)) return suggestions(pipeline.store, locator, matches, index, maxChars);
  const fail = (error: string) => {
    const result = { index, error };
    return size(result) <= maxChars ? result : tooSmall;
  };
  if (!stamp || !stamp.contentHash || stamp.status !== "indexed" || (symbol && stamp.id !== symbol.fileId)) {
    return fail("Declaration not current. Check index_status and retry after indexing.");
  }
  const read = await pipeline.readListedFile(file);
  if ("skipped" in read) return fail('Cannot read project file (' + read.skipped + ').');
  const text = decode(read.raw);
  if (text === undefined) return fail("Binary or invalid UTF-8 file.");
  // Size and mtime alone cannot detect same-length edits. Recheck the selection after async I/O too.
  const hash = createHash("sha1").update(read.raw).digest("hex");
  const current = pipeline.store.fileStamp(file);
  const confirmed = find();
  const changed = confirmed.length !== matches.length || (symbol && (confirmed[0]?.id !== symbol.id ||
    confirmed[0]?.fileId !== symbol.fileId || JSON.stringify(position(confirmed[0])) !== JSON.stringify(position(symbol))));
  if (hash !== stamp.contentHash || current?.contentHash !== hash || current.status !== "indexed" || current.id !== stamp.id || changed) {
    if (hash !== stamp.contentHash && current?.contentHash === stamp.contentHash) pipeline.prioritize([file], true);
    return fail("Stale declaration or changed file. Retry after indexing.");
  }
  if (!symbol) return suggestions(pipeline.store, locator, confirmed, index, maxChars);
  if (locator.line && locator.column) {
    const offset = lineStart(text, locator.line);
    const newline = text.indexOf("\n", offset);
    if (offset < 0 || offset + locator.column - 1 >= (newline < 0 ? text.length : newline)) {
      return suggestions(pipeline.store, locator, [], index, maxChars);
    }
  }
  const start = lineStart(text, symbol.line);
  const last = Math.min(symbol.endLine, symbol.line + maxLines - 1);
  const lastStart = last === symbol.line ? start : lineStart(text, last);
  const from = start + symbol.column - 1;
  const end = last < symbol.endLine ? text.indexOf("\n", lastStart) : lastStart + symbol.endColumn - 1;
  if (start < 0 || lastStart < 0 || end <= from || end > text.length) return fail("Invalid declaration range. Check index_status.");
  const source = text.slice(from, Math.min(end, from + maxChars)).replace(/\r\n/g, "\n").replace(/\r$/, "");
  const preview = {
    index, symbol: position(symbol), startLine: symbol.line, endLine: last,
    source, truncated: last < symbol.endLine || end - from > maxChars,
  };
  // Preserve small explicit previews, and complete reads with a larger explicit budget.
  if (isTypeLike(symbol) && (preview.truncated || size(preview) > maxChars)) {
    const reason = last < symbol.endLine ? "maxLines" : "maxChars";
    if (symbol.endLine - symbol.line + 1 > DEFAULT_LINES) return typeOutline(pipeline.store, index, symbol, reason, maxChars);
    const typeEnd = last === symbol.endLine ? end : lineStart(text, symbol.endLine) + symbol.endColumn - 1;
    if (typeEnd - from > DEFAULT_CHARS ||
        size({ ...preview, source: text.slice(from, typeEnd).replace(/\r\n/g, "\n") }) > DEFAULT_CHARS) {
      return typeOutline(pipeline.store, index, symbol, reason, maxChars);
    }
  }
  // Spend spare space first. On long methods share the budget with source.
  const result: typeof preview & { calls?: ReturnType<typeof directCalls> } = preview;
  if (includeCalls && isCallable(symbol)) {
    const spare = maxChars - size(preview) - ',"calls":'.length;
    result.calls = directCalls(pipeline.store, symbol, Math.max(spare, Math.floor(maxChars / 3)));
  }
  if (size(result) > maxChars) {
    result.truncated = true;
    let low = 0;
    let high = source.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      result.source = source.slice(0, middle);
      if (size(result) <= maxChars) low = middle;
      else high = middle - 1;
    }
    result.source = source.slice(0, low).replace(/[\uD800-\uDBFF]$/, "").replace(/\n$/, "");
  }
  if (!result.source) return tooSmall;
  result.endLine = symbol.line + result.source.split("\n").length - 1;
  return size(result) <= maxChars ? result : tooSmall;
}

export interface TextOptions {
  query: string;
  paths?: string[];
  extensions?: string[];
  caseSensitive?: boolean;
  limit?: number;
  context?: number;
  maxChars?: number;
}

interface TextHit {
  file: string;
  line: number;
  column: number;
  text: string;
  before?: string[];
  after?: string[];
  clipped?: boolean;
}

const MAX_SCAN_FILES = 5000;
const MAX_SCAN_BYTES = 64 * 1024 * 1024;

function snippet(hit: TextHit, text: string, start: number, end: number, context: number, width: number) {
  // A match near the end of a minified file must remain visible.
  const clip = (line: string, at = 0): string => {
    if (line.length <= width) return line;
    hit.clipped = true;
    const offset = Math.max(0, Math.min(at - Math.floor(width / 4), line.length - width));
    return (offset ? "…" : "") + line.slice(offset, offset + width).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "") +
      (offset + width < line.length ? "…" : "");
  };
  const content = (from: number, to: number) => text.slice(from, to - (text[to - 1] === "\r" ? 1 : 0));
  hit.text = clip(content(start, end), hit.column - 1);
  for (let i = 0; i < context && start > 0; i++) {
    const previous = start < 2 ? 0 : text.lastIndexOf("\n", start - 2) + 1;
    (hit.before ??= []).unshift(clip(content(previous, start - 1)));
    start = previous;
  }
  for (let i = 0; i < context && end + 1 < text.length; i++) {
    const next = text.indexOf("\n", end + 1);
    (hit.after ??= []).push(clip(content(end + 1, next < 0 ? text.length : next)));
    end = next < 0 ? text.length : next;
  }
}

/** Literal search, first occurrence per line. Stop on a result or scan cap, without claiming a total. */
export async function scanText(
  pipeline: IndexPipeline, index: object, include: (path: string) => boolean,
  input: TextOptions & Required<Pick<TextOptions, "context" | "limit" | "maxChars">> & { adjusted?: Record<string, number>; pathFilter?: boolean },
) {
  const { maxChars, limit, context } = input;
  const extensions = input.extensions?.map((ext) => "." + ext.replace(/^\./, "").toLowerCase());
  const regex = new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), input.caseSensitive ? "gu" : "giu");
  const matches: TextHit[] = [];
  const skipped: Record<string, number> = {};
  const reasons = new Set<string>();
  let pathFiles = 0;
  let scanned = 0;
  let bytes = 0;
  let used = 0;
  const metadata = () => ({ index, scanned, skipped, ...(input.adjusted && { adjusted: input.adjusted }), truncated: reasons.size > 0, reasons: [...reasons] });
  const extras: { pathMiss?: true; hint?: string } = {};
  const result = () => ({ ...metadata(), ...extras, matches });
  scan: for (const file of pipeline.listFiles()) {
    if (!include(file)) continue;
    pathFiles++;
    if (extensions?.length && !extensions.some((ext) => file.toLowerCase().endsWith(ext))) continue;
    if (scanned >= MAX_SCAN_FILES || bytes >= MAX_SCAN_BYTES) {
      reasons.add("scanBudget");
      break;
    }
    scanned++;
    const remaining = MAX_SCAN_BYTES - bytes;
    const read = await pipeline.readListedFile(file, remaining);
    if ("skipped" in read) {
      if (read.skipped === "tooLarge" && remaining < pipeline.fileSizeLimit) {
        reasons.add("scanBudget");
        break;
      }
      skipped[read.skipped] = (skipped[read.skipped] ?? 0) + 1;
      continue;
    }
    bytes += read.raw.length;
    const text = decode(read.raw);
    if (text === undefined) {
      skipped.binary = (skipped.binary ?? 0) + 1;
      continue;
    }
    regex.lastIndex = 0;
    let start = 0;
    let line = 1;
    for (let match = regex.exec(text); match; match = regex.exec(text)) {
      if (matches.length >= limit) {
        reasons.add("limit");
        break scan;
      }
      for (let i = start; i < match.index; i++) {
        if (text[i] === "\n") {
          start = i + 1;
          line++;
        }
      }
      const end = text.indexOf("\n", match.index);
      const makeHit = (lines: number, width: number): TextHit => {
        const hit: TextHit = { file, line, column: match.index - start + 1, text: "" };
        snippet(hit, text, start, end < 0 ? text.length : end, lines, width);
        return hit;
      };
      let width = 480;
      let hit = makeHit(context, width);
      if (hit.clipped) reasons.add("lineClipped");
      const fits = () => size({ ...metadata(), matches: [] }) + used + size(hit) <= maxChars;
      if (!fits()) {
        reasons.add("maxChars");
        // Sacrifice context before dropping the matching line, especially for minified files.
        if (context) hit = makeHit(0, width);
        const minimum = Math.ceil(input.query.length * 4 / 3);
        while (!fits() && width > minimum) {
          width = Math.max(minimum, Math.floor(width / 2));
          hit = makeHit(0, width);
        }
        if (fits()) matches.push(hit);
        break scan;
      }
      used += size(hit) + 1;
      matches.push(hit);
      if (end < 0) break;
      regex.lastIndex = start = end + 1;
      line++;
    }
  }
  if (!matches.length) {
    const pathFilter = input.pathFilter === true;
    if (pathFiles === 0 && pathFilter) extras.pathMiss = true;
    const hint = emptyTextHint(input, pathFilter, index, pathFiles, scanned, reasons);
    if (hint) extras.hint = hint;
  }
  while (matches.length && size(result()) > maxChars) {
    matches.pop();
    reasons.add("maxChars");
  }
  if (size(result()) <= maxChars) return result();
  // A hint never justifies exceeding a tight budget on an otherwise empty result.
  delete extras.hint;
  return size(result()) <= maxChars ? result() : tooSmall;
}

function rootLabels(index: object): string[] {
  const roots = (index as { roots?: unknown }).roots;
  if (!Array.isArray(roots)) return [];
  return roots.filter((r): r is string => typeof r === "string").map((r) => r.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || r);
}

/** Actionable next step for a 0-match response, distinguishing wrong `paths` from a real literal miss. */
function emptyTextHint(
  input: TextOptions, pathFilter: boolean, index: object, pathFiles: number, scanned: number, reasons: Set<string>,
): string | undefined {
  const partial = (index as { partial?: boolean; filesPending?: number }).partial ? " Index is partial (filesPending > 0); retry or check index_status." : "";
  if (reasons.has("maxChars")) {
    return "Matches were found but exceed maxChars; raise maxChars or omit context.";
  }
  if (pathFiles === 0 && pathFilter) {
    const labels = rootLabels(index);
    const multi = labels.length > 1
      ? ` Multi-root relative paths apply to every root; target one root with <folder>/<subpath> (folders: ${labels.join(", ")}) or an absolute path.`
      : "";
    return `paths matched 0 indexed files: each entry must be an existing directory/file prefix (not a glob or guessed folder), and ignored files are not listed.${multi} Retry without paths or locate real folders with search_file.${partial}`;
  }
  if (pathFiles > 0 && scanned === 0 && input.extensions?.length) {
    return `paths matched ${pathFiles} files, but extensions matched none. Drop extensions or check file suffixes.`;
  }
  if (scanned === 0) {
    return `Index lists no matching files to scan; check index.partial/filesPending or index_status.${partial}`;
  }
  if (reasons.has("scanBudget")) {
    return `Scanned ${scanned} files without a match before hitting the scan budget (coverage incomplete). Narrow with a known paths prefix or extensions, or use search_symbol for declarations.`;
  }
  const parts: string[] = [];
  if (/^[\w$.]{2,80}$/.test(input.query) && /[A-Za-z_]/.test(input.query)) {
    parts.push("If looking for a code declaration or its callers, prefer search_symbol or find_references");
  } else if (input.query.trim().length > 12 || /\s/.test(input.query.trim())) {
    parts.push("Try a shorter distinctive substring; for Markdown docs/headings use search_docs with keywords");
  }
  if (input.caseSensitive) parts.push("caseSensitive is on; retry with default case-insensitive matching");
  if (pathFilter) parts.push(`scanned ${scanned} files under paths; omit or widen paths to cover the whole workspace`);
  if (!parts.length) parts.push("No literal match in scanned files; try a shorter fragment or check index.partial");
  return parts.slice(0, 2).join("; ") + "." + partial;
}
