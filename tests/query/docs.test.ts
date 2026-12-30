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
    expect(found.matches[0]).toMatchObject({ headingPath: "需求总览 > 动态页签", line: 5 });
    // Excerpts are `line: text` strings: the matched breadcrumb, then matching body lines.
    expect(found.matches[0]!.lines).toEqual(["5: 需求总览 > 动态页签", "7: 动态页签展示最新动态和提醒。"]);

    const limited = findDocMatches(rows, ["动态"], 1);
    expect(limited.total).toBe(2);
    expect(limited.matches).toHaveLength(1);
    expect(limited.matches[0]!.headingPath).toBe("需求总览 > 动态页签");
  });

  it("clips long lines around the first match", () => {
    const long = `${"前".repeat(220)}关键词${"后".repeat(200)}`;
    const found = findDocMatches([row({ content: long, contentStartLine: 1 })], ["关键词"], 5);
    const text = found.matches[0]!.lines[0]!;
    expect(text).toContain("关键词");
    expect(text.length).toBeLessThanOrEqual(168);
    expect(text.startsWith("1: …")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
  });

  it("ranks relaxed any-term matches by matched term count and reports matchedTerms", () => {
    const rows = [
      row({ id: 1, file: "docs/live.md", title: "直播审核", path: "直播审核", contentStartLine: 2, content: "直播与审核流程" }),
      row({ id: 2, file: "docs/partial.md", title: "其他", path: "其他", contentStartLine: 2, content: "只提到直播" }),
      row({ id: 3, file: "docs/audit.md", title: "审核说明", path: "审核说明", contentStartLine: 2, content: "只提到审核" }),
    ];
    const found = findDocMatches(rows, ["直播", "审核"], 10, { requireAll: false });
    expect(found.total).toBe(3);
    expect(found.matches[0]).toMatchObject({ file: "docs/live.md", matchedTerms: ["直播", "审核"] });
    expect(found.matches[1]).toMatchObject({ file: "docs/audit.md", matchedTerms: ["审核"] });
    expect(found.matches[2]).toMatchObject({ file: "docs/partial.md", matchedTerms: ["直播"] });
    // Strict matching produces the same payload without matchedTerms.
    const strict = findDocMatches(rows, ["直播", "审核"], 10);
    expect(strict.matches).toHaveLength(1);
    expect(strict.matches[0]!.matchedTerms).toBeUndefined();
  });

  it("demotes hidden tooling directories and caps repeated occurrences", () => {
    const hidden = findDocMatches(
      [
        row({ id: 1, file: ".spec-flow-kit/spec.md", title: "动态", path: "动态", contentStartLine: 2, content: "动态" }),
        row({ id: 2, file: "docs/guide.md", title: "动态", path: "动态", contentStartLine: 2, content: "动态" }),
      ],
      ["动态"],
      10,
    );
    expect(hidden.matches.map((match) => match.file)).toEqual(["docs/guide.md", ".spec-flow-kit/spec.md"]);

    const noisy = findDocMatches(
      [
        row({ id: 1, file: "docs/noisy.md", title: "其他", path: "其他", contentStartLine: 2, content: Array.from({ length: 200 }, () => "动态").join(" ") }),
        row({ id: 2, file: "docs/focused.md", title: "动态页签", path: "动态页签", contentStartLine: 2, content: "动态展示" }),
      ],
      ["动态"],
      10,
    );
    expect(noisy.matches[0]!.file).toBe("docs/focused.md");
  });
});
