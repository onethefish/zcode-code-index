import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { readSymbol, type ToolContext } from "../../src/mcp/tools.js";

const large = [
  "package app;",
  "",
  "class Large {",
  "  int id;",
  "  Large() { first(); }",
  "  void first() {}",
  "  class Inner { void unrelated() {} }",
  ...Array.from({ length: 125 }, (_, i) => `  void step${i}() { first(); }`),
  "}",
  "class Other { void unrelated() {} }",
].join("\r\n");
const overloads = "  void act(int i) { left(); } void act(String s) { right(); }";
const file = "Choose.java";
// Whole seconds survive the filesystem -> Date -> utimes round trip on Windows.
const fixedTime = new Date("2020-01-01T00:00:00Z");
const choose = [
  "package app;",
  "import java.util.List;",
  "class Choose {",
  "  void left() {}",
  "",
  overloads,
  "  void right() {}",
  "}",
].join("\n");
const steps = Array.from({ length: 12 }, (_, i) => `task${i}()`);
const functions = [
  `function entry() { ${steps.join("; ")}; }`,
  ...steps.map((step) => `function ${step} {}`),
  `function deep() {\n  task0();\n  return "${"😀".repeat(5000)}";\n}`,
  `function unresolved() { ${"outside(); ".repeat(64)}task0(); }`,
].join("\n");

interface Item {
  name: string;
  kind: string;
  line: number;
  column: number;
  file: string;
}

