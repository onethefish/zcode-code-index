import { closeSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { extractorFor } from "../extract/runtime.js";
import { INDEX_VERSION, IndexStore, type FileStamp } from "./store.js";
import { scanFileSet, type ScannedFile, type ScanResult } from "./file-set.js";
import { WorkerPool } from "./pool.js";
import type { FileResult, IndexTaskFile } from "./protocol.js";
import { toProjectPath } from "../util/paths.js";
import { noopLogger, type Logger } from "../util/log.js";

export interface PipelineOptions {
  root: string;
  storePath: string;
  lockPath: string;
  maxFileSizeBytes?: number;
  rescanIntervalMs?: number;
  workerCount?: number;
  workerPath?: string;
  exclude?: string[];
  log?: Logger;
}

/** Same order of magnitude as the IDE "too large for intelligence" ceiling. */
export const DEFAULT_MAX_FILE_BYTES = 2_500_000;
export const DEFAULT_RESCAN_INTERVAL_MS = 20_000;
/** While a long index runs, scans are at least this far apart (queries check the files they touch directly). */
const RESCAN_WHILE_INDEXING_MS = 120_000;
/** Update sets at least this large keep running in the background instead of delaying the caller. */
const SYNC_UPDATE_THRESHOLD = 2_000;
const BATCH_SIZE = 24;
const LOCK_STALE_MS = 15 * 60_000;
const MAX_ROUNDS = 20;

export interface IndexingProgress {
  done: number;
  total: number;
  startedAt: number;
  filesPerSecond: number;
}

export interface IndexStatus {
  state: "scanning" | "indexing" | "ready" | "error";
  projectRoot: string;
  indexVersion: string;
  filesDiscovered: number;
  filesIndexed: number;
  filesPending: number;
  filesFailed: number;
  filesTooLarge: number;
  symbols: number;
  refs: number;
  scannedAt: number | null;
  scanAgeMs: number | null;
  indexedAt: number | null;
  indexing: IndexingProgress | null;
  lock: "self" | "other" | null;
  workerMode: "workers" | "inline" | "none";
  error: string | null;
}

interface Counters {
  files: number;
  indexed: number;
  pending: number;
  failed: number;
  symbols: number;
  refs: number;
}

/**
 * Owns the index of one project in one process: scans the file set, computes the
 * delta against the stored stamps, and indexes pending files through worker
 * threads. Processes take turns indexing the same project (file lock) while any
 * number of them read it.
 */
export class IndexPipeline {
  readonly store: IndexStore;
  private readonly root: string;
  private readonly lockPath: string;
  private readonly maxFileSizeBytes: number;
  private readonly rescanIntervalMs: number;
  private readonly exclude: string[] | undefined;
  private readonly log: Logger;
  private readonly pool: WorkerPool;
  private readonly workerCount: number;
  private readonly priority: string[] = [];
  private scan: ScanResult | undefined;
  private scanning: Promise<void> | null = null;
  private running: Promise<void> | null = null;
  private indexing: IndexingProgress | null = null;
  private lockHeld = false;
  private counters: Counters = { files: 0, indexed: 0, pending: 0, failed: 0, symbols: 0, refs: 0 };
  private scannedAt: number | null = null;
  private indexedAt: number | null = null;
  private closed = false;
  private fatalError: string | null = null;

  private constructor(options: PipelineOptions) {
    this.root = options.root;
    this.lockPath = options.lockPath;
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.rescanIntervalMs = options.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
    this.exclude = options.exclude;
    this.log = options.log ?? noopLogger;
    this.store = new IndexStore(options.storePath);
    this.workerCount = options.workerCount ?? WorkerPool.defaultSize();
    this.pool = new WorkerPool(options.workerPath ?? WorkerPool.workerPathBeside(import.meta.url), this.workerCount, this.log);
    this.indexedAt = Number(this.store.getMeta("indexed_at")) || null;
  }

  static async open(options: PipelineOptions): Promise<IndexPipeline> {
    await mkdir(dirname(options.storePath), { recursive: true });
    const pipeline = new IndexPipeline(options);
    const storedVersion = pipeline.store.getMeta("index_version");
    if (storedVersion !== INDEX_VERSION) {
      pipeline.log.info("index version changed, rebuilding", { from: storedVersion, to: INDEX_VERSION });
      pipeline.store.clear();
      pipeline.store.setMeta("index_version", INDEX_VERSION);
      pipeline.indexedAt = null;
    } else {
      // Files that failed in an earlier process get one more try per process; a
      // failed attempt is not repeated on every scan (pathological files would never stop).
      const retried = pipeline.store.requeueFailed();
      if (retried > 0) pipeline.log.info("retrying files that failed in an earlier run", { count: retried });
      pipeline.loadCounters();
    }
    pipeline.store.setMeta("project_root", options.root);
    // Warm-up starts right away so the first query finds as much as possible already indexed.
    pipeline.scheduleScan();
    return pipeline;
  }

  status(): IndexStatus {
    return {
      state: this.fatalError ? "error" : this.scanning ? "scanning" : this.indexing ? "indexing" : "ready",
      projectRoot: this.root,
      indexVersion: INDEX_VERSION,
      filesDiscovered: this.scan?.files.length ?? this.counters.files,
      filesIndexed: this.counters.indexed,
      filesPending: this.counters.pending,
      filesFailed: this.counters.failed,
      filesTooLarge: this.scan?.tooLarge ?? 0,
      symbols: this.counters.symbols,
      refs: this.counters.refs,
      scannedAt: this.scannedAt,
      scanAgeMs: this.scannedAt ? Date.now() - this.scannedAt : null,
      indexedAt: this.indexedAt,
      indexing: this.indexing ? { ...this.indexing } : null,
      lock: this.lockHeld ? "self" : this.lockOwnerAlive() ? "other" : null,
      workerMode: this.pool.started ? (this.pool.inline ? "inline" : "workers") : "none",
      error: this.fatalError,
    };
  }

  /** Every file the last scan listed (indexed or not), for file search; empty before the first scan. */
  listFiles(): string[] {
    if (!this.scan) return [];
    return [...this.scan.files.map((file) => file.path), ...this.scan.others].sort();
  }

  /** Paths the next queries depend on jump the indexing queue; their stamps are checked right away. */
  prioritize(paths: string[]): void {
    const changed: Array<{ file: ScannedFile; stamp: FileStamp | undefined }> = [];
    for (const path of paths) {
      const relative = toProjectPath(this.root, path);
      if (!this.priority.includes(relative)) this.priority.push(relative);
      const entry = this.changedOnDisk(relative);
      if (entry) changed.push(entry);
    }
    if (changed.length > 0) {
      this.store.transaction(() => {
        for (const { file } of changed) this.store.upsertFile(file);
      });
      for (const { stamp } of changed) {
        if (!stamp) this.counters.files++;
        else if (stamp.status === "indexed") this.counters.indexed--;
        else if (stamp.status === "error") this.counters.failed--;
        else continue; // Already pending.
        this.counters.pending++;
      }
      this.log.debug("priority paths changed on disk", { files: changed.map(({ file }) => file.path) });
    }
    if (!this.priority.length) return;
    this.scheduleIndexing();
  }

  /** The file's scan data and stored stamp when it is new or its size/mtime differ from the stamp. */
  private changedOnDisk(relative: string): { file: ScannedFile; stamp: FileStamp | undefined } | undefined {
    const extractor = extractorFor(relative);
    if (!extractor) return undefined;
    let info: Stats;
    try {
      info = statSync(join(this.root, relative));
    } catch {
      return undefined; // Gone: the next scan drops it.
    }
    if (!info.isFile() || info.size > this.maxFileSizeBytes) return undefined;
    const stamp = this.store.fileStamp(relative);
    // Same stamp representation as the scan (truncated ms), or every priority check would look like a change.
    const mtimeMs = Math.trunc(info.mtimeMs);
    if (stamp && stamp.lang === extractor.lang && stamp.size === info.size && stamp.mtimeMs === mtimeMs) return undefined;
    return { file: { path: relative, absPath: join(this.root, relative), lang: extractor.lang, size: info.size, mtimeMs }, stamp };
  }

  /**
   * Brings the index up to date the way IDEs do before answering a query: a scan
   * runs when due, small update sets are applied before returning, large ones keep
   * running in the background while the caller sees a partial index.
   */
  async ensureFresh(options: { maxWaitMs?: number } = {}) {
    const started = Date.now();
    const maxWaitMs = options.maxWaitMs ?? 5_000;
    if (this.scanDue()) this.scheduleScan();
    // A scan that is already running decides what is pending, so wait for it before judging.
    if (this.scanning) await this.scanning;
    if (this.counters.pending > 0 && this.counters.pending <= SYNC_UPDATE_THRESHOLD) {
      await this.waitUntilComplete(Math.max(0, maxWaitMs - (Date.now() - started)));
    }
    return this.status();
  }

  /** Scans are due every `rescanIntervalMs`; while a long index runs they are spaced out (both share this thread). */
  private scanDue(): boolean {
    if (this.scannedAt === null) return true;
    const interval = this.running ? Math.max(this.rescanIntervalMs, RESCAN_WHILE_INDEXING_MS) : this.rescanIntervalMs;
    return Date.now() - this.scannedAt > interval;
  }

  /** Resolves when no scan or indexing run is in flight in this process, or on timeout. */
  async waitUntilIdle(maxWaitMs: number): Promise<boolean> {
    const deadline = Date.now() + maxWaitMs;
    while (this.scanning || this.running) {
      if (Date.now() > deadline) return false;
      await sleep(25);
    }
    return true;
  }

  /** Resolves when the project has no pending file left (whoever indexes them), or on timeout. */
  async waitUntilComplete(maxWaitMs: number): Promise<boolean> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      await this.waitUntilIdle(Math.max(0, deadline - Date.now()));
      if (this.store.pendingCount() === 0 || Date.now() > deadline) return this.store.pendingCount() === 0;
      await sleep(100);
    }
  }

  /** Synchronous teardown for process exit: frees the lock and the database handle. No checkpoint here (exit must stay fast). */
  disposeSync(): void {
    this.closed = true;
    this.releaseLock();
    try {
      this.store.db.close();
    } catch {
      // Already closed.
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.waitUntilIdle(15_000);
    await this.pool.terminate();
    this.releaseLock();
    this.store.close();
  }

  private loadCounters(): void {
    const counts = this.store.counts();
    this.counters = { files: counts.files, indexed: counts.indexed, pending: counts.pending, failed: counts.failed, symbols: counts.symbols, refs: counts.refs };
  }

  private fail(error: unknown, stage: string): void {
    this.fatalError = describe(error);
    this.log.error(`${stage} failed`, { error: this.fatalError });
  }

  private scheduleScan(): void {
    if (this.scanning || this.closed) return;
    this.scanning = this.doScan()
      .catch((error: unknown) => this.fail(error, "scan"))
      .finally(() => {
        this.scanning = null;
      });
  }

  private async doScan(): Promise<void> {
    const started = Date.now();
    const scan = await scanFileSet({ root: this.root, maxFileSizeBytes: this.maxFileSizeBytes, exclude: this.exclude });
    this.scan = scan;
    this.scannedAt = Date.now();
    const stamps = this.store.fileStamps();
    const removed: number[] = [];
    const dirty: ScanResult["files"] = [];
    let added = 0;
    let previouslyIndexed = 0;
    let previouslyFailed = 0;
    let removedIndexed = 0;
    let removedFailed = 0;
    const seen = new Set<string>();
    for (const file of scan.files) {
      seen.add(file.path);
      const stamp = stamps.get(file.path);
      // Stamps decide, not the status: a file that failed to index stays failed until it changes.
      if (stamp && stamp.lang === file.lang && stamp.size === file.size && stamp.mtimeMs === file.mtimeMs) {
        continue;
      }
      dirty.push(file);
      if (!stamp) added++;
      else if (stamp.status === "indexed") previouslyIndexed++;
      else if (stamp.status === "error") previouslyFailed++;
    }
    for (const [path, stamp] of stamps) {
      if (seen.has(path)) continue;
      removed.push(stamp.id);
      if (stamp.status === "indexed") removedIndexed++;
      else if (stamp.status === "error") removedFailed++;
    }
    let removedCounts = { symbols: 0, refs: 0 };
    if (removed.length > 0 || dirty.length > 0) {
      this.store.transaction(() => {
        removedCounts = this.store.removeFiles(removed);
        for (const file of dirty) this.store.upsertFile(file);
      });
    }
    this.counters.files += added - removed.length;
    this.counters.indexed -= previouslyIndexed + removedIndexed;
    this.counters.failed -= previouslyFailed + removedFailed;
    this.counters.symbols -= removedCounts.symbols;
    this.counters.refs -= removedCounts.refs;
    this.counters.pending = this.store.pendingCount();
    this.log.info("scan complete", {
      via: scan.via,
      files: scan.files.length,
      others: scan.others.length,
      tooLarge: scan.tooLarge,
      dirty: dirty.length,
      removed: removed.length,
      durationMs: Date.now() - started,
    });
    this.scheduleIndexing();
  }

  private scheduleIndexing(): void {
    if (this.running || this.closed || this.fatalError) return;
    if (this.store.pendingCount() === 0) return;
    if (!this.lockHeld && !this.acquireLock()) return;
    this.running = this.runIndexing()
      .catch((error: unknown) => this.fail(error, "indexing"))
      .finally(() => {
        this.running = null;
        this.indexing = null;
        if (this.store.pendingCount() === 0) this.releaseLock();
      });
  }

  private async runIndexing(): Promise<void> {
    await this.pool.start();
    const startedAt = Date.now();
    const total = this.store.pendingCount();
    this.indexing = { done: 0, total, startedAt, filesPerSecond: 0 };
    this.log.info("indexing started", { pending: total, mode: this.pool.inline ? "inline" : `${this.workerCount} workers` });
    const concurrency = this.pool.inline ? 1 : this.workerCount * 2;
    const timing = { bytes: 0, parseMs: 0, applyMs: 0, ipcMs: 0, rounds: 0 };
    for (let round = 0; round < MAX_ROUNDS && !this.closed; round++) {
      timing.rounds++;
      const pending = this.store.pendingFiles(Number.MAX_SAFE_INTEGER, this.priority.splice(0));
      if (pending.length === 0) break;
      const batches = chunk(pending, BATCH_SIZE);
      let next = 0;
      const inFlight = new Set<Promise<void>>();
      const submit = (): void => {
        const batch = batches[next++];
        if (!batch) return;
        const task: IndexTaskFile[] = batch.map((file) => ({ fileId: file.fileId, absPath: join(this.root, file.path), lang: file.lang }));
        const promise = this.pool
          .run(task)
          .then((result) => {
            timing.ipcMs += result.ipcMs ?? 0;
            const appliedAt = performance.now();
            const applied = this.apply(result.results);
            timing.bytes += applied.bytes;
            timing.parseMs += applied.parseMs;
            timing.applyMs += performance.now() - appliedAt;
            if (this.indexing) {
              this.indexing.done += batch.length;
              this.indexing.filesPerSecond = Math.round((this.indexing.done / Math.max(1, Date.now() - startedAt)) * 1000);
            }
          })
          .catch((error: unknown) => this.log.error("batch failed", { error: describe(error) }))
          .finally(() => inFlight.delete(promise));
        inFlight.add(promise);
      };
      while (next < batches.length || inFlight.size > 0) {
        while (inFlight.size < concurrency && next < batches.length) submit();
        await Promise.race(inFlight);
        if (this.closed) break;
      }
      await Promise.all(inFlight);
      // Files that failed stay failed until they change; a scan or a priority request brings new work.
      if (this.priority.length === 0 && this.store.pendingFiles(1, []).length === 0) break;
    }
    this.indexedAt = Date.now();
    this.store.setMeta("indexed_at", String(this.indexedAt));
    this.store.checkpoint();
    this.log.info("indexing finished", {
      done: this.indexing?.done ?? 0,
      rounds: timing.rounds,
      durationMs: Date.now() - startedAt,
      megabytes: Math.round(timing.bytes / 1024 / 1024),
      parseMs: Math.round(timing.parseMs),
      ipcMs: Math.round(timing.ipcMs),
      applyMs: Math.round(timing.applyMs),
      failed: this.counters.failed,
    });
  }

  /** Writes one batch; a failure that is not tied to one file (constraint, I/O) is retried file by file. */
  private apply(results: FileResult[]): { bytes: number; parseMs: number } {
    try {
      return this.applyInTransaction(results);
    } catch (error) {
      this.log.error("batch failed, applying its files one by one", { error: describe(error) });
      let total = { bytes: 0, parseMs: 0 };
      for (const result of results) {
        try {
          total = add(total, this.applyInTransaction([result]));
        } catch (fileError) {
          // The file itself is the problem: park it as failed instead of blocking the queue.
          this.log.error("file failed to apply", { file: result.path, error: describe(fileError) });
          this.store.markFile(result.fileId, "error", describe(fileError));
          this.counters.failed++;
          this.counters.pending--;
        }
      }
      return total;
    }
  }

  private applyInTransaction(results: FileResult[]): { bytes: number; parseMs: number } {
    let bytes = 0;
    let parseMs = 0;
    this.store.transaction(() => {
      for (const result of results) {
        bytes += result.bytes;
        parseMs += result.elapsedMs;
        // Deleted or re-stamped while the batch was in flight: the next scan decides.
        if (this.store.fileStatus(result.fileId) !== "pending") continue;
        if (result.outcome === "indexed" && result.data) {
          const delta = this.store.replaceFileData(result.fileId, result.data, result.contentHash ?? null);
          this.counters.symbols += delta.symbols;
          this.counters.refs += delta.refs;
          this.counters.indexed++;
          this.counters.pending--;
        } else if (result.outcome === "skipped") {
          this.store.markFile(result.fileId, "skipped");
          this.counters.pending--;
        } else {
          this.store.markFile(result.fileId, "error", result.error);
          this.counters.failed++;
          this.counters.pending--;
          if (this.counters.failed <= 20) this.log.warn("file failed to index", { file: result.path, error: result.error });
        }
      }
    });
    return { bytes, parseMs };
  }

  private lockOwnerAlive(): boolean {
    const owner = readOwner(this.lockPath);
    return Boolean(owner && owner.pid !== process.pid && isAlive(owner.pid) && Date.now() - owner.time < LOCK_STALE_MS);
  }

  private acquireLock(): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = openSync(this.lockPath, "wx");
        writeSync(handle, `${process.pid} ${Date.now()}\n`);
        closeSync(handle);
        this.lockHeld = true;
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
        if (this.lockOwnerAlive()) return false;
        try {
          unlinkSync(this.lockPath);
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  private releaseLock(): void {
    if (!this.lockHeld) return;
    this.lockHeld = false;
    try {
      rmSync(this.lockPath, { force: true });
    } catch {
      // A stale lock file is harmless: the next owner replaces it.
    }
  }
}

function readOwner(path: string): { pid: number; time: number } | undefined {
  try {
    const [pid, time] = readFileSync(path, "utf8").trim().split(/\s+/);
    return { pid: Number(pid), time: Number(time) };
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function add(a: { bytes: number; parseMs: number }, b: { bytes: number; parseMs: number }): { bytes: number; parseMs: number } {
  return { bytes: a.bytes + b.bytes, parseMs: a.parseMs + b.parseMs };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
