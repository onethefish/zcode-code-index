import type { DocSectionRow } from "../index/store.js";

export interface DocLineHit {
  /** 1-based line in the file. */
  line: number;
  /** Trimmed line text, clipped around the first match. */
  text: string;
}

export interface DocSectionMatch {
  file: string;
  /** Heading text ('' for the preamble or plain-text files). */
  heading: string;
  /** Heading breadcrumb including this heading (`A > B`); '' for preamble. */
  headingPath: string;
  level: number;
  /** 1-based line of the heading (preamble: 1). */
  line: number;
  endLine: number;
  occurrences: number;
  lines: DocLineHit[];
  /** Original query terms found in this section; only present for any-term (relaxed) matches. */
  matchedTerms?: string[];
}

export interface DocMatchOptions {
  /** Require every term to occur in the section. Default true; false ranks by how many terms match. */
  requireAll?: boolean;
}

export interface DocOutlineNode {
  name: string;
  kind: "heading";
  level: number;
  line: number;
  /** Last line of this heading's whole subtree. */
  endLine: number;
  children: DocOutlineNode[];
}

const MAX_LINES_PER_SECTION = 5;
const SNIPPET_LENGTH = 200;

/**
 * Splits a query into whitespace-separated terms; double-quoted phrases stay one term.
 * Common CJK quotation marks are normalized to `"`, and a stray/unclosed quote is
 * ignored instead of leaking into the search term.
 */
export function splitDocTerms(query: string): string[] {
  const normalized = query.replace(/[\u201c\u201d\u201e\u201f\u300c\u300d\u300e\u300f]/g, '"');
  const raw: string[] = [];
  let index = 0;
  while (index < normalized.length) {
    while (index < normalized.length && /\s/.test(normalized[index]!)) index++;
    if (index >= normalized.length) break;
    if (normalized[index] === '"') {
      const close = normalized.indexOf('"', index + 1);
      const end = close < 0 ? normalized.length : close;
      const phrase = normalized.slice(index + 1, end).trim();
      if (phrase) raw.push(phrase);
      index = close < 0 ? normalized.length : close + 1;
    } else {
      let end = index;
      while (end < normalized.length && !/\s/.test(normalized[end]!) && normalized[end] !== '"') end++;
      const word = normalized.slice(index, end).trim();
      if (word) raw.push(word);
      index = end;
    }
  }
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const term of raw) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * Scores the sections returned by the store for a query and builds per-line hits.
 * With `requireAll` (the default) every term must appear in the section (title or
 * body), as enforced by the SQL filter. With `requireAll: false`, sections matching
 * at least one term are returned, ranked first by how many terms matched.
 */
