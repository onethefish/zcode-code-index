import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { analyzeCalls, findReferences, getSymbolAt, indexStatus, searchFile, searchSymbol } from "../../src/mcp/tools.js";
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
    const status = (await indexStatus(ctx)) as { filesIndexed: number; filesPending: number; symbols: number; state: string };
    expect(status.filesIndexed).toBe(5);
    expect(status.filesPending).toBe(0);
    expect(status.state).toBe("ready");
    expect(status.symbols).toBeGreaterThan(10);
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
});
