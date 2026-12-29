import { describe, expect, it } from "vitest";
import type { DocSectionRow } from "../../src/index/store.js";
import { findDocMatches, splitDocTerms } from "../../src/query/docs.js";

function row(overrides: Partial<DocSectionRow>): DocSectionRow {
  return {
    id: 1,
    fileId: 1,
    file: "docs/a.md",
    ordinal: 0,
    level: 1,
    title: "",
    path: "",
    line: 1,
    endLine: 1,
    contentStartLine: 2,
    content: "",
    ...overrides,
  };
}

describe("documentation query helpers", () => {
  it("splits terms and understands ASCII/CJK quotes and stray quotes", () => {
    expect(splitDocTerms("a \"b c\" d a")).toEqual(["a", "b c", "d"]);
    expect(splitDocTerms("“动态 页签”")).toEqual(["动态 页签"]);
    expect(splitDocTerms("「动态页签」")).toEqual(["动态页签"]);
    expect(splitDocTerms("\"动态页签")).toEqual(["动态页签"]);
    expect(splitDocTerms("动态页签\"")).toEqual(["动态页签"]);
    expect(splitDocTerms("   ")).toEqual([]);
  });

  it("matches ancestor heading breadcrumbs, counts occurrences and respects limit", () => {
    const rows = [
      row({ id: 1, title: "动态页签", path: "需求总览 > 动态页签", line: 5, endLine: 8, contentStartLine: 6, content: "\n动态页签展示最新动态和提醒。" }),
      row({ id: 2, title: "需求总览", path: "需求总览", line: 1, endLine: 4, contentStartLine: 2, content: "\n本产品管理小组动态与主题。" }),
    ];
    const found = findDocMatches(rows, ["需求总览", "提醒"], 10);
    expect(found.total).toBe(1);
    expect(found.matches[0]).toMatchObject({ heading: "动态页签", headingPath: "需求总览 > 动态页签", line: 5 });
    expect(found.matches[0]!.lines).toEqual([
      { line: 5, text: "需求总览 > 动态页签" },
      { line: 7, text: "动态页签展示最新动态和提醒。" },
    ]);

    const limited = findDocMatches(rows, ["动态"], 1);
    expect(limited.total).toBe(2);
    expect(limited.matches).toHaveLength(1);
    expect(limited.matches[0]!.heading).toBe("动态页签");
  });

  it("clips long lines around the first match", () => {
    const long = `${"前".repeat(220)}关键词${"后".repeat(200)}`;
    const found = findDocMatches([row({ content: long, contentStartLine: 1 })], ["关键词"], 5);
    const text = found.matches[0]!.lines[0]!.text;
    expect(text).toContain("关键词");
    expect(text.length).toBeLessThanOrEqual(202);
    expect(text.startsWith("…")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
  });
});
