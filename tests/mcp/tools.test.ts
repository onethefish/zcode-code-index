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
    const result = (await searchSymbol(ctx, { query: "beta" })) as { symbols: Array<{ qualifiedName: string; file: string }>; total: number };
    expect(result.symbols.map((symbol) => `${symbol.qualifiedName}@${symbol.file}`)).toEqual(["beta@src/util.ts"]);
    const narrowed = (await searchSymbol(ctx, { query: "beta", paths: ["src/util.ts"] })) as { symbols: Array<{ file: string }> };
    expect(narrowed.symbols.map((symbol) => symbol.file)).toEqual(["src/util.ts"]);
    const contains = (await searchSymbol(ctx, { query: "tolerate" }) as { symbols: unknown[] }).symbols;
    expect(contains).toEqual([]);
    const prefix = (await searchSymbol(ctx, { query: "hel", mode: "prefix" })) as { symbols: Array<{ qualifiedName: string }> };
    expect(prefix.symbols.map((symbol) => symbol.qualifiedName).sort()).toEqual(["app.Service.helper", "other.Other.helper"]);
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

  it("finds files with globs", async () => {
    const result = (await searchFile(ctx, { pattern: "*.java" })) as { files: string[] };
    expect(result.files).toEqual(["app/Sample.java", "other/Other.java"]);
    const nested = (await searchFile(ctx, { pattern: "src/**/*.ts" })) as { files: string[] };
    expect(nested.files).toEqual(["src/main.ts", "src/store.ts", "src/util.ts"]);
  });

  it("searches documentation by keyword with section paths and line numbers", async () => {
    const result = (await searchDocs(ctx, { query: "动态" })) as {
      total: number;
      matches: Array<{ file: string; heading: string; headingPath: string; level: number; line: number; endLine: number; lines: Array<{ line: number; text: string }> }>;
    };
    expect(result.matches.map((match) => `${match.file}|${match.heading}|${match.headingPath}|${match.level}|${match.line}-${match.endLine}`).sort()).toEqual(
      ["docs/notes.txt|||0|1-2", "docs/prd.md|需求总览|需求总览|1|1-4", "docs/prd.md|动态页签|需求总览 > 动态页签|2|5-8"].sort(),
    );
    expect(result.total).toBe(3);
    const prd = result.matches.find((match) => match.heading === "动态页签")!;
    expect(prd.lines).toEqual([{ line: 5, text: "动态页签" }, { line: 7, text: "动态页签展示最新动态和提醒。" }]);

    // Multiple terms are AND-ed inside the same section; quoted phrases stay one term.
    const narrowed = (await searchDocs(ctx, { query: "动态 提醒" })) as { total: number; matches: Array<{ heading: string; lines: Array<{ line: number }> }> };
    expect(narrowed.total).toBe(1);
    expect(narrowed.matches[0]!.heading).toBe("动态页签");
    expect(narrowed.matches.some((match) => match.lines.some((line) => line.line === 7))).toBe(true);

    // An ancestor heading in the breadcrumb can satisfy a term; CJK quotes work as phrase delimiters.
    const parentTerm = (await searchDocs(ctx, { query: "需求总览 提醒" })) as { total: number; matches: Array<{ heading: string; lines: Array<{ line: number; text: string }> }> };
    expect(parentTerm.matches.map((match) => match.heading)).toEqual(["动态页签"]);
    expect(parentTerm.matches[0]!.lines[0]).toEqual({ line: 5, text: "需求总览 > 动态页签" });
    const quoted = (await searchDocs(ctx, { query: "“动态页签展示最新动态”" })) as { total: number; matches: Array<{ heading: string }> };
    expect(quoted.matches.map((match) => match.heading)).toEqual(["动态页签"]);

    const filtered = (await searchDocs(ctx, { query: "动态", paths: ["docs/notes.txt"] })) as { matches: Array<{ file: string; lines: Array<{ line: number; text: string }> }> };
    expect(filtered.matches.map((match) => match.file)).toEqual(["docs/notes.txt"]);
    expect(filtered.matches[0]!.lines).toEqual([{ line: 2, text: "第二行：动态关键词与备注" }]);

    const none = (await searchDocs(ctx, { query: "不存在的词" })) as { matches: unknown[]; hint?: string };
    expect(none.matches).toEqual([]);
    expect(none.hint).toBeTruthy();
  });

  it("relaxes multi-term documentation searches only when strict AND finds nothing", async () => {
    const relaxed = (await searchDocs(ctx, { query: "动态 提醒 不存在" })) as {
      relaxed?: boolean;
      hint?: string;
      total: number;
      matches: Array<{ file: string; heading: string; matchedTerms?: string[] }>;
    };
    expect(relaxed.relaxed).toBe(true);
    expect(relaxed.hint).toMatch(/at least one term/);
    expect(relaxed.total).toBe(3);
    expect(relaxed.matches[0]).toMatchObject({ heading: "动态页签", matchedTerms: ["动态", "提醒"] });
    expect(relaxed.matches.map((match) => match.file)).toContain("docs/notes.txt");

    const strict = (await searchDocs(ctx, { query: "动态 提醒 不存在", mode: "all" })) as {
      relaxed?: boolean;
      hint?: string;
      matches: unknown[];
    };
    expect(strict.matches).toEqual([]);
    expect(strict.relaxed).toBeUndefined();
    expect(strict.hint).toMatch(/AND/);

    const any = (await searchDocs(ctx, { query: "动态 提醒", mode: "any" })) as {
      relaxed?: boolean;
      total: number;
      matches: Array<{ heading: string; matchedTerms?: string[] }>;
    };
    expect(any.relaxed).toBe(true);
    expect(any.total).toBe(3);
    expect(any.matches[0]).toMatchObject({ heading: "动态页签", matchedTerms: ["动态", "提醒"] });
  });

  it("returns markdown headings as a nested document outline", async () => {
    const structure = (await getFileStructure(ctx, { file: "docs/prd.md" })) as {
      kind: string;
      language: string;
      sections: number;
      outline: Array<{ name: string; kind: string; level: number; line: number; endLine: number; children: Array<{ name: string; line: number; endLine: number }> }>;
    };
    expect(structure.kind).toBe("document");
    expect(structure.language).toBe("markdown");
    expect(structure.sections).toBe(3);
    expect(structure.outline).toHaveLength(1);
    expect(structure.outline[0]).toMatchObject({ name: "需求总览", kind: "heading", level: 1, line: 1, endLine: 11 });
    expect(structure.outline[0]!.children.map((child) => `${child.name}:${child.line}-${child.endLine}`)).toEqual(["动态页签:5-8", "主题列表:9-11"]);

    const plain = (await getFileStructure(ctx, { file: "docs/notes.txt" })) as { kind: string; outline: unknown[] };
    expect(plain.kind).toBe("document");
    expect(plain.outline).toEqual([]);

    const atDoc = (await getSymbolAt(ctx, { file: "docs/prd.md", line: 7, column: 2 })) as { hint?: string; symbol?: unknown };
    expect(atDoc.symbol).toBeUndefined();
    expect(atDoc.hint).toMatch(/documentation file/);
  });
});
