import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import type { IndexPipeline } from "../index/pipeline.js";
import type { SymbolRow } from "../index/store.js";
import { locateSymbol, type SymbolLocator } from "./resolve.js";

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

export async function readDeclaration(pipeline: IndexPipeline, index: object, locator: SymbolLocator, maxLines: number, maxChars: number) {
  // No fuzzy file stems or intermediate container names when returning source.
  const find = () => locateSymbol(pipeline.store, locator).filter((s) =>
    (!locator.file || s.file === locator.file) &&
    (!locator.container || ("." + s.container.toLowerCase()).endsWith("." + locator.container.toLowerCase())),
  );
  const matches = find();
  const symbol = matches[0];
  if (!symbol || matches.length > 1) {
    const candidates = matches.slice(0, 8).map((s) => ({ ...position(s), signature: s.signature }));
    const result = {
      index, candidates, total: matches.length, truncated: candidates.length < matches.length,
      error: symbol ? "Ambiguous declaration. Specify container, kind or file + line and column." : "No matching declaration in the index.",
    };
    while (candidates.length && size(result) > maxChars) {
      candidates.pop();
      result.truncated = true;
    }
    return size(result) <= maxChars ? result : tooSmall;
  }
  const fail = (error: string) => {
    const result = { index, error };
    return size(result) <= maxChars ? result : tooSmall;
  };
  const stamp = pipeline.store.fileStamp(symbol.file);
  if (!stamp?.contentHash || stamp.status !== "indexed" || stamp.id !== symbol.fileId) {
    return fail("Declaration not current. Check index_status and retry after indexing.");
  }
  const read = await pipeline.readListedFile(symbol.file);
  if ("skipped" in read) return fail('Cannot read project file (' + read.skipped + ').');
  const text = decode(read.raw);
  if (text === undefined) return fail("Binary or invalid UTF-8 file.");
  // Size and mtime alone cannot detect same-length edits. Recheck the selection after async I/O too.
  const hash = createHash("sha1").update(read.raw).digest("hex");
  const current = pipeline.store.fileStamp(symbol.file);
  const confirmed = find();
  if (hash !== stamp.contentHash || current?.contentHash !== hash || current.status !== "indexed" ||
      confirmed.length !== 1 || confirmed[0]?.id !== symbol.id || confirmed[0]?.fileId !== symbol.fileId ||
      JSON.stringify(position(confirmed[0])) !== JSON.stringify(position(symbol))) {
    if (hash !== stamp.contentHash && current?.contentHash === stamp.contentHash) pipeline.prioritize([symbol.file], true);
    return fail("Stale declaration or changed file. Retry after indexing.");
  }
  const start = lineStart(text, symbol.line);
  const last = Math.min(symbol.endLine, symbol.line + maxLines - 1);
  const lastStart = last === symbol.line ? start : lineStart(text, last);
  const from = start + symbol.column - 1;
  const end = last < symbol.endLine ? text.indexOf("\n", lastStart) : lastStart + symbol.endColumn - 1;
  if (start < 0 || lastStart < 0 || end <= from || end > text.length) return fail("Invalid declaration range. Check index_status.");
  const result = {
    index, symbol: position(symbol), startLine: symbol.line, endLine: last,
    source: text.slice(from, Math.min(end, from + maxChars)).replace(/\r\n/g, "\n").replace(/\r$/, ""),
    truncated: last < symbol.endLine || end - from > maxChars,
  };
  if (size(result) > maxChars) {
    result.truncated = true;
    const source = result.source;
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
  input: TextOptions & Required<Pick<TextOptions, "context" | "limit" | "maxChars">>,
) {
  const { maxChars, limit, context } = input;
  const extensions = input.extensions?.map((ext) => "." + ext.replace(/^\./, "").toLowerCase());
  const regex = new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), input.caseSensitive ? "gu" : "giu");
  const matches: TextHit[] = [];
  const skipped: Record<string, number> = {};
  const reasons = new Set<string>();
  let scanned = 0;
  let bytes = 0;
  let used = 0;
  const metadata = () => ({ index, scanned, skipped, truncated: reasons.size > 0, reasons: [...reasons] });
  const result = () => ({ ...metadata(), matches });
  scan: for (const file of pipeline.listFiles()) {
    if (!include(file) || (extensions?.length && !extensions.some((ext) => file.toLowerCase().endsWith(ext)))) continue;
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
  while (matches.length && size(result()) > maxChars) {
    matches.pop();
    reasons.add("maxChars");
  }
  return size(result()) <= maxChars ? result() : tooSmall;
}
