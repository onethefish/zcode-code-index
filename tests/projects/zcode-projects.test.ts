import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearZcodeProjectsCache,
  findZcodeProjectByRoot,
  orderedProjectRoots,
  readZcodeProjects,
} from "../../src/projects/zcode-projects.js";
import { normalizeRoot } from "../../src/util/paths.js";
import { createZcodeProjectDatabase, insertZcodeProject } from "../helpers/zcode-db.js";

describe("ZCode project database reader", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "zcode-code-index-zcode-db-"));
    dbPath = join(dir, "tasks-index.sqlite");
    const db = createZcodeProjectDatabase(dbPath);
    insertZcodeProject(db, { id: "p-multi", name: "Multi", roots: [{ path: "/tmp/root-a", primary: true }, { path: "/tmp/root-b" }] });
    insertZcodeProject(db, { id: "p-other", name: "Other", roots: [{ path: "/tmp/root-b", primary: true }] });
    insertZcodeProject(db, { id: "p-gone", name: "Gone", roots: [{ path: "/tmp/gone", primary: true }], deleted: true });
    db.close();
    clearZcodeProjectsCache();
  });

  afterEach(async () => {
    clearZcodeProjectsCache();
    await rm(dir, { recursive: true, force: true });
  });

  it("reads active local projects with all source folders", () => {
    const projects = readZcodeProjects(dbPath);
    expect(projects.map((project) => project.id).sort()).toEqual(["p-multi", "p-other"]);
    const multi = projects.find((project) => project.id === "p-multi")!;
    expect(orderedProjectRoots(multi)).toEqual([
      { root: normalizeRoot("/tmp/root-a"), isPrimary: true },
      { root: normalizeRoot("/tmp/root-b"), isPrimary: false },
    ]);
  });

  it("matches a working folder to its project, preferring primary roots", () => {
    expect(findZcodeProjectByRoot("/tmp/root-a", dbPath)?.id).toBe("p-multi");
    // /tmp/root-b is secondary for p-multi but primary for p-other.
    expect(findZcodeProjectByRoot("/tmp/root-b", dbPath)?.id).toBe("p-other");
    expect(findZcodeProjectByRoot("/tmp/nothing", dbPath)).toBeUndefined();
  });

  it("recognizes newly opened multi-root projects before a WAL checkpoint", () => {
    const host = new DatabaseSync(dbPath);
    try {
      host.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
      expect(findZcodeProjectByRoot("/tmp/new-secondary", dbPath)).toBeUndefined();
      insertZcodeProject(host, {
        id: "new", name: "New", roots: [{ path: "/tmp/new-primary", primary: true }, { path: "/tmp/new-secondary" }],
      });
      expect(findZcodeProjectByRoot("/tmp/new-secondary", dbPath)?.id).toBe("new");
    } finally {
      host.close();
    }
  });

  it("tolerates a missing database", () => {
    expect(readZcodeProjects(join(dir, "missing.sqlite"))).toEqual([]);
    expect(findZcodeProjectByRoot("/tmp/root-a", join(dir, "missing.sqlite"))).toBeUndefined();
  });
});