export function findDocMatches(
  rows: DocSectionRow[],
  terms: string[],
  limit: number,
  options: DocMatchOptions = {},
): { total: number; matches: DocSectionMatch[] } {
  const requireAll = options.requireAll ?? true;
  const termsLower = terms.map((term) => term.toLowerCase());
  const scored: Array<{ match: DocSectionMatch; score: number }> = [];
  for (const row of rows) {
    const titleLower = row.title.toLowerCase();
    const pathLower = row.path.toLowerCase();
    const contentLowerAll = row.content.toLowerCase();
    // Defensive: the SQL filter already enforces this, but keep the function correct on raw input.
    const matchedIndices: number[] = [];
    for (let index = 0; index < termsLower.length; index++) {
      const term = termsLower[index]!;
      if (titleLower.includes(term) || pathLower.includes(term) || contentLowerAll.includes(term)) matchedIndices.push(index);
    }
    if (requireAll ? matchedIndices.length !== termsLower.length : matchedIndices.length === 0) continue;
    const matchedTermsLower = matchedIndices.map((index) => termsLower[index]!);
    const matchedCount = matchedIndices.length;
    let titleOccurrences = 0;
    let pathOccurrences = 0;
    let titleTerms = 0;
    let pathTerms = 0;
    for (const term of matchedTermsLower) {
      const inTitle = countOccurrences(titleLower, term);
      if (inTitle > 0) {
        titleOccurrences += inTitle;
        titleTerms++;
        continue;
      }
      const inPath = countOccurrences(pathLower, term);
      if (inPath > 0) {
        pathOccurrences += inPath;
        pathTerms++;
      }
    }
    let occurrences = titleOccurrences + pathOccurrences;
    const lines: DocLineHit[] = [];
    if (titleOccurrences > 0 || pathOccurrences > 0) {
      // Show the breadcrumb when an ancestor heading matched; it also contains this heading's title.
      const header = pathOccurrences > 0 && row.path ? row.path : row.title;
      lines.push({ line: row.line, text: clipSnippet(header, matchedTermsLower) });
    }
    const bodyLines = row.content.split("\n");
    for (let index = 0; index < bodyLines.length; index++) {
      const text = bodyLines[index]!;
      if (!text) continue;
      const lower = text.toLowerCase();
      let lineOccurrences = 0;
      for (const term of matchedTermsLower) lineOccurrences += countOccurrences(lower, term);
      if (lineOccurrences === 0) continue;
      occurrences += lineOccurrences;
      if (lines.length < MAX_LINES_PER_SECTION) {
        lines.push({ line: row.contentStartLine + index, text: clipSnippet(text, matchedTermsLower) });
      }
    }
    if (lines.length === 0) continue;
    const match: DocSectionMatch = {
      file: row.file,
      heading: row.title,
      headingPath: row.path,
      level: row.level,
      line: row.line,
      endLine: row.endLine,
      occurrences,
      lines,
    };
    if (!requireAll) match.matchedTerms = matchedIndices.map((index) => terms[index]!);
    const headerTerms = titleTerms + pathTerms;
    // Cap raw repetition so a huge section repeating one word cannot drown out focused matches.
    const occurrenceScore = Math.min(occurrences, 10);
    const matchCountBonus = requireAll ? 0 : matchedCount * 30;
    const score =
      (occurrenceScore +
        titleTerms * 10 +
        pathTerms * 4 +
        (headerTerms === matchedCount && matchedCount > 1 ? 5 : 0) +
        matchCountBonus) *
      hiddenPathFactor(row.file);
    scored.push({ match, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.match.file.localeCompare(b.match.file) ||
      a.match.line - b.match.line,
  );
  return { total: scored.length, matches: scored.slice(0, limit).map((entry) => entry.match) };
}

/** Tooling/spec folders that live in dot-directories are useful but rarely the primary docs. */
function hiddenPathFactor(file: string): number {
  const hidden = file.split(/[\\/]/).some((segment) => segment.startsWith(".") && segment !== "." && segment !== "..");
  return hidden ? 0.4 : 1;
}

/** Nested heading outline of one document (preamble/plain text has no headings). */
export function buildDocOutline(rows: DocSectionRow[]): DocOutlineNode[] {
  const headings = rows.filter((row) => row.level >= 1).sort((a, b) => a.line - b.line || a.ordinal - b.ordinal);
  const lastLine = rows.reduce((max, row) => Math.max(max, row.endLine), 0);
  const roots: DocOutlineNode[] = [];
  const stack: DocOutlineNode[] = [];
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]!;
    let endLine = lastLine;
    for (let next = index + 1; next < headings.length; next++) {
      if (headings[next]!.level <= heading.level) {
        endLine = headings[next]!.line - 1;
        break;
      }
    }
    const node: DocOutlineNode = { name: heading.title, kind: "heading", level: heading.level, line: heading.line, endLine, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.level >= heading.level) stack.pop();
    if (stack.length > 0) stack[stack.length - 1]!.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

function countOccurrences(haystackLower: string, needleLower: string): number {
  if (!needleLower) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystackLower.indexOf(needleLower, from);
    if (index < 0) return count;
    count++;
    from = index + needleLower.length;
  }
}

function clipSnippet(line: string, termsLower: string[]): string {
  const trimmed = line.trim();
  if (trimmed.length <= SNIPPET_LENGTH) return trimmed;
  const lower = trimmed.toLowerCase();
  let first = -1;
  for (const term of termsLower) {
    const index = lower.indexOf(term);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }
  let start = first < 0 ? 0 : Math.max(0, first - Math.floor(SNIPPET_LENGTH / 3));
  const end = Math.min(trimmed.length, start + SNIPPET_LENGTH);
  if (end - start < SNIPPET_LENGTH) start = Math.max(0, end - SNIPPET_LENGTH);
  return `${start > 0 ? "…" : ""}${trimmed.slice(start, end)}${end < trimmed.length ? "…" : ""}`;
}
