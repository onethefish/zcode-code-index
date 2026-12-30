import { createRequire as __zcodeCreateRequire } from 'node:module'; const require = __zcodeCreateRequire(import.meta.url);

// src/admin/summary-worker.ts
import { parentPort } from "node:worker_threads";

// src/index/summary.ts
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// src/util/atomic.ts
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  }
}
function writeFileAtomicSync(filePath, content, attempts = 5) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch (error) {
      const code = error.code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= attempts) {
        try {
          rmSync(tmp, { force: true });
        } catch {
        }
        throw error;
      }
      sleepSync(10 * attempt);
    }
  }
}

// src/index/summary.ts
function indexDbPath(projectDir) {
  return join(projectDir, "index.sqlite");
}
function summaryCachePath(projectDir) {
  return join(projectDir, "summary.json");
}
function indexStorageBytes(projectDir) {
  const dbPath = indexDbPath(projectDir);
  let bytes = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      bytes += statSync(`${dbPath}${suffix}`).size;
    } catch {
    }
  }
  return bytes;
}
function emptySummary(exists) {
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
    bytes: 0
  };
}
function statEntry(path) {
  try {
    const stat = statSync(path);
    if (stat.size === 0) return { size: 0, mtimeMs: 0 };
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}
function captureIndexStamp(projectDir) {
  const dbPath = indexDbPath(projectDir);
  const db = statEntry(dbPath);
  const wal = statEntry(`${dbPath}-wal`);
  return { dbSize: db.size, dbMtimeMs: db.mtimeMs, walSize: wal.size, walMtimeMs: wal.mtimeMs };
}
function writeSummaryCache(projectDir, summary, stamp = captureIndexStamp(projectDir)) {
  try {
    if (!existsSync(indexDbPath(projectDir))) return;
    const clean = { ...summary, statsPending: false };
    delete clean.error;
    const payload = { version: 1, stamp, summary: clean };
    writeFileAtomicSync(summaryCachePath(projectDir), `${JSON.stringify(payload)}
`);
  } catch {
  }
}
function summarizeIndex(projectDir) {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return emptySummary(false);
  const bytes = indexStorageBytes(projectDir);
  const summary = { ...emptySummary(true), bytes };
  let db;
  try {
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 400");
    const meta = /* @__PURE__ */ new Map();
    for (const row of db.prepare("SELECT key, value FROM meta").iterate()) {
      meta.set(String(row.key), String(row.value));
    }
    const files = db.prepare(
      `SELECT COUNT(*) AS total,
                SUM(status = 'indexed') AS indexed,
                SUM(status = 'pending') AS pending,
                SUM(status = 'error') AS failed
         FROM files`
    ).get();
    const symbols = db.prepare("SELECT COUNT(*) AS n FROM symbols").get().n;
    const refs = db.prepare("SELECT COUNT(*) AS n FROM refs").get().n;
    let docSections = 0;
    try {
      docSections = db.prepare("SELECT COUNT(*) AS n FROM doc_sections").get().n;
    } catch {
    }
    const indexedAtMs = Number(meta.get("indexed_at"));
    let projectRoots = [];
    try {
      const parsed = JSON.parse(meta.get("project_roots") ?? "[]");
      if (Array.isArray(parsed)) projectRoots = parsed.filter((entry) => typeof entry === "string");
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
      projectRoots
    };
  } catch (error) {
    return { ...summary, error: describe(error) };
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
var SUMMARY_SYNC_MAX_BYTES = 64 * 1024 * 1024;
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/admin/summary-worker.ts
if (parentPort) {
  parentPort.on("message", (task) => {
    const projectDir = typeof task?.projectDir === "string" ? task.projectDir : "";
    if (!projectDir) return;
    let result;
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
