import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writeFileAtomicSync } from "../util/atomic.js";

export interface IndexSummary {
  exists: boolean;
  filesTotal: number;
  filesIndexed: number;
  filesPending: number;
  filesFailed: number;
  symbols: number;
  refs: number;
  docSections: number;
  indexedAt: string | null;
  indexVersion: string | null;
  projectRoot: string | null;
  projectRoots: string[];
  bytes: number;
  error?: string;
  /** True when only a cheap placeholder is returned and full statistics are being computed in the background. */
  statsPending?: boolean;
}

export function projectDirOf(dataDir: string, key: string): string {
  return join(dataDir, "projects", key);
}

export function indexDbPath(projectDir: string): string {
  return join(projectDir, "index.sqlite");
}

export function summaryCachePath(projectDir: string): string {
  return join(projectDir, "summary.json");
}

export function indexStorageBytes(projectDir: string): number {
  const dbPath = indexDbPath(projectDir);
  let bytes = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      bytes += statSync(`${dbPath}${suffix}`).size;
    } catch {
      // missing sidecar files are normal
    }
  }
  return bytes;
}

function emptySummary(exists: boolean): IndexSummary {
  return {
    exists,
    filesTotal: 0,
    filesIndexed: 0,
    filesPending: 0,
    filesFailed: 0,
    symbols: 0,
    refs: 0,
    docSections: 0,
    indexedAt: null,
    indexVersion: null,
    projectRoot: null,
    projectRoots: [],
    bytes: 0,
  };
}

/** File state of index.sqlite and its WAL; a cache entry is only used while both still match. */
export interface IndexStamp {
  dbSize: number;
  dbMtimeMs: number;
  walSize: number;
  walMtimeMs: number;
}

interface SummaryCacheFile {
  version: 1;
  stamp: IndexStamp;
  summary: IndexSummary;
}

function statEntry(path: string): { size: number; mtimeMs: number } {
  try {
    const stat = statSync(path);
    // An empty WAL (created by a read-only connection) is equivalent to no WAL at all.
    if (stat.size === 0) return { size: 0, mtimeMs: 0 };
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}

export function captureIndexStamp(projectDir: string): IndexStamp {
  const dbPath = indexDbPath(projectDir);
  const db = statEntry(dbPath);
  const wal = statEntry(`${dbPath}-wal`);
  return { dbSize: db.size, dbMtimeMs: db.mtimeMs, walSize: wal.size, walMtimeMs: wal.mtimeMs };
}

const indexStamp = captureIndexStamp;

function sameStamp(a: IndexStamp, b: IndexStamp): boolean {
  return (
    a.dbSize === b.dbSize &&
    a.dbMtimeMs === b.dbMtimeMs &&
    a.walSize === b.walSize &&
    a.walMtimeMs === b.walMtimeMs
  );
}

function isIndexSummary(value: unknown): value is IndexSummary {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.exists === "boolean" &&
    typeof record.filesTotal === "number" &&
    typeof record.filesIndexed === "number" &&
    typeof record.symbols === "number" &&
    typeof record.refs === "number" &&
    typeof record.docSections === "number"
  );
}

