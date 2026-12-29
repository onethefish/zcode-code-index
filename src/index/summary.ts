import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
}

export function projectDirOf(dataDir: string, key: string): string {
  return join(dataDir, "projects", key);
}

export function indexDbPath(projectDir: string): string {
  return join(projectDir, "index.sqlite");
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

/**
 * Read-only stats for the management console. Opens the SQLite file without
 * changing schema or journal mode, so it is safe while another process writes.
 */
export function summarizeIndex(projectDir: string): IndexSummary {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return emptySummary(false);
  let bytes = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      bytes += statSync(`${dbPath}${suffix}`).size;
    } catch {
      // missing sidecar files are normal
    }
  }
  const summary = { ...emptySummary(true), bytes };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
