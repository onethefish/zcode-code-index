import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

function open(root: string, data: string): Promise<IndexPipeline> {
  return IndexPipeline.open({ root, storePath: join(data, "index.sqlite"), lockPath: join(data, "index.lock"), rescanIntervalMs: 0 });
}

describe("IndexPipeline", () => {
  let root: string;
  let data: string;
  let pipeline: IndexPipeline;

  const indexedAt = (): Record<string, number> =>
    Object.fromEntries(
      (pipeline.store.db.prepare("SELECT path, indexed_at FROM files").all() as { path: string; indexed_at: number }[]).map((row) => [
        row.path,
        row.indexed_at,
      ]),
    );

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "zcode-code-index-project-"));
    data = await mkdtemp(join(tmpdir(), "zcode-code-index-data-"));
    await write(root, "src/a.ts", "export function alpha(x: number) { return beta(x); }\n");
    await write(root, "src/b.ts", "export function beta(y: number) { return y; }\nexport class Thing { run() { return alpha(1); } }\n");
    await write(root, "node_modules/skipme/index.js", "function ignored() {}\n");
    await write(root, "README.md", "# hi\n");
    pipeline = await open(root, data);
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
  });

  afterAll(async () => {
    await pipeline?.close();
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });

  it("indexes the file set once and reports status", () => {
    const status = pipeline.status();
    expect(status.state).toBe("ready");
    expect(status.filesDiscovered).toBe(3);
    expect(status.filesIndexed).toBe(3);
    expect(status.filesPending).toBe(0);
    expect(status.filesFailed).toBe(0);
    expect(status.docSections).toBe(1);
    expect(status.workerMode).toBe("inline");
    expect(status.lock).toBeNull();
    // node_modules is skipped by the directory walk; README.md is indexed as a document.
    expect([...pipeline.store.fileStamps().keys()].sort()).toEqual(["README.md", "src/a.ts", "src/b.ts"]);
    expect(pipeline.store.symbolsByNameLower("beta").map((symbol) => [symbol.qualifiedName, symbol.file])).toEqual([
      ["beta", "src/b.ts"],
    ]);
  });

  it("re-indexes only what changed", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = indexedAt();
    await write(root, "src/a.ts", "export function alpha(x: number) { return gamma(x); }\nexport function gamma(z: number) { return z; }\n");
    // A one-file update is small enough to be applied before the call returns.
    const status = await pipeline.ensureFresh();
    expect(status.filesPending).toBe(0);
    expect(status.state).toBe("ready");
    expect(pipeline.store.symbolsByNameLower("gamma").map((symbol) => symbol.file)).toEqual(["src/a.ts"]);
    expect(pipeline.store.refsByName("gamma", ["call"]).map((ref) => ref.file)).toEqual(["src/a.ts"]);
    expect(pipeline.store.refsByName("alpha", ["call"]).map((ref) => ref.file)).toEqual(["src/b.ts"]);
    const after = indexedAt();
    expect(after["src/a.ts"]!).toBeGreaterThan(before["src/a.ts"]!);
    expect(after["src/b.ts"]).toBe(before["src/b.ts"]);
  });

  it("drops deleted files and their data", async () => {
    await rm(join(root, "src", "b.ts"));
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    const status = pipeline.status();
    expect(status.filesDiscovered).toBe(2);
    expect(status.filesIndexed).toBe(2);
    expect(pipeline.store.symbolsByNameLower("beta")).toEqual([]);
    expect(pipeline.store.refsByName("alpha", ["call"])).toEqual([]);
  });

  it("reuses the stored index across processes", async () => {
    const before = pipeline.status().symbols;
    await pipeline.close();
    pipeline = await open(root, data);
    const status = await pipeline.ensureFresh();
    expect(status.filesPending).toBe(0);
    expect(status.symbols).toBe(before);
    expect(await pipeline.waitUntilIdle(5_000)).toBe(true);
    expect(pipeline.status().lock).toBeNull();
  });

  it("rebuilds when the index version changes", async () => {
    await pipeline.close();
    pipeline = await open(root, data);
    pipeline.store.db.exec("ALTER TABLE symbols DROP COLUMN has_body");
    pipeline.store.setMeta("index_version", "3");
    await pipeline.close();
    pipeline = await open(root, data);
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.store.getMeta("index_version")).toBe("4");
    expect(pipeline.store.symbolsByNameLower("alpha")[0]?.hasBody).toBe(true);
    expect(pipeline.status().filesIndexed).toBe(2);
    expect(pipeline.status().symbols).toBeGreaterThan(0);
    expect(pipeline.status().docSections).toBe(1);
  });

  it("merges type mentions that differ only in case instead of failing the file", async () => {
    await write(root, "src/case.ts", "class Foo {}\nclass foo {}\nlet a: Foo = new Foo();\nlet b: foo = new foo();\n");
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.status().filesFailed).toBe(0);
    expect(pipeline.store.fileStamp("src/case.ts")?.status).toBe("indexed");
    expect(pipeline.store.typeUsesByName("foo").map((use) => [use.file, use.count])).toEqual([["src/case.ts", 2]]);
  });

  it("indexes documentation sections incrementally and cleans them up when deleted", async () => {
    await write(root, "docs/guide.md", "# 指南\n\n## 动态\n\n动态页签说明。\n");
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.status().docSections).toBe(3);
    expect(pipeline.store.searchDocSections(["动态"]).map((row) => `${row.file}:${row.title}:${row.line}-${row.endLine}`)).toEqual([
      "docs/guide.md:动态:3-5",
    ]);
    expect(pipeline.store.searchDocSections(["说明"]).map((row) => `${row.file}:${row.title}`)).toEqual(["docs/guide.md:动态"]);

    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(root, "docs/guide.md", "# 指南\n\n## 新章节\n\n更新后的内容。\n");
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.store.searchDocSections(["动态"])).toEqual([]);
    expect(pipeline.store.searchDocSections(["更新后"]).map((row) => row.title)).toEqual(["新章节"]);

    await rm(join(root, "docs", "guide.md"));
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.store.searchDocSections(["更新后"])).toEqual([]);
    expect(pipeline.status().docSections).toBe(1);
    expect(pipeline.store.fileStamp("docs/guide.md")).toBeUndefined();
  });

  it("does not retry a failed file on every scan, only once per process", async () => {
    const stamp = pipeline.store.fileStamp("src/case.ts")!;
    pipeline.store.markFile(stamp.id, "error", "simulated parser abort");
    const indexedAt = (): unknown => pipeline.store.db.prepare("SELECT indexed_at FROM files WHERE id = ?").get(stamp.id);
    const before = indexedAt();
    await pipeline.ensureFresh();
    await pipeline.waitUntilIdle(5_000);
    expect(pipeline.store.fileStamp("src/case.ts")?.status).toBe("error");
    expect(indexedAt()).toEqual(before);
    await pipeline.close();
    pipeline = await open(root, data);
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.store.fileStamp("src/case.ts")).toMatchObject({ status: "indexed", contentHash: expect.any(String) });
  });

  it("re-indexes a changed file as soon as a query touches it, without waiting for a scan", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(root, "src/case.ts", "export function delta() { return 1; }\n");
    pipeline.prioritize(["src/case.ts"]);
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.store.symbolsByNameLower("delta").map((symbol) => symbol.file)).toEqual(["src/case.ts"]);
    expect(pipeline.store.symbolsByNameLower("foo")).toEqual([]);
    expect(pipeline.status()).toMatchObject({ filesPending: 0, filesIndexed: pipeline.status().filesDiscovered });
  });

  it("leaves an unchanged file alone when a query touches it", async () => {
    const stamp = pipeline.store.fileStamp("src/a.ts")!;
    const indexedAt = (): unknown => pipeline.store.db.prepare("SELECT indexed_at FROM files WHERE id = ?").get(stamp.id);
    const before = indexedAt();
    pipeline.prioritize(["src/a.ts"]);
    expect(await pipeline.waitUntilIdle(5_000)).toBe(true);
    expect(pipeline.status().filesPending).toBe(0);
    expect(indexedAt()).toEqual(before);
  });
});
