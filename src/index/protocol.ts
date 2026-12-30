import type { FileIndexData } from "../extract/types.js";

/** Main thread → worker: index these files. */
export interface IndexTask {
  type: "index";
  batchId: number;
  files: IndexTaskFile[];
}

export interface IndexTaskFile {
  fileId: number;
  absPath: string;
  expectedPath?: string;
  maxBytes?: number;
  lang: string;
}

/** Worker → main thread: one result per requested file, never a rejection. */
export interface IndexTaskResult {
  type: "result";
  batchId: number;
  results: FileResult[];
  /** Wall time the worker spent on the batch (read, parse, extract). */
  batchMs: number;
  /** Time the batch spent in transfer (serialize + deserialize), set by the pool. */
  ipcMs?: number;
  /** The worker exits right after this message (parser abort); the pool must not reuse it. */
  exiting?: boolean;
}

export type FileOutcome = "indexed" | "skipped" | "error";

export interface FileResult {
  fileId: number;
  path: string;
  outcome: FileOutcome;
  data?: FileIndexData;
  contentHash?: string;
  error?: string;
  bytes: number;
  elapsedMs: number;
}

export type WorkerMessage = IndexTaskResult | { type: "log"; level: "debug" | "info" | "warn" | "error"; message: string };