describe("bounded declaration navigation", () => {
  let root: string;
  let data: string;
  let ctx: ToolContext;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "declarations-"));
    data = await mkdtemp(join(tmpdir(), "declarations-data-"));
    await writeFile(join(root, "Large.java"), large);
    await utimes(join(root, "Large.java"), fixedTime, fixedTime);
    await writeFile(join(root, file), choose);
    await writeFile(join(root, "dense.ts"), `class Dense { one() { return '${"x".repeat(9000)}'; } two() {} }`);
    await writeFile(join(root, "states.ts"), `enum State {\n${"  // gap\n".repeat(121)}  Active, Closed\n}`);
    await writeFile(join(root, "flow.ts"), functions);
    await writeFile(join(root, "Port.java"), [
      "interface Port { void submit(); default void many() {} }",
      "abstract class Base { abstract void submit(); }",
      "class OnlyBody implements Port {",
      "  @Override public void submit() { first(); }",
      "  public void many() {}",
      "}",
    ].join("\n"));
    await writeFile(join(root, "api.ts"), "interface A { store(): void } class B { store() {} }");
    await writeFile(join(root, "mixed.ts"), "interface A { mixed(): void } class T { mixed() {} } const mixed = () => 1;");
    const pipeline = await IndexPipeline.open({
      root, rescanIntervalMs: 60_000, storePath: join(data, "index.sqlite"), lockPath: join(data, "index.lock"),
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

  it("returns only direct callables of the selected large type, with usable locations and explicit limits", async () => {
    const result = await readSymbol(ctx, { file: "Large.java", line: 3, includeCalls: true }) as { outline: Item[] };
    expect(result).toMatchObject({ mode: "outline", reason: "maxLines", truncated: true, outlineTruncated: true,
      total: 127, symbol: { file: "Large.java", line: 3, endLine: 133 }, hint: expect.stringContaining("read_symbol") });
    expect(result).not.toHaveProperty("source");
    expect(result).not.toHaveProperty("calls");
    expect(result.outline).toHaveLength(24);
    expect(result.outline.slice(0, 3)).toEqual([
      { name: "Large", kind: "constructor", line: 5, column: 3, endLine: 5 },
      { name: "first", kind: "method", line: 6, column: 3, endLine: 6 },
      { name: "step0", kind: "method", line: 8, column: 3, endLine: 8 },
    ]);
    const { line, column } = result.outline[0]!;
    expect(await readSymbol(ctx, { file: "Large.java", line, column, includeCalls: true })).toMatchObject({
      source: "Large() { first(); }", calls: { targets: [{ symbol: "app.Large.first" }] },
    });
    const tight = await readSymbol(ctx, { name: "Large", kind: "class", maxChars: 512 });
    expect(tight).toMatchObject({ mode: "outline", outlineTruncated: true });
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
  });

  it("guards dense classes and enums, preserving small previews, explicit full reads and method reads", async () => {
    const dense = await readSymbol(ctx, { name: "Dense" });
    expect(dense).toMatchObject({ mode: "outline", reason: "maxChars", outlineTruncated: false,
      outline: [{ name: "one", line: 1 }, { name: "two", line: 1 }] });
    expect(await readSymbol(ctx, { name: "one" })).toMatchObject({ source: expect.stringContaining("one()"), truncated: true });
    expect(await readSymbol(ctx, { name: "Dense", maxChars: 12000 })).toMatchObject({ truncated: false, source: expect.stringContaining("two()") });
    expect(await readSymbol(ctx, { name: "State" })).toMatchObject({ mode: "outline", truncated: true });
    expect(await readSymbol(ctx, { name: "Large", kind: "class", maxLines: 160 })).toMatchObject({
      source: large.split("\r\n").slice(2, -1).join("\n"), truncated: false,
    });
    const small = await readSymbol(ctx, { name: "Choose", maxLines: 1, includeCalls: true });
    expect(small).toMatchObject({ source: "class Choose {", truncated: true });
    expect(small).not.toHaveProperty("calls");
  });

  it("offers same-file suggestions without guessing on header, gap, shifted line, inconsistent filters or invalid column", async () => {
    for (const locator of [
      { line: 1 }, { line: 5 }, { line: 99 }, { line: 7, name: "act" }, { line: 7, name: "Choose" },
      { line: 4, column: 900 }, { name: "left", container: "Wrong" }, { name: "first" },
    ]) {
      const result = await readSymbol(ctx, { file, ...locator, includeCalls: true }) as { candidates: Item[] };
      expect(result).toMatchObject({ error: expect.any(String), total: 0, hint: expect.stringContaining("column") });
      expect(result).not.toHaveProperty("source");
      expect(result).not.toHaveProperty("calls");
      expect(result.candidates.length).toBeGreaterThan(0);
      expect(result.candidates.every((c) => c.file === file)).toBe(true);
      if (locator.name === "act") expect(result.candidates[0]).toMatchObject({ name: "act", line: 6 });
      if (locator.line === 1) expect(result.candidates[0]).toMatchObject({ name: "Choose", line: 3 });
    }
    for (const wrong of ["Choose", "Missing.java"]) {
      expect(await readSymbol(ctx, { file: wrong, name: "left" })).toMatchObject({ total: 0, candidates: [], hint: expect.stringContaining("search_file") });
    }
    const near = await readSymbol(ctx, { file: "Large.java", line: 1 }) as { candidates: Item[] };
    expect(near.candidates).toHaveLength(8);
    expect(near).toMatchObject({ total: 0, truncated: true });
    const tight = await readSymbol(ctx, { file, line: 1, maxChars: 512 }) as { candidates: Item[] };
    expect(tight.candidates.length).toBeGreaterThan(0);
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
  });

  it("keeps ambiguity, labeling bodies and providing a verified retry only when the evidence is unique", async () => {
    const result = await readSymbol(ctx, { name: "submit" }) as { retry: Item };
    expect(result).toMatchObject({
      error: "Ambiguous declaration.", total: 3,
      retry: { name: "submit", file: "Port.java", kind: "method", line: 4, column: 3 },
      candidates: [{ container: "OnlyBody", hasBody: true }, { hasBody: false }, { hasBody: false }],
    });
    expect(result).not.toHaveProperty("source");
    expect(await readSymbol(ctx, result.retry)).toMatchObject({ source: "@Override public void submit() { first(); }" });
    expect(await readSymbol(ctx, { name: "submit", container: "Port" })).toMatchObject({ source: "void submit();" });
    expect(await readSymbol(ctx, { name: "store" })).toMatchObject({
      retry: { file: "api.ts" }, candidates: [{ hasBody: true }, { hasBody: false }],
    });
    for (const name of ["many", "mixed"]) {
      const answer = await readSymbol(ctx, { name }) as { retry?: Item };
      expect(answer).toMatchObject({ error: "Ambiguous declaration." });
      expect(answer.retry).toBeUndefined();
      expect(answer).not.toHaveProperty("source");
    }
    const small = await readSymbol(ctx, { name: "submit", maxChars: 512 });
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(512);
    expect(small).toMatchObject({ truncated: true, candidates: [{ hasBody: true, line: 4 }] });
    expect(small).not.toHaveProperty("retry");
  });

  it("round trips overload candidates, isolating same-line call sites by column", async () => {
    const result = await readSymbol(ctx, { file, line: 6, name: "act" }) as { candidates: Item[] };
    expect(result).toMatchObject({ total: 2, error: expect.stringMatching(/ambiguous/i), candidates: [
      { signature: expect.stringContaining("int"), column: 3 },
      { signature: expect.stringContaining("String"), column: overloads.indexOf("void act(String") + 1 },
    ] });
    for (const [i, { name, kind, file, line, column }] of result.candidates.entries()) {
      const target = i === 0 ? "left" : "right";
      const read = await readSymbol(ctx, { name, kind, file, line, column, includeCalls: true });
      expect(read).toMatchObject({ source: expect.stringContaining(target), truncated: false,
        calls: { direction: "outgoing", truncated: false, targets: [{ symbol: "app.Choose." + target, file,
          via: [{ line: 6, column: overloads.indexOf(target) + 1, confidence: "high" }] }] } });
    }
  });

  it("keeps calls opt-in, direct, bounded by graph and JSON limits, independently of source clipping", async () => {
    const refs = vi.spyOn(ctx.pipeline.store, "outgoingCallSites");
    try {
      expect(await readSymbol(ctx, { name: "entry" })).not.toHaveProperty("calls");
      expect(await readSymbol(ctx, { name: "Choose", includeCalls: true })).not.toHaveProperty("calls");
      expect(refs).not.toHaveBeenCalled();
      await readSymbol(ctx, { name: "entry", includeCalls: true });
      expect(refs).toHaveBeenCalledWith(expect.objectContaining({ name: "entry" }), 65);
    } finally {
      refs.mockRestore();
    }
    const result = await readSymbol(ctx, { name: "entry", includeCalls: true }) as { calls: { targets: unknown[] } };
    expect(result).toMatchObject({ truncated: false, calls: { truncated: true, reasons: ["graphLimit"] } });
    expect(result.calls.targets).toHaveLength(8);
    expect(result.calls.targets[0]).not.toHaveProperty("children");
    expect(await readSymbol(ctx, { name: "unresolved", includeCalls: true })).toMatchObject({
      calls: { targets: [], truncated: true, reasons: ["graphLimit"] },
    });
    const tight = await readSymbol(ctx, { name: "entry", includeCalls: true, maxChars: 512 });
    expect(tight).toMatchObject({ source: expect.stringContaining("entry"), calls: { truncated: true, reasons: expect.arrayContaining(["maxChars"]) } });
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(512);
    const clipped = await readSymbol(ctx, { name: "deep", includeCalls: true, maxChars: 1000 });
    expect(clipped).toMatchObject({ truncated: true, endLine: 16, calls: { truncated: false, targets: [{ symbol: "task0" }] } });
    expect(JSON.stringify(clipped).length).toBeLessThanOrEqual(1000);
  });

  it("checks same-length changes before returning outlines or location suggestions", async () => {
    for (const locator of [{ line: 3 }, { line: 1 }]) {
      const path = join(root, "Large.java");
      await writeFile(path, locator.line === 3 ? large.replace("step0", "other") : large);
      await utimes(path, fixedTime, fixedTime);
      expect(Math.trunc((await stat(path)).mtimeMs)).toBe(ctx.pipeline.store.fileStamp("Large.java")?.mtimeMs);
      const result = await readSymbol(ctx, { file: "Large.java", ...locator });
      expect(result).toMatchObject({ error: expect.stringMatching(/stale/i) });
      expect(result).not.toHaveProperty("outline");
      expect(result).not.toHaveProperty("candidates");
      expect(await ctx.pipeline.waitUntilComplete(30_000)).toBe(true);
    }
  });
});