/** Returns the cached summary when it matches the current database files; never opens the database. */
export function readSummaryCache(projectDir: string): IndexSummary | undefined {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return undefined;
  let raw: string;
  try {
    raw = readFileSync(summaryCachePath(projectDir), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SummaryCacheFile>;
    if (!parsed || parsed.version !== 1 || !parsed.stamp || !isIndexSummary(parsed.summary)) return undefined;
    if (!sameStamp(parsed.stamp, indexStamp(projectDir))) return undefined;
    return { ...emptySummary(true), ...parsed.summary, statsPending: false };
  } catch {
    return undefined;
  }
}

/**
 * Best-effort atomic write of the small summary cache next to the index database.
 * Pass the stamp captured before reading the database so a concurrent writer makes
 * the entry stale instead of silently wrong.
 */
export function writeSummaryCache(projectDir: string, summary: IndexSummary, stamp: IndexStamp = captureIndexStamp(projectDir)): void {
  try {
    if (!existsSync(indexDbPath(projectDir))) return;
    const clean: IndexSummary = { ...summary, statsPending: false };
    delete clean.error;
    const payload: SummaryCacheFile = { version: 1, stamp, summary: clean };
    writeFileAtomicSync(summaryCachePath(projectDir), `${JSON.stringify(payload)}\n`);
  } catch {
    // The cache is an optimization; a failed write only means the next read recomputes.
  }
}

/**
 * Read-only stats for the management console. Opens the SQLite file without
 * changing schema or journal mode, so it is safe while another process writes.
 * This may be slow for very large databases (WAL recovery + full table scans),
 * so UI callers should prefer `readIndexSummary` and run this off the main thread.
 */
export function summarizeIndex(projectDir: string): IndexSummary {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return emptySummary(false);
  const bytes = indexStorageBytes(projectDir);
  const summary = { ...emptySummary(true), bytes };
  let db: DatabaseSync | undefined;
  try {
    try {
      // A read-only handle never checkpoints or rewrites the WAL of a live writer.
      db = new DatabaseSync(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 400");
    const meta = new Map<string, string>();
    for (const row of db.prepare("SELECT key, value FROM meta").iterate() as Iterable<{ key: string; value: string }>) {
      meta.set(String(row.key), String(row.value));
    }
    const files = db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(status = 'indexed') AS indexed,
                SUM(status = 'pending') AS pending,
                SUM(status = 'error') AS failed
         FROM files`,
      )
      .get() as { total: number; indexed: number | null; pending: number | null; failed: number | null };
    const symbols = (db.prepare("SELECT COUNT(*) AS n FROM symbols").get() as { n: number }).n;
    const refs = (db.prepare("SELECT COUNT(*) AS n FROM refs").get() as { n: number }).n;
    let docSections = 0;
    try {
      docSections = (db.prepare("SELECT COUNT(*) AS n FROM doc_sections").get() as { n: number }).n;
    } catch {
      // Index databases created before documentation sections existed have no such table; report 0.
    }
    const indexedAtMs = Number(meta.get("indexed_at"));
    let projectRoots: string[] = [];
    try {
      const parsed: unknown = JSON.parse(meta.get("project_roots") ?? "[]");
      if (Array.isArray(parsed)) projectRoots = parsed.filter((entry): entry is string => typeof entry === "string");
    } catch {
      projectRoots = [];
    }
    return {
      ...summary,
      filesTotal: Number(files.total ?? 0),
      filesIndexed: Number(files.indexed ?? 0),
      filesPending: Number(files.pending ?? 0),
      filesFailed: Number(files.failed ?? 0),
      symbols: Number(symbols),
      refs: Number(refs),
      docSections: Number(docSections),
      indexedAt: Number.isFinite(indexedAtMs) && indexedAtMs > 0 ? new Date(indexedAtMs).toISOString() : null,
      indexVersion: meta.get("index_version") ?? null,
      projectRoot: meta.get("project_root") ?? null,
      projectRoots,
    };
  } catch (error) {
    return { ...summary, error: describe(error) };
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}

/** Small databases are summarized inline (few ms); bigger ones are queued to a background worker. */
export const SUMMARY_SYNC_MAX_BYTES = 64 * 1024 * 1024;

export interface ReadIndexSummaryOptions {
  /** Databases (main file + WAL) at or below this size are summarized synchronously. */
  syncMaxBytes?: number;
}

/**
 * Summary lookup for the management panel: uses the cache written by index writers,
 * summarizes small databases inline, and returns a pending placeholder for large
 * uncached databases instead of blocking the caller on WAL recovery / full scans.
 */
export function readIndexSummary(projectDir: string, options: ReadIndexSummaryOptions = {}): IndexSummary {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return emptySummary(false);
  const cached = readSummaryCache(projectDir);
  if (cached) return cached;

  const bytes = indexStorageBytes(projectDir);
  const maxBytes = options.syncMaxBytes ?? SUMMARY_SYNC_MAX_BYTES;
  const dbInfo = statEntry(dbPath);
  const walInfo = statEntry(`${dbPath}-wal`);
  if (dbInfo.size + walInfo.size <= maxBytes) {
    const before = captureIndexStamp(projectDir);
    const summary = summarizeIndex(projectDir);
    if (!summary.error) writeSummaryCache(projectDir, summary, before);
    return summary;
  }
  return { ...emptySummary(true), bytes, statsPending: true };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
