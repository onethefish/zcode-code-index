import { parentPort } from "node:worker_threads";
import { captureIndexStamp, summarizeIndex, writeSummaryCache } from "../index/summary.js";

/**
 * Background statistics worker for the Index Manager. Opening a large index database
 * can take many seconds (WAL recovery + full table scans), which must never run on the
 * extension host's main thread; this worker computes the summary and updates the cache.
 */

interface SummaryTask {
  projectDir?: string;
}

interface SummaryResult {
  projectDir: string;
  ok: boolean;
  error?: string;
}

if (parentPort) {
  parentPort.on("message", (task: SummaryTask) => {
    const projectDir = typeof task?.projectDir === "string" ? task.projectDir : "";
    if (!projectDir) return;
    let result: SummaryResult;
    try {
      const stamp = captureIndexStamp(projectDir);
      const summary = summarizeIndex(projectDir);
      if (!summary.error) writeSummaryCache(projectDir, summary, stamp);
      result = { projectDir, ok: !summary.error, error: summary.error };
    } catch (error) {
      result = { projectDir, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    parentPort?.postMessage(result);
  });
}
