import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { getFileStructure, readSymbol, searchText, type ToolContext } from "../../src/mcp/tools.js";

describe("read-only source tools", () => {
  let root: string;
  let data: string;
  let ctx: ToolContext;
  const source = [
    "class A {",
    "  run() {",
    '    return "直播审核";',
    "  }",
    "}",
    "class B { run() { return 2; } other() {} }",
    'function long() { return "' + "😀".repeat(500) + '"; }',
    "function a() {} function b() {}",
  ].join("\r\n");

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "source-tools-"));
    data = await mkdtemp(join(tmpdir(), "source-index-"));
    execFileSync("git", ["init", "--quiet", root], { windowsHide: true });
    await mkdir(join(root, "sql"));
    await mkdir(join(root, "replace"));
    await writeFile(join(root, ".gitignore"), "omit.*\n");
    await writeFile(join(root, "omit.ts"), 'function hidden() { return "never-expose"; }');
    await writeFile(join(root, "omit.vue"), "never-expose");
    await writeFile(join(root, "test.ts"), "\uFEFF" + source);
    await writeFile(join(root, "stale.ts"), "function changing() { return 1; }");
    await writeFile(join(root, "settings.yml"), "key: a.b[0]\nother: axb0\n");
    await writeFile(join(root, "context.ini"), Array.from({ length: 15 }, (_, i) => `row${i}`).join("\n"));
    await writeFile(join(root, "main.vue"), "<p>直播审核</p>");
    await writeFile(join(root, "sql", "view.SQL"), "head\r\nSELECT 'A.B[0]', 'a.b[0]'\r\nFROM task\r\n");
    await writeFile(join(root, "large.log"), "never-expose".repeat(500));
    await writeFile(join(root, "binary.bin"), Buffer.from("never-expose\0"));
    await writeFile(join(root, "invalid.dat"), Buffer.from([255, 65, 66]));
    await writeFile(join(root, "min.js"), "//" + "x".repeat(2000) + "endMarker");
    await writeFile(join(root, "repeat.cfg"), ('"target"'.repeat(8) + "\n").repeat(30));
    await writeFile(join(root, "replace", "inside.ts"), "function safe() { return 0; }");
    await writeFile(join(data, "inside.ts"), 'function safe() { return "never-expose"; }');
    const pipeline = await IndexPipeline.open({
      root, maxFileSizeBytes: 4000, rescanIntervalMs: 60_000,
      storePath: join(data, "index.sqlite"), lockPath: join(data, "index.lock"),
    });
    ctx = { pipeline, projectRoot: root };
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
  });

  afterAll(async () => {
    await ctx?.pipeline.close();
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });

  it("reads only the selected declaration with correct 1-based lines, BOM, CRLF and non-ASCII text", async () => {
    const expected = {
      startLine: 2, endLine: 4, truncated: false, symbol: { file: "test.ts", name: "run", line: 2, endLine: 4 },
      source: 'run() {\n    return "直播审核";\n  }',
    };
    expect(await readSymbol(ctx, { name: "run", container: "A" })).toMatchObject(expected);
    expect(await readSymbol(ctx, { file: "test.ts", line: 3 })).toMatchObject(expected);
    expect(await readSymbol(ctx, { name: "run", container: "B" })).toMatchObject({ source: "run() { return 2; }" });
    expect(await readSymbol(ctx, { file: "test.ts", line: 8, column: 28 })).toMatchObject({ source: "function b() {}" });
  });

  it("does not guess when a file position is inconsistent or names and lines are ambiguous", async () => {
    for (const locator of [{ name: "run" }, { file: "test.ts", line: 6 }, { file: "test.ts", line: 8 }]) {
      const result = await readSymbol(ctx, locator);
      expect(result).toMatchObject({ total: 2, error: expect.stringMatching(/ambiguous/i) });
      expect(result).not.toHaveProperty("source");
    }
    for (const locator of [{}, { name: "run", file: "test.ts", line: 7 }, { file: "test.ts", line: 42 }, { name: "a", file: "test.js" }]) {
      expect(await readSymbol(ctx, locator)).toHaveProperty("error");
    }
  });

  it("bounds the actual serialized JSON and reports the returned source range", async () => {
    expect(await readSymbol(ctx, { name: "run", container: "A", maxLines: 2 })).toMatchObject({
      truncated: true, startLine: 2, endLine: 3, source: 'run() {\n    return "直播审核";',
    });
    const clipped = await readSymbol(ctx, { name: "long", maxChars: 512 }) as { source: string };
    expect(clipped).toMatchObject({ truncated: true, startLine: 7, endLine: 7 });
    expect(clipped.source).toContain("function long");
    expect(clipped.source).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(JSON.stringify(clipped).length).toBeLessThanOrEqual(512);
    const text = await searchText(ctx, { query: "target", maxChars: 512 });
    expect(text).toMatchObject({ truncated: true, reasons: ["maxChars"] });
    expect(JSON.stringify(text).length).toBeLessThanOrEqual(512);
    const tight = await searchText(ctx, { query: "target", maxChars: 512, context: 5 }) as { matches: { text: string }[] };
    expect(tight.matches[0]?.text).toContain("target");
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
  });

  it("stops at the file scan cap and reports incomplete coverage even without a match", async () => {
    const files = Array.from({ length: 5001 }, (_, i) => `config/${i}.ini`);
    const list = vi.spyOn(ctx.pipeline, "listFiles").mockReturnValue(files);
    const read = vi.spyOn(ctx.pipeline, "readListedFile").mockResolvedValue({ raw: Buffer.from("key=1") });
    try {
      expect(await searchText(ctx, { query: "absent" })).toMatchObject({
        truncated: true, matches: [], scanned: 5000, reasons: ["scanBudget"],
      });
      expect(read).toHaveBeenCalledTimes(5000);
    } finally {
      read.mockRestore();
      list.mockRestore();
    }
  });

  it("clamps integer search options before scanning and budgets the effective values", async () => {
    const input = { query: "row7", paths: ["context.ini"] };
    const result = await searchText(ctx, { ...input, context: 6, maxChars: 512 });
    expect(result).toMatchObject({
      adjusted: { context: 5 }, truncated: false, reasons: [],
      matches: [{ line: 8, before: ["row2", "row3", "row4", "row5", "row6"], after: ["row8", "row9", "row10", "row11", "row12"] }],
    });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(512);
    expect(await searchText(ctx, { ...input, context: 5 })).not.toHaveProperty("adjusted");
    const capped = await searchText(ctx, { ...input, context: -1, limit: 9999999, maxChars: 9999999 });
    expect(capped).toMatchObject({ adjusted: { context: 0, limit: 200, maxChars: 24000 }, matches: [{ text: "row7" }] });
    expect(capped).not.toHaveProperty("matches.0.before");
    expect(await searchText(ctx, { ...input, context: 1.5 })).toHaveProperty("error");
    const tight = await searchText(ctx, { query: "target", context: 10000, maxChars: 512 });
    expect(tight).toMatchObject({ truncated: true, reasons: ["maxChars"], adjusted: { context: 5 } });
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
  });

  it("rejects a stale same-length edit even if the timestamp is restored, and queues a refresh", async () => {
    const path = join(root, "stale.ts");
    const before = await stat(path);
    await writeFile(path, "function changing() { return 2; }");
    await utimes(path, before.atime, before.mtime);
    const result = await readSymbol(ctx, { name: "changing" });
    expect(result).toMatchObject({ error: expect.stringMatching(/stale/i) });
    expect(result).not.toHaveProperty("source");
    expect(await ctx.pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(await readSymbol(ctx, { name: "changing" })).toMatchObject({ source: "function changing() { return 2; }" });
  });

  it("matches literals in unindexed formats, with case, path, extension, line and context limits", async () => {
    const result = await searchText(ctx, { query: "a.b[0]", extensions: [".sql"], paths: ["sql"], context: 1 });
    expect(result).toMatchObject({ truncated: false, matches: [
      { file: "sql/view.SQL", line: 2, column: 9, text: "SELECT 'A.B[0]', 'a.b[0]'", before: ["head"], after: ["FROM task"] },
    ] });
    expect(await searchText(ctx, { query: "a.b[0]", caseSensitive: true, paths: ["sql"] })).toMatchObject({ matches: [{ column: 19 }] });
    expect(await searchText(ctx, { query: "a.b[0]", paths: ["settings.yml"] })).toMatchObject({ matches: [{ line: 1, column: 6 }] });
    expect(await searchText(ctx, { query: "直播审核", extensions: ["vue"] })).toMatchObject({ matches: [{ file: "main.vue", line: 1 }] });
    expect(await searchText(ctx, { query: "直播审核", limit: 1 })).toMatchObject({ truncated: true, reasons: ["limit"] });
    expect(await searchText(ctx, { query: "endMarker" })).toMatchObject({ truncated: true,
      matches: [{ column: 2003, clipped: true, text: expect.stringContaining("endMarker") }] });
  });

  it("rejects invalid paths and keeps ignored, binary and oversized files out of both tools", async () => {
    for (const file of ["../inside.ts", join(data, "inside.ts")]) {
      expect(await readSymbol(ctx, { file, line: 1 })).toHaveProperty("error");
      expect(await searchText(ctx, { query: "never-expose", paths: [file] })).toHaveProperty("error");
      await getFileStructure(ctx, { file });
    }
    expect(await readSymbol(ctx, { file: "omit.ts", line: 1 })).not.toHaveProperty("source");
    expect(ctx.pipeline.store.symbolsByNameLower("hidden")).toEqual([]);
    expect(await searchText(ctx, { query: "never-expose" })).toMatchObject({ matches: [], skipped: { tooLarge: 1, binary: 2 } });
    expect(await searchText(ctx, { query: " " })).toHaveProperty("error");
  });

  it("revalidates listed paths if a parent directory becomes an outside link between scans", async () => {
    const replaced = join(root, "replace");
    await rename(replaced, join(root, "original"));
    await symlink(data, replaced, process.platform === "win32" ? "junction" : "dir");
    expect(await searchText(ctx, { paths: ["replace"], query: "never-expose" })).toMatchObject({ matches: [], skipped: { unsafe: 1 } });
    expect(await readSymbol(ctx, { name: "safe" })).not.toHaveProperty("source");
    expect(await readSymbol(ctx, { file: "replace/inside.ts", line: 1 })).not.toHaveProperty("source");
  });

  it("flags paths that match no indexed files and gives actionable hints on empty results", async () => {
    const missed = await searchText(ctx, { query: "Tabs", paths: ["app/app"] });
    expect(missed).toMatchObject({
      pathMiss: true, scanned: 0, truncated: false, reasons: [], matches: [],
      hint: expect.stringContaining("paths matched 0 indexed files"),
    });

    const extensionMiss = await searchText(ctx, { query: "SELECT", paths: ["sql"], extensions: ["ts"] });
    expect(extensionMiss).toMatchObject({ scanned: 0, matches: [], hint: expect.stringContaining("extensions matched none") });
    expect(extensionMiss).not.toHaveProperty("pathMiss");

    const literalMiss = await searchText(ctx, { query: "definitely-absent-literal-xyz", paths: ["sql"] });
    expect(literalMiss).toMatchObject({ scanned: 1, matches: [], truncated: false, reasons: [], hint: expect.any(String) });
    expect(literalMiss).not.toHaveProperty("pathMiss");

    const symbolish = await searchText(ctx, { query: "nonExistentSymbolNameXYZ" }) as { hint: string };
    expect(symbolish.hint).toMatch(/search_symbol|find_references/);

    // A miss within existing paths is not a pathMiss and suggests widening paths.
    const narrowMiss = await searchText(ctx, { query: "absent-literal-xyz", paths: ["sql"] }) as { hint: string; pathMiss?: boolean };
    expect(narrowMiss.pathMiss).toBeUndefined();
    expect(narrowMiss.hint).toContain("widen paths");
  });

  it("mentions multi-root folder labels on pathMiss and never exceeds a tight maxChars budget", async () => {
    const originalStatus = await ctx.pipeline.ensureFresh();
    const ensure = vi.spyOn(ctx.pipeline, "ensureFresh").mockResolvedValue({
      ...originalStatus, projectRoots: ["/ws/yuanfang-app", "/ws/serva-lib"],
    });
    const expand = vi.spyOn(ctx.pipeline, "expandPathPrefixes").mockReturnValue(["/ws/yuanfang-app/app/app", "/ws/serva-lib/app/app"]);
    const list = vi.spyOn(ctx.pipeline, "listFiles").mockReturnValue(["/ws/yuanfang-app/app/src/app/tabs.tsx"]);
    try {
      const res = await searchText(ctx, { query: "Tabs", paths: ["app/app"] }) as { pathMiss?: boolean; hint?: string };
      expect(res.pathMiss).toBe(true);
      expect(res.hint).toContain("yuanfang-app");
      expect(res.hint).toContain("serva-lib");
      expect(res.hint).toContain("<folder>/<subpath>");
    } finally {
      ensure.mockRestore();
      expand.mockRestore();
      list.mockRestore();
    }

    const { scanText } = await import("../../src/query/source.js");
    const fakePipeline = {
      listFiles: () => ["/ws/yuanfang-app/a.ts"],
      readListedFile: async () => ({ raw: Buffer.from("target") }),
    };
    const tight = await scanText(
      fakePipeline as never,
      { state: "ready", partial: false, stale: false, roots: ["/ws/" + "r".repeat(150), "/other/second"] },
      () => false,
      { query: "absent", context: 0, limit: 30, maxChars: 512, pathFilter: true, paths: ["/ws/nonexistent-" + "x".repeat(40)] },
    );
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
    expect(tight).toMatchObject({ matches: [], pathMiss: true });
    expect(tight).not.toHaveProperty("hint");
  });
});
