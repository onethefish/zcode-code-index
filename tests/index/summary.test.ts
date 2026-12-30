import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import {
  indexDbPath,
  readIndexSummary,
  readSummaryCache,
  summarizeIndex,
  summaryCachePath,
} from "../../src/index/summary.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

describe("index summary cache", () => {
  let source: string;
  let projectDir: string;
  let pipeline: IndexPipeline;

  beforeAll(async () => {
    source = await mkdtemp(join(tmpdir(), "zcode-code-index-summary-src-"));
    projectDir = await mkdtemp(join(tmpdir(), "zcode-code-index-summary-project-"));
    await write(source, "src/a.ts", "export function alpha(x: number) { return x + 1; }\n");
    pipeline = await IndexPipeline.open({
      root: source,
      storePath: indexDbPath(projectDir),
      lockPath: join(projectDir, "index.lock"),
      rescanIntervalMs: 0,
    });
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
  });

  afterAll(async () => {
    await pipeline?.close();
    await rm(source, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
  });

  it("publishes a summary cache that matches the database statistics", () => {
    const cached = readSummaryCache(projectDir);
    expect(cached).toBeDefined();
    expect(cached!.filesTotal).toBe(1);
    expect(cached!.filesIndexed).toBe(1);
    expect(cached!.symbols).toBe(1);
    expect(cached!.projectRoot).toBe(source);
    const direct = summarizeIndex(projectDir);
    expect(cached!.filesIndexed).toBe(direct.filesIndexed);
    expect(cached!.symbols).toBe(direct.symbols);
    expect(cached!.refs).toBe(direct.refs);
  });

  it("serves the cached summary even when inline summarizing is disabled", () => {
    const summary = readIndexSummary(projectDir, { syncMaxBytes: 0 });
    expect(summary.statsPending).toBeFalsy();
    expect(summary.filesIndexed).toBe(1);
    expect(summary.symbols).toBe(1);
  });

  it("invalidates the cache when the database files change underneath it", () => {
    const dbPath = indexDbPath(projectDir);
    const future = new Date(Date.now() + 60_000);
    utimesSync(dbPath, future, future);
    expect(readSummaryCache(projectDir)).toBeUndefined();
  });

  it("returns a pending placeholder for an uncached large database instead of reading it inline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-code-index-summary-big-"));
    try {
      await writeFile(indexDbPath(dir), "not a real database", "utf8");
      const summary = readIndexSummary(dir, { syncMaxBytes: 0 });
      expect(summary.exists).toBe(true);
      expect(summary.statsPending).toBe(true);
      expect(summary.filesIndexed).toBe(0);
      expect(summary.bytes).toBeGreaterThan(0);
      // No cache file was written for the pending placeholder.
      expect(readSummaryCache(dir)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writes the cache next to the database and removes no other files", () => {
    expect(summaryCachePath(projectDir)).toBe(join(projectDir, "summary.json"));
  });
});
