import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { analyzeCalls, findReferences, getFileStructure, getSymbolAt, indexStatus, searchDocs, searchFile, searchSymbol } from "../../src/mcp/tools.js";
import { callTree, locateSymbol, referencesOf } from "../../src/query/resolve.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

describe("code index tools", () => {
  let root: string;
  let data: string;
  let ctx: { pipeline: IndexPipeline; projectRoot: string };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "zcode-code-index-tools-"));
    data = await mkdtemp(join(tmpdir(), "zcode-code-index-tools-data-"));
    await write(
      root,
      "src/store.ts",
      `import { beta } from "./util";
import * as fs from "node:fs";
/** Holds items. */
export class Store {
  items: string[] = [];
  add(item: string) { this.items.push(item); return beta(item); }
}
export function alpha(n: number) { return new Store().add(String(n)); }
`,
    );
    await write(root, "src/util.ts", `export function beta(s: string) { return s.trim(); }\n`);
    await write(root, "src/main.ts", `import { alpha } from "./store";\nalpha(1);\n`);
    await write(
      root,
      "app/Sample.java",
      `package app;
import java.util.List;
/** Service. */
public class Service {
  public int serve(List<String> xs) { return xs.size() + helper(); }
  private static int helper() { return 1; }
}
`,
    );
    await write(
      root,
      "other/Other.java",
      `package other;
import app.Service;
public class Other {
  void run() { new Service().serve(null); }
  int helper() { return 2; }
}
`,
    );
    await write(
      root,
      "docs/prd.md",
      `# 需求总览

本产品管理小组动态与主题。

## 动态页签

动态页签展示最新动态和提醒。

## 主题列表

主题列表只展示主题。
`,
    );
    await write(root, "docs/notes.txt", "纯文本说明\n第二行：动态关键词与备注\n");
    const pipeline = await IndexPipeline.open({ root, storePath: join(data, "index.sqlite"), lockPath: join(data, "index.lock"), rescanIntervalMs: 0 });
    ctx = { pipeline, projectRoot: root };
    await pipeline.ensureFresh();
    await pipeline.waitUntilComplete(30_000);
  });

  afterAll(async () => {
    await ctx?.pipeline.close();
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });

  it("reports status", async () => {
    const status = (await indexStatus(ctx)) as { filesIndexed: number; filesPending: number; symbols: number; docSections: number; state: string };
    expect(status.filesIndexed).toBe(7);
    expect(status.filesPending).toBe(0);
    expect(status.state).toBe("ready");
    expect(status.symbols).toBeGreaterThan(10);
    expect(status.docSections).toBe(4);
  });

  it("ranks same-named symbols and narrows by path", async () => {
    const result = (await searchSymbol(ctx, { query: "beta" })) as { symbols: Array<{ name: string; file: string }>; total: number };
    expect(result.symbols.map((symbol) => `${symbol.name}@${symbol.file}`)).toEqual(["beta@src/util.ts"]);
    const narrowed = (await searchSymbol(ctx, { query: "beta", paths: ["src/util.ts"] })) as { symbols: Array<{ file: string }> };
    expect(narrowed.symbols.map((symbol) => symbol.file)).toEqual(["src/util.ts"]);
    const contains = (await searchSymbol(ctx, { query: "tolerate" }) as { symbols: unknown[] }).symbols;
    expect(contains).toEqual([]);
    const prefix = (await searchSymbol(ctx, { query: "hel", mode: "prefix" })) as { symbols: Array<{ name: string; container?: string }> };
    expect(prefix.symbols.map((symbol) => `${symbol.container}.${symbol.name}`).sort()).toEqual(["Other.helper", "Service.helper"]);
  });

  it("lists symbols compactly: no qualifiedName, modifiers, id or column; container without the package", async () => {
    const { symbols } = (await searchSymbol(ctx, { query: "serve" })) as { symbols: Array<Record<string, unknown>> };
    expect(symbols).toHaveLength(1);
    // `qualifiedName` is container + "." + name and the modifiers open the signature; a one-line declaration reports no endLine.
    expect(symbols[0]).toEqual({
      name: "serve",
      kind: "method",
      container: "Service",
      file: "app/Sample.java",
      line: 5,
      signature: expect.stringContaining("serve(List<String> xs)"),
    });
    // A top-level class in a packaged file has no container left once the package is stripped; multi-line declarations keep endLine.
    const service = (await searchSymbol(ctx, { query: "Service" })) as { symbols: Array<Record<string, unknown>> };
    expect(service.symbols[0]).toMatchObject({ name: "Service", kind: "class", file: "app/Sample.java", line: 4, endLine: 7, doc: "Service." });
    expect(service.symbols[0]).not.toHaveProperty("container");
  });

  it("resolves a call to the declaration its file imports", async () => {
    const store = ctx.pipeline.store;
    const refs = store.refsByName("beta", ["call"]);
    expect(refs.map((ref) => `${ref.file}:${ref.line}:${ref.container}`)).toEqual(["src/store.ts:6:Store.add"]);
    const utilBeta = store.symbolsByNameLower("beta").find((symbol) => symbol.file === "src/util.ts")!;
    const found = referencesOf(store, utilBeta, {});
    expect(found.references.map((ref) => `${ref.file}:${ref.line}`)).toEqual(["src/store.ts:6"]);
    expect(found.references[0]!.confidence).toBe("high");
    // Without the import (`fs` is imported but unused) nothing else resolves to util.beta.
    expect(found.files).toBe(1);
  });

  it("follows outgoing and incoming calls through methods and file-level code", async () => {
    const store = ctx.pipeline.store;
    const add = locateSymbol(store, { name: "add", container: "Store" })[0]!;
    expect(add.qualifiedName).toBe("Store.add");
    const outgoing = callTree(store, add, "outgoing", { depth: 1 });
    expect(outgoing.root.children.map((child) => child.symbol?.qualifiedName)).toEqual(["beta"]);
    const alpha = locateSymbol(store, { name: "alpha" })[0]!;
    const incoming = callTree(store, alpha, "incoming", { depth: 1 });
    expect(incoming.root.children[0]!.file).toBe("src/main.ts");
    expect(incoming.root.children[0]!.symbol).toBeNull();
    expect(incoming.root.children[0]!.via[0]).toMatchObject({ file: "src/main.ts", line: 2, kind: "call" });
    const deep = callTree(store, alpha, "outgoing", { depth: 3 });
    // `new Store().add(...)`: the constructor use comes first on the line, then the call.
    expect(deep.root.children.map((child) => `${child.symbol?.qualifiedName}:${child.via[0]!.kind}`)).toEqual(["Store:new", "Store.add:call"]);
    expect(deep.root.children[1]!.children.map((child) => child.symbol?.qualifiedName)).toEqual(["beta"]);
  });

  it("returns the tool payload for analyze_calls", async () => {
    const result = (await analyzeCalls(ctx, { name: "add", container: "Store", direction: "outgoing" })) as {
      tree: { children: Array<{ symbol?: string; via: Array<{ file: string; line: number }> }> };
    };
    expect(result.tree.children.map((child) => `${child.symbol}@${child.via[0]!.file}:${child.via[0]!.line}`)).toEqual(["beta@src/store.ts:6"]);
  });

  it("disambiguates same-named methods with container and language package rules", async () => {
    const result = (await findReferences(ctx, { name: "helper", container: "Service" })) as {
      references: Array<{ file: string; line: number; kind: string }>;
      otherDeclarations: Array<{ qualifiedName: string }>;
    };
    expect(result.references.map((ref) => `${ref.file}:${ref.line}:${ref.kind}`)).toEqual(["app/Sample.java:5:call"]);
    expect(result.otherDeclarations).toEqual([]);
    const other = (await findReferences(ctx, { name: "helper", container: "Other" })) as { references: Array<{ file: string }> };
    expect(other.references).toEqual([]);
    // `new Service()` from another package resolves to the imported class.
    const service = (await findReferences(ctx, { name: "Service", kind: "class" })) as {
      references: Array<{ file: string; kind: string }>;
      typeMentions: Array<{ file: string }>;
    };
    expect(service.references.map((ref) => `${ref.file}:${ref.kind}`)).toEqual(["other/Other.java:new"]);
    expect(service.typeMentions).toEqual([]);
  });

  it("answers position queries", async () => {
    const at = (await getSymbolAt(ctx, { file: "src/store.ts", line: 6, column: 53 })) as {
      symbol: { qualifiedName: string };
      resolved: { resolutions: Array<{ confidence: string; symbol: { qualifiedName: string } }> };
    };
    expect(at.symbol.qualifiedName).toBe("Store.add");
    expect(at.resolved.resolutions[0]).toMatchObject({ confidence: "high", symbol: { qualifiedName: "beta", file: "src/util.ts" } });
  });

  it("finds files with globs, grouped by folder", async () => {
    const result = (await searchFile(ctx, { pattern: "*.java" })) as { folders: Array<{ dir: string; files: string[] }> };
    expect(result.folders).toEqual([
      { dir: "app", files: ["Sample.java"] },
      { dir: "other", files: ["Other.java"] },
    ]);
    const nested = (await searchFile(ctx, { pattern: "src/**/*.ts" })) as { folders: Array<{ dir: string; files: string[] }> };
    expect(nested.folders).toEqual([{ dir: "src", files: ["main.ts", "store.ts", "util.ts"] }]);
    // Past the limit only part of the list is returned, with a hint.
    const limited = (await searchFile(ctx, { pattern: "**/*.ts", limit: 2 })) as { total: number; truncated: boolean; hint?: string; folders: Array<{ files: string[] }> };
    expect(limited).toMatchObject({ total: 3, truncated: true });
    expect(limited.hint).toMatch(/narrow with paths/);
    expect(limited.folders.flatMap((folder) => folder.files)).toHaveLength(2);
  });

  it("searches documentation by keyword with section paths and line numbers", async () => {
    const result = (await searchDocs(ctx, { query: "动态" })) as {
      total: number;
      matches: Array<{ file: string; headingPath: string; level: number; line: number; endLine: number; lines: string[] }>;
    };
    expect(result.matches.map((match) => `${match.file}|${match.headingPath}|${match.level}|${match.line}-${match.endLine}`).sort()).toEqual(
      ["docs/notes.txt||0|1-2", "docs/prd.md|需求总览|1|1-4", "docs/prd.md|需求总览 > 动态页签|2|5-8"].sort(),
    );
    expect(result.total).toBe(3);
    const prd = result.matches.find((match) => match.headingPath === "需求总览 > 动态页签")!;
    expect(prd.lines).toEqual(["5: 动态页签", "7: 动态页签展示最新动态和提醒。"]);

    // Multiple terms are AND-ed inside the same section; quoted phrases stay one term.
    const narrowed = (await searchDocs(ctx, { query: "动态 提醒" })) as { total: number; matches: Array<{ headingPath: string; lines: string[] }> };
    expect(narrowed.total).toBe(1);
    expect(narrowed.matches[0]!.headingPath).toBe("需求总览 > 动态页签");
    expect(narrowed.matches[0]!.lines.some((line) => line.startsWith("7:"))).toBe(true);

    // An ancestor heading in the breadcrumb can satisfy a term; CJK quotes work as phrase delimiters.
    const parentTerm = (await searchDocs(ctx, { query: "需求总览 提醒" })) as { matches: Array<{ headingPath: string; lines: string[] }> };
    expect(parentTerm.matches.map((match) => match.headingPath)).toEqual(["需求总览 > 动态页签"]);
    expect(parentTerm.matches[0]!.lines[0]).toBe("5: 需求总览 > 动态页签");
    const quoted = (await searchDocs(ctx, { query: "“动态页签展示最新动态”" })) as { matches: Array<{ headingPath: string }> };
    expect(quoted.matches.map((match) => match.headingPath)).toEqual(["需求总览 > 动态页签"]);

    const filtered = (await searchDocs(ctx, { query: "动态", paths: ["docs/notes.txt"] })) as { matches: Array<{ file: string; lines: string[] }> };
    expect(filtered.matches.map((match) => match.file)).toEqual(["docs/notes.txt"]);
    expect(filtered.matches[0]!.lines).toEqual(["2: 第二行：动态关键词与备注"]);

    const none = (await searchDocs(ctx, { query: "不存在的词" })) as { matches: unknown[]; hint?: string };
    expect(none.matches).toEqual([]);
    expect(none.hint).toBeTruthy();
  });

  it("caps documentation results by size and says so", async () => {
    const filler = "说明文字".repeat(45);
    const section = (index: number) => `## 节${index}\n\n${filler}预算关键词${filler}\n\n${filler}预算关键词${filler}\n\n${filler}预算关键词${filler}\n\n`;
    await write(root, "docs/big.md", `# 大文档\n\n${Array.from({ length: 30 }, (_, index) => section(index)).join("")}`);
    ctx.pipeline.prioritize(["docs/big.md"]);
    await ctx.pipeline.ensureFresh();
    await ctx.pipeline.waitUntilComplete(30_000);

    const result = (await searchDocs(ctx, { query: "预算关键词", limit: 30 })) as { total: number; truncated: boolean; hint?: string; matches: Array<{ lines: string[] }> };
    expect(result.total).toBe(30);
    // Thirty sections x three clipped lines exceed the budget: the tail is dropped and the caller is told.
    expect(result.truncated).toBe(true);
    expect(result.matches.length).toBeGreaterThanOrEqual(5);
    expect(result.matches.length).toBeLessThan(30);
    expect(result.hint).toMatch(/Size cap reached/);
    expect(JSON.stringify(result.matches).length).toBeLessThanOrEqual(13_000);
    expect(result.matches[0]!.lines).toHaveLength(3);
    expect(result.matches[0]!.lines[0]!.length).toBeLessThan(175);
  });

  it("relaxes multi-term documentation searches only when strict AND finds nothing", async () => {
    const relaxed = (await searchDocs(ctx, { query: "动态 提醒 不存在" })) as {
      relaxed?: boolean;
      hint?: string;
      total: number;
      matches: Array<{ file: string; headingPath: string; matchedTerms?: string[] }>;
    };
    expect(relaxed.relaxed).toBe(true);
    expect(relaxed.hint).toMatch(/at least one term/);
    expect(relaxed.total).toBe(3);
    expect(relaxed.matches[0]).toMatchObject({ headingPath: "需求总览 > 动态页签", matchedTerms: ["动态", "提醒"] });
    expect(relaxed.matches.map((match) => match.file)).toContain("docs/notes.txt");

    // Strict mode never passes a partial match off as a result, but hands back the best partials so no second call is needed.
    const strict = (await searchDocs(ctx, { query: "动态 提醒 不存在", mode: "all" })) as {
      relaxed?: boolean;
      hint?: string;
      total: number;
      matches: unknown[];
      partialMatches: Array<{ headingPath: string; matchedTerms: string[] }>;
    };
    expect(strict.matches).toEqual([]);
    expect(strict.total).toBe(0);
    expect(strict.relaxed).toBeUndefined();
    expect(strict.hint).toMatch(/partialMatches/);
    expect(strict.partialMatches[0]).toMatchObject({ headingPath: "需求总览 > 动态页签", matchedTerms: ["动态", "提醒"] });

    const any = (await searchDocs(ctx, { query: "动态 提醒", mode: "any" })) as {
      relaxed?: boolean;
      total: number;
      matches: Array<{ headingPath: string; matchedTerms?: string[] }>;
    };
    expect(any.relaxed).toBe(true);
    expect(any.total).toBe(3);
    expect(any.matches[0]).toMatchObject({ headingPath: "需求总览 > 动态页签", matchedTerms: ["动态", "提醒"] });
  });

  it("returns markdown headings as a nested document outline", async () => {
    const structure = (await getFileStructure(ctx, { file: "docs/prd.md" })) as {
      kind: string;
      language: string;
      sections: number;
      outline: Array<{ name: string; level: number; line: number; endLine: number; children?: Array<{ name: string; line: number; endLine: number; children?: unknown[] }> }>;
    };
    expect(structure.kind).toBe("document");
    expect(structure.language).toBe("markdown");
    expect(structure.sections).toBe(3);
    expect(structure.outline).toHaveLength(1);
    expect(structure.outline[0]).toMatchObject({ name: "需求总览", level: 1, line: 1, endLine: 11 });
    expect(structure.outline[0]!.children?.map((child) => `${child.name}:${child.line}-${child.endLine}`)).toEqual(["动态页签:5-8", "主题列表:9-11"]);
    // Leaves carry no empty `children`.
    expect(structure.outline[0]!.children?.every((child) => child.children === undefined)).toBe(true);

    const plain = (await getFileStructure(ctx, { file: "docs/notes.txt" })) as { kind: string; outline: unknown[] };
    expect(plain.kind).toBe("document");
    expect(plain.outline).toEqual([]);

    const atDoc = (await getSymbolAt(ctx, { file: "docs/prd.md", line: 7, column: 2 })) as { hint?: string; symbol?: unknown };
    expect(atDoc.symbol).toBeUndefined();
    expect(atDoc.hint).toMatch(/documentation file/);
  });

  it("compacts source outlines: no empty children, no endLine on one-line declarations", async () => {
    const structure = (await getFileStructure(ctx, { file: "src/store.ts" })) as { outline: Array<Record<string, unknown>> };
    const store = structure.outline[0]!;
    expect(store).toMatchObject({ name: "Store", kind: "class", line: 4, endLine: 7, doc: "Holds items." });
    expect((store.children as Array<{ name: string; line: number }>).map((child) => `${child.name}:${child.line}`)).toEqual(["items:5", "add:6"]);
    expect((store.children as Record<string, unknown>[]).every((child) => !("endLine" in child) && !("children" in child))).toBe(true);
    expect(structure.outline[1]).toEqual({ name: "alpha", kind: "function", line: 8, signature: expect.stringContaining("alpha(n: number)") });
  });
});
