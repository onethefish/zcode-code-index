import { parentPort } from "node:worker_threads";
import { indexFiles, isParserFatal } from "./index-file.js";
import type { IndexTask, WorkerMessage } from "./protocol.js";

/**
 * Entry of `index-worker.mjs`: one task at a time, results posted back by batch id.
 * A tree-sitter abort leaves the WASM instance in an undefined state, so the thread
 * exits after reporting the failure and the pool starts a fresh one.
 */
parentPort?.on("message", (task: IndexTask) => {
  if (task.type !== "index") return;
  const started = performance.now();
  void indexFiles(task.files)
    .catch((error: unknown) => {
      post({
        type: "log",
        level: "error",
        message: `worker failed batch ${task.batchId}: ${error instanceof Error ? error.message : String(error)}`,
      });
      return [];
    })
    .then((results) => {
      const batchMs = performance.now() - started;
      const fatal = results.findIndex((result) => result.outcome === "error" && isParserFatal(result.error));
      if (fatal >= 0) {
        // Results after the abort came out of the suspect instance: dropped, so those files stay pending for the next round.
        results.splice(fatal + 1);
      }
      post({ type: "result", batchId: task.batchId, results, batchMs, exiting: fatal >= 0 });
      if (fatal >= 0) process.exit(1);
    });
});

function post(message: WorkerMessage): void {
  parentPort?.postMessage(message);
}
