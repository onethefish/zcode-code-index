import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeRoot, toPosix } from "../util/paths.js";

/** One source folder of a ZCode project (from the app's project database). */
export interface ZcodeProjectRoot {
  rootPath: string;
  isPrimary: boolean;
  position: number;
}

export interface ZcodeProject {
  id: string;
  name: string;
  roots: ZcodeProjectRoot[];
  updatedAt: number;
  pinned: boolean;
}

/**
 * ZCode Desktop keeps its projects (each with one or more source folders) in the
 * shared CLI database. We only read it; overriding the path is supported for tests
 * and unusual installations.
 */
export function zcodeProjectDbPath(): string {
  const override = process.env.ZCODE_CODE_INDEX_PROJECT_DB?.trim();
  if (override) return override;
  return join(homedir(), ".zcode", "v2", "tasks-index.sqlite");
}

let cache: { path: string; stamp: string; projects: ZcodeProject[] } | undefined;

export function clearZcodeProjectsCache(): void {
  cache = undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads active local projects with their source folders; missing/corrupt databases yield []. */
export function readZcodeProjects(dbPath: string = zcodeProjectDbPath()): ZcodeProject[] {
  let stamp: string;
  try {
    const stat = statSync(dbPath);
    // A project opened in a running desktop app can live only in the WAL until checkpoint.
    const wal = statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
    stamp = `${stat.mtimeMs}:${stat.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`;
  } catch {
    return [];
  }
  if (cache && cache.path === dbPath && cache.stamp === stamp) {
    return cache.projects;
  }

  let db: DatabaseSync | undefined;
  try {
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 500");
    const rows = db
      .prepare(
        `SELECT p.project_id, p.name, p.pinned, p.updated_at, p.deleted, r.root_path, r.is_primary, r.position
         FROM projects p
         LEFT JOIN project_roots r ON r.project_id = p.project_id
         WHERE p.deleted = 0 AND p.host_id = 'local'
         ORDER BY p.position, p.project_id, r.position, r.root_path`,
      )
      .all() as Record<string, unknown>[];
    const byId = new Map<string, ZcodeProject>();
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const id = String(row.project_id ?? "");
      if (!id) continue;
      let project = byId.get(id);
      if (!project) {
        project = {
          id,
          name: typeof row.name === "string" && row.name ? row.name : id,
          roots: [],
          updatedAt: Number(row.updated_at ?? 0) || 0,
          pinned: Number(row.pinned ?? 0) === 1,
        };
        byId.set(id, project);
      }
      const rootPath = typeof row.root_path === "string" ? row.root_path : "";
      if (rootPath) {
        project.roots.push({
          rootPath: normalizeRoot(rootPath),
          isPrimary: Number(row.is_primary ?? 0) === 1,
          position: Number(row.position ?? 0) || 0,
        });
      }
    }
    const projects = [...byId.values()];
    cache = { path: dbPath, stamp, projects };
    return projects;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}

/** Path comparison key (case-insensitive on Windows, posix separators, no trailing slash). */
export function rootCompareKey(root: string): string {
  const normalized = toPosix(normalizeRoot(root)).replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Finds the ZCode project a working directory belongs to. A primary root match wins
 * over a secondary root (a folder can be primary for one project and additional for another).
 */
export function findZcodeProjectByRoot(root: string, dbPath: string = zcodeProjectDbPath()): ZcodeProject | undefined {
  const target = rootCompareKey(root);
  let best: { project: ZcodeProject; score: number } | undefined;
  for (const project of readZcodeProjects(dbPath)) {
    let score = 0;
    for (const entry of project.roots) {
      if (rootCompareKey(entry.rootPath) !== target) continue;
      score = Math.max(score, entry.isPrimary ? 2 : 1);
    }
    if (score === 0) continue;
    if (!best || score > best.score || (score === best.score && project.updatedAt > best.project.updatedAt)) {
      best = { project, score };
    }
  }
  return best?.project;
}

/** Project source folders with the primary folder first. */
export function orderedProjectRoots(project: ZcodeProject): Array<{ root: string; isPrimary: boolean }> {
  const seen = new Set<string>();
  return project.roots
    .slice()
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.position - b.position || a.rootPath.localeCompare(b.rootPath))
    .filter((entry) => {
      const key = rootCompareKey(entry.rootPath);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((entry) => ({ root: normalizeRoot(entry.rootPath), isPrimary: entry.isPrimary }));
}
