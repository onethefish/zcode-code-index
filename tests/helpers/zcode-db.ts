import { DatabaseSync } from "node:sqlite";
import { normalizeRoot } from "../../src/util/paths.js";

export function createZcodeProjectDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      name TEXT NOT NULL,
      name_overridden INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      pinned_at INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE project_roots (
      project_id TEXT NOT NULL,
      root_path TEXT NOT NULL,
      position INTEGER NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, root_path)
    );
  `);
  return db;
}

export function insertZcodeProject(
  db: DatabaseSync,
  project: { id: string; name: string; roots: Array<{ path: string; primary?: boolean }>; deleted?: boolean; updatedAt?: number },
): void {
  db.prepare(
    "INSERT INTO projects(project_id, host_id, name, name_overridden, position, pinned, deleted, created_at, updated_at) VALUES(?, 'local', ?, 0, 0, 0, ?, 1, ?)",
  ).run(project.id, project.name, project.deleted ? 1 : 0, project.updatedAt ?? 1000);
  project.roots.forEach((root, index) => {
    db.prepare("INSERT INTO project_roots(project_id, root_path, position, is_primary) VALUES(?, ?, ?, ?)").run(
      project.id,
      normalizeRoot(root.path),
      index,
      root.primary ? 1 : 0,
    );
  });
}
