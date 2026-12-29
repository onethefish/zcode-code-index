import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkerPool } from "../../src/index/pool.js";
import { noopLogger } from "../../src/util/log.js";

// Stand-in for index-worker.mjs: answers one task, then exits the way a thread does after a parser abort.
const WORKER_SOURCE = `import { parentPort } from "node:worker_threads";
parentPort.on("message", (task) => {
  if (task.type !== "index") return;
  const results = task.files.map((file) => ({ fileId: file.fileId, path: file.absPath, outcome: "indexed", bytes: 0, elapsedMs: 1 }));
  parentPort.postMessage({ type: "result", batchId: task.batchId, results, batchMs: 1, exiting: true });
  process.exit(1);
});
`;

describe("WorkerPool", () => {
  let dir: string;
  let pool: WorkerPool;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "zcode-code-index-pool-"));
    const workerPath = join(dir, "worker.mjs");
    await writeFile(workerPath, WORKER_SOURCE, "utf8");
    pool = new WorkerPool(workerPath, 1, noopLogger);
    await pool.start();
  });

  afterAll(async () => {
    await pool.terminate();
    await rm(dir, { recursive: true, force: true });
  });

  it("replaces a worker that exits after answering, without losing queued tasks", async () => {
    const file = (fileId: number) => [{ fileId, absPath: `src/${fileId}.ts`, lang: "typescript" }];
    const results = await Promise.all([pool.run(file(1)), pool.run(file(2)), pool.run(file(3))]);
    expect(results.map((result) => result.results.map((entry) => entry.fileId))).toEqual([[1], [2], [3]]);
    expect(results.every((result) => typeof result.ipcMs === "number" && result.exiting === true)).toBe(true);
    expect(pool.inline).toBe(false);
  });

  it("closes cleanly", async () => {
    await pool.terminate();
    expect(pool.inline).toBe(false);
  });
});
