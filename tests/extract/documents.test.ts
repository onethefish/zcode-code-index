import { describe, expect, it } from "vitest";
import { docLangFor, extractDocument, isDocLang } from "../../src/extract/documents.js";
import type { DocSectionDef } from "../../src/extract/types.js";

function sections(lang: string, source: string): DocSectionDef[] {
  return extractDocument(lang, source).sections ?? [];
}

describe("document extraction", () => {
  it("recognizes documentation file extensions", () => {
    expect(docLangFor("docs/PRD.md")).toBe("markdown");
    expect(docLangFor("README.markdown")).toBe("markdown");
    expect(docLangFor("src/page.mdx")).toBe("markdown");
    expect(docLangFor("notes.txt")).toBe("text");
    expect(docLangFor("src/main.ts")).toBeUndefined();
    expect(isDocLang("markdown")).toBe(true);
    expect(isDocLang("typescript")).toBe(false);
  });

  it("splits markdown into a preamble and heading sections with breadcrumb paths and line ranges", () => {
    const source = [
      "Intro line",
      "",
      "# Title",
      "",
      "Body one",
      "## Sub A",
      "A text",
      "### Deep",
      "Deep text",
      "## Sub B",
      "B text",
      "# Second",
      "Second body",
    ].join("\n");
    const result = sections("markdown", source);
    expect(result.map((section) => `${section.level}:${section.title}@${section.path}:${section.line}-${section.endLine}`)).toEqual([
      "0:@:1-2",
      "1:Title@Title:3-5",
      "2:Sub A@Title > Sub A:6-7",
      "3:Deep@Title > Sub A > Deep:8-9",
      "2:Sub B@Title > Sub B:10-11",
      "1:Second@Second:12-13",
    ]);
    expect(result[0]).toMatchObject({ contentStartLine: 1, content: "Intro line\n" });
    expect(result[1]).toMatchObject({ contentStartLine: 4, content: "\nBody one" });
    expect(result[2]).toMatchObject({ contentStartLine: 7, content: "A text" });
    expect(result[4]).toMatchObject({ contentStartLine: 11, content: "B text" });
  });

  it("ignores headings inside fenced code blocks and strips closing hashes", () => {
    const source = [
      "# Real ##",
      "```bash",
      "# not a heading",
      "## still code",
      "```",
      "~~~md",
      "# also not",
      "~~~",
      "## After ###",
      "tail",
    ].join("\n");
    const result = sections("markdown", source);
    expect(result.map((section) => `${section.level}:${section.title}:${section.line}-${section.endLine}`)).toEqual([
      "1:Real:1-8",
      "2:After:9-10",
    ]);
    expect(result[0]!.content).toContain("# not a heading");
    expect(result[1]).toMatchObject({ path: "Real > After", contentStartLine: 10, content: "tail" });
  });

  it("handles CRLF line endings and documents without headings as one preamble section", () => {
    const crlf = sections("markdown", "# A\r\nbody\r\n## B\r\nb\r\n");
    expect(crlf.map((section) => `${section.title}:${section.line}-${section.endLine}:${section.contentStartLine}`)).toEqual(["A:1-2:2", "B:3-4:4"]);
    const plain = sections("markdown", "just text\nmore text\n");
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ level: 0, title: "", line: 1, endLine: 2, contentStartLine: 1, content: "just text\nmore text" });
  });

  it("ignores front matter, HTML comments and hash-only heading text", () => {
    const source = ["---", "# deploy config", "title: X", "---", "# Real", "body"].join("\n");
    const frontMatter = sections("markdown", source);
    expect(frontMatter.map((section) => `${section.level}:${section.title}:${section.line}-${section.endLine}`)).toEqual(["1:Real:5-6"]);
    expect(frontMatter[0]!.content).toBe("body");

    const commented = ["# Real", "<!--", "## Table of Contents", "-->", "## After", "tail"].join("\n");
    expect(sections("markdown", commented).map((section) => `${section.title}:${section.line}-${section.endLine}`)).toEqual(["Real:1-4", "After:5-6"]);

    const emptyHeading = sections("markdown", "## ###\nbody\n");
    expect(emptyHeading.map((section) => `${section.level}:${section.title}`)).toEqual(["2:"]);
  });

  it("indexes plain text as a single section and skips blank files", () => {
    const text = sections("text", "第一行\n第二行动态\n");
    expect(text).toHaveLength(1);
    expect(text[0]).toMatchObject({ level: 0, title: "", path: "", line: 1, endLine: 2, contentStartLine: 1, content: "第一行\n第二行动态" });
    expect(sections("text", "  \n\n")).toEqual([]);
    expect(sections("markdown", "")).toEqual([]);
  });
});
