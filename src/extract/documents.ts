import type { DocSectionDef, FileIndexData } from "./types.js";

export interface DocumentLanguage {
  readonly lang: string;
  readonly extensions: readonly string[];
}

/** Documentation formats indexed alongside source files (no tree-sitter grammar required). */
export const DOC_LANGUAGES: readonly DocumentLanguage[] = [
  { lang: "markdown", extensions: ["md", "markdown", "mdx"] },
  { lang: "text", extensions: ["txt"] },
];

const DOC_LANG_SET = new Set(DOC_LANGUAGES.map((language) => language.lang));

/** The document language responsible for a file path, by extension. */
export function docLangFor(filePath: string): string | undefined {
  const dot = filePath.lastIndexOf(".");
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (dot <= slash || dot === filePath.length - 1) return undefined;
  const extension = filePath.slice(dot + 1).toLowerCase();
  return DOC_LANGUAGES.find((language) => language.extensions.includes(extension))?.lang;
}

export function isDocLang(lang: string): boolean {
  return DOC_LANG_SET.has(lang);
}

interface Heading {
  level: number;
  title: string;
  line: number;
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Extracts heading-delimited sections from documentation text. Markdown uses ATX
 * headings (`#` .. `######`), ignoring lines inside fenced code blocks; plain text
 * becomes a single preamble section. Never throws.
 */
export function extractDocument(lang: string, source: string): FileIndexData {
  const lines = source.split(/\r?\n/);
  // A trailing newline terminates the last line; it does not add an extra empty line.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const sections = lang === "markdown" ? markdownSections(lines) : textSections(lines);
  return { lang, package: "", symbols: [], refs: [], imports: [], sections };
}

function markdownSections(lines: string[]): DocSectionDef[] {
  const headings: Heading[] = [];
  let fence: { char: string; length: number } | null = null;
  let inComment = false;
  // YAML front matter is only front matter when closed by `---` / `...`; otherwise `---` is a rule.
  let frontMatterEnd = -1;
  if (lines.length > 1 && lines[0]!.trim() === "---") {
    for (let index = 1; index < lines.length; index++) {
      const trimmed = lines[index]!.trim();
      if (trimmed === "---" || trimmed === "...") {
        frontMatterEnd = index;
        break;
      }
    }
  }
  for (let index = 0; index < lines.length; index++) {
    if (index <= frontMatterEnd) continue;
    const line = lines[index]!;
    if (fence) {
      const closing = new RegExp(`^ {0,3}${escapeRegExp(fence.char)}{${fence.length},}[ \\t]*$`);
      if (closing.test(line)) fence = null;
      continue;
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    const commentStart = line.indexOf("<!--");
    if (commentStart >= 0) {
      if (line.indexOf("-->", commentStart + 4) < 0) inComment = true;
      continue;
    }
    const opened = FENCE_OPEN.exec(line);
    if (opened) {
      const marker = opened[1]!;
      fence = { char: marker[0]!, length: marker.length };
      continue;
    }
    const match = HEADING.exec(line);
    if (!match) continue;
    const level = match[1]!.length;
    // CommonMark permits an optional closing sequence of `#` separated from the text by spaces;
    // a heading whose whole text is hashes (`## ###`) is empty.
    let title = (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
    if (/^#+$/.test(title)) title = "";
    headings.push({ level, title, line: index + 1 });
  }

  const sections: DocSectionDef[] = [];
  if (headings.length === 0) {
    if (lines.some((line) => line.trim().length > 0)) addSection(sections, lines, 0, "", "", 1, 1, lines.length);
    return sections;
  }

  const firstHeadingLine = headings[0]!.line;
  const preambleStart = frontMatterEnd >= 0 ? frontMatterEnd + 1 : 0;
  const firstHeadingIndex = firstHeadingLine - 1;
  if (firstHeadingIndex > preambleStart && lines.slice(preambleStart, firstHeadingIndex).some((line) => line.trim().length > 0)) {
    addSection(sections, lines, 0, "", "", preambleStart + 1, preambleStart + 1, firstHeadingIndex);
  }
  const stack: Heading[] = [];
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index]!;
    while (stack.length > 0 && stack[stack.length - 1]!.level >= heading.level) stack.pop();
    const path = [...stack.map((item) => item.title), heading.title].filter(Boolean).join(" > ");
    stack.push(heading);
    const endLine = index + 1 < headings.length ? headings[index + 1]!.line - 1 : lines.length;
    addSection(sections, lines, heading.level, heading.title, path, heading.line, heading.line + 1, endLine);
  }
  return sections;
}

function textSections(lines: string[]): DocSectionDef[] {
  if (!lines.some((line) => line.trim().length > 0)) return [];
  return [addSection([], lines, 0, "", "", 1, 1, lines.length)];
}

/** Appends one section; `contentStartLine` is 1-based and `endLine` is inclusive (both may be empty). */
function addSection(
  sections: DocSectionDef[],
  lines: string[],
  level: number,
  title: string,
  path: string,
  line: number,
  contentStartLine: number,
  endLine: number,
): DocSectionDef {
  const startIndex = Math.max(0, contentStartLine - 1);
  const content = lines.slice(startIndex, endLine).join("\n");
  const section: DocSectionDef = { level, title, path, line, endLine, contentStartLine, content };
  sections.push(section);
  return section;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
