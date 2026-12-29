import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import type { Logger } from "../util/log.js";
import { indexFiles } from "./index-file.js";
import type { IndexTask, IndexTaskFile, IndexTaskResult, WorkerMessage } from "./protocol.js";

interface QueueEntry {
  task: IndexTask;
  resolve: (result: IndexTaskResult) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker | undefined;
  entry: QueueEntry | undefined;
  postedAt: number;
}

export type WorkerMode = "workers" | "inline";

/** Upper bound on replacements, so a worker that cannot even start cannot loop forever. */
const MAX_RESPAWNS = 100;

/**
 * Fixed-size pool: a task runs on a free worker, or inline in this thread when the
 * worker bundle is missing (running from source) or every worker died. A worker that
 * exits mid-run (a tree-sitter abort ends its thread on purpose) is replaced.
 */
export class WorkerPool {
  private readonly slots: Slot[] = [];
  private readonly queue: QueueEntry[] = [];
  private mode: WorkerMode = "workers";
  private startedFlag = false;
  private terminating = false;
  private respawns = 0;
  private respawning = 0;

  constructor(
    private readonly workerPath: string,
    private readonly size: number,
    private readonly log: Logger,
  ) {}

  static defaultSize(): number {
    return Math.max(1, Math.min(8, availableParallelism() - 1));
  }

  static workerPathBeside(metaUrl: string): string {
    return join(dirname(fileURLToPath(metaUrl)), "index-worker.mjs");
  }

  get inline(): boolean {
    return this.mode === "inline";
  }

  /** True once `start()` decided between worker threads and inline indexing. */
  get started(): boolean {
    return this.startedFlag;
  }

  async start(): Promise<void> {
    this.startedFlag = true;
    if (!existsSync(this.workerPath)) {
      this.mode = "inline";
      return;
    }
    for (let index = 0; index < this.size; index++) {
      const slot: Slot = { worker: undefined, entry: undefined, postedAt: 0 };
      this.slots.push(slot);
      try {
        await this.spawn(slot);
      } catch (error) {
        this.log.warn("worker threads unavailable, indexing inline", { error: describe(error) });
        this.mode = "inline";
        await this.terminate();
        return;
      }
    }
  }

  run(files: IndexTaskFile[]): Promise<IndexTaskResult> {
    const task: IndexTask = { type: "index", batchId: this.nextBatchId(), files };
    if (this.inline) {
      const started = performance.now();
      return indexFiles(files).then((results) => ({
        type: "result",
        batchId: task.batchId,
        results,
        batchMs: performance.now() - started,
        ipcMs: 0,
      }));
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  /** Stops idle workers; workers with a task in flight finish it first. */
  async terminate(): Promise<void> {
    this.terminating = true;
    const busy = this.slots.filter((slot) => slot.entry);
    await Promise.all(
      busy.map(
        (slot) =>
          new Promise<void>((resolve) => {
            const check = (): void => {
              if (slot.entry) setTimeout(check, 20);
              else resolve();
            };
            check();
          }),
      ),
    );
    const workers = this.slots.map((slot) => slot.worker).filter((worker): worker is Worker => Boolean(worker));
    await Promise.all(workers.map((worker) => worker.terminate()));
    this.slots.length = 0;
  }

  private nextBatchId(): number {
    return ++WorkerPool.batchSequence;
  }

  private static batchSequence = 0;

  private async spawn(slot: Slot): Promise<void> {
    // stdout is the JSON-RPC channel of this process: worker output must never reach it. Worker
    // stderr is forwarded by hand; the automatic piping attaches an error listener per worker to
    // process.stderr, which trips the MaxListeners warning with 8 workers.
    const worker = new Worker(this.workerPath, { stdout: true, stderr: true });
    worker.stdout.resume();
    worker.stderr.on("data", (chunk: Buffer | string) => process.stderr.write(chunk));
    slot.worker = worker;
    await new Promise<void>((resolve, reject) => {
      worker.once("online", () => resolve());
      worker.once("error", (error) => reject(error));
    });
    worker.unref();
    worker.on("message", (message: WorkerMessage) => {
      if (message.type === "log") {
        this.log[message.level](`[worker] ${message.message}`);
        return;
      }
      const entry = slot.entry;
      slot.entry = undefined;
      // Transfer time is the round trip minus the worker's own work; it is what the main thread pays per batch.
      entry?.resolve({ ...message, ipcMs: performance.now() - slot.postedAt - message.batchMs });
      if (message.exiting) {
        // It announced its exit: stop handing it work before the exit event can race with the next task.
        slot.worker = undefined;
        this.replace(slot, "after a parser abort");
      }
      this.pump();
    });
    worker.on("exit", (code) => {
      if (slot.worker !== worker) return; // Already replaced after announcing its exit, or terminated on purpose.
      slot.worker = undefined;
      const orphaned = slot.entry;
      slot.entry = undefined;
      orphaned?.reject(new Error(`index worker exited unexpectedly (code ${code})`));
      this.replace(slot, `unexpectedly (code ${code})`);
      this.pump();
    });
  }

  private replace(slot: Slot, reason: string): void {
    if (this.terminating || this.respawns >= MAX_RESPAWNS) return;
    this.respawns++;
    this.respawning++;
    this.log.info("index worker exited, starting a replacement", { reason, respawns: this.respawns });
    void this.spawn(slot)
      .then(() => {
        if (this.terminating) void slot.worker?.terminate();
      })
      .catch((error: unknown) => this.log.warn("worker replacement failed", { error: describe(error) }))
      .finally(() => {
        this.respawning--;
        this.pump();
      });
  }

  private pump(): void {
    while (this.queue.length > 0) {
      if (this.slots.every((slot) => !slot.worker) && this.respawning === 0) {
        // Every thread is gone: finish the queue here rather than stalling indexing.
        this.mode = "inline";
        for (const entry of this.queue.splice(0)) {
          indexFiles(entry.task.files).then(
            (results) => entry.resolve({ type: "result", batchId: entry.task.batchId, results, batchMs: 0, ipcMs: 0 }),
            (error: unknown) => entry.reject(error instanceof Error ? error : new Error(String(error))),
          );
        }
        return;
      }
      const slot = this.slots.find((candidate) => candidate.worker && !candidate.entry);
      if (!slot) return;
      const entry = this.queue.shift()!;
      slot.entry = entry;
      slot.postedAt = performance.now();
      slot.worker!.postMessage(entry.task);
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
