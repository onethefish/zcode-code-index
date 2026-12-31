import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexAdminService } from "../../src/admin/service.js";
import { isProjectEnabled, isProjectEnabledFor, readSettings } from "../../src/config/project-settings.js";
import { projectDirOf, readIndexSummary, summarizeIndex, summaryCachePath } from "../../src/index/summary.js";
import { registerProjectSync } from "../../src/projects/registry.js";
import { clearZcodeProjectsCache } from "../../src/projects/zcode-projects.js";
import { normalizeRoot, projectKey } from "../../src/util/paths.js";
import { createZcodeProjectDatabase, insertZcodeProject } from "../helpers/zcode-db.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("IndexAdminService", () => {
  let project: string;
  let secondRoot: string;
  let dataDir: string;
  let projectDbPath: string;
  let service: IndexAdminService;

  beforeEach(async () => {
    project = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-admin-main-")));
    secondRoot = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-admin-extra-")));
    dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-admin-data-"));
    projectDbPath = join(dataDir, "tasks-index.sqlite");
    const db = createZcodeProjectDatabase(projectDbPath);
    insertZcodeProject(db, {
      id: "p-multi",
      name: "Multi Project",
      roots: [{ path: project, primary: true }, { path: secondRoot }],
    });
    insertZcodeProject(db, { id: "p-single", name: "Single Project", roots: [{ path: join(project, "single"), primary: true }] });
    db.close();
    clearZcodeProjectsCache();
    await write(project, "src/store.ts", "export class Store { add(x: number) { return helper(x); } }\nexport function helper(x: number) { return x + 1; }\n");
    await write(project, "src/main.ts", 'import { Store } from "./store";\nnew Store().add(1);\n');
    await write(secondRoot, "lib/util.ts", "export function extraRootHelper() { return 2; }\n");
    registerProjectSync(dataDir, project);
    service = new IndexAdminService({ dataDir, pluginRoot: project, projectDbPath });
  });

  afterEach(async () => {
    await service.dispose();
    clearZcodeProjectsCache();
    await rm(project, { recursive: true, force: true });
    await rm(secondRoot, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  it("lists ZCode projects with all source folders and merges standalone workspaces", async () => {
    const standalone = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-admin-standalone-")));
    try {
      const projects = service.list([{ root: project, focused: true }, { root: standalone }]);
      const multi = projects.find((item) => item.key === "zcode:p-multi");
      expect(multi).toBeDefined();
      expect(multi!.name).toBe("Multi Project");
      expect(multi!.projectId).toBe("p-multi");
      expect(multi!.roots.map((root) => root.root)).toEqual([project, secondRoot]);
      expect(multi!.roots[0]!.isPrimary).toBe(true);
      expect(multi!.roots[1]!.isPrimary).toBe(false);
      expect(multi!.enabled).toBe(true);
      expect(multi!.current).toBe(true);
      expect(multi!.focused).toBe(true);
      expect(multi!.registered).toBe(true);
      expect(multi!.indexExists).toBe(false);

      const single = projects.find((item) => item.key === "zcode:p-single");
      expect(single).toBeDefined();
      expect(single!.roots).toHaveLength(1);

      const folder = projects.find((item) => item.key === `folder:${projectKey(standalone)}`);
      expect(folder).toBeDefined();
      expect(folder!.projectId).toBeNull();
      expect(folder!.roots[0]!.root).toBe(standalone);
      expect(folder!.current).toBe(true);
      expect(projects[0]!.key).toBe("zcode:p-multi");
    } finally {
      await rm(standalone, { recursive: true, force: true });
    }
  });

  it("updates one multi-root project's index across all source folders", async () => {
    const started = service.startUpdate("zcode:p-multi");
    expect(started.status).toBe("running");

    let done;
    for (let attempt = 0; attempt < 150; attempt++) {
      const entry = service.list([{ root: project, focused: true }]).find((item) => item.key === "zcode:p-multi");
      if (entry?.job?.status === "done") {
        done = entry;
        break;
      }
      if (entry?.job?.status === "error") throw new Error(entry.job.error ?? "job failed");
      await sleep(100);
    }
    expect(done).toBeDefined();
    expect(done!.indexExists).toBe(true);
    expect(done!.stats.filesIndexed).toBe(3);
    expect(done!.stats.symbols).toBeGreaterThanOrEqual(4);
    expect(done!.job?.progress).toBeNull();
    const summary = summarizeIndex(projectDirOf(dataDir, projectKey(project)));
    expect(summary.projectRoots).toEqual([project, secondRoot]);
  });

  it("deduplicates visible roots, skips queued projects switched off and warms them on re-enable", async () => {
    const single = join(project, "single");
    await write(single, "test.md", "# A heading");
    const start = vi.spyOn(service, "startUpdate");
    const visible = [{ root: single }, { root: secondRoot, focused: true }, { root: project }];
    service.setVisibleWorkspaces(visible);
    service.setVisibleWorkspaces(visible);
    expect(start.mock.calls).toEqual([["zcode:p-multi"]]);
    await service.setEnabled("zcode:p-single", false);
    const done = (key: string) => vi.waitFor(() => {
      expect(service.list().find((p) => p.key === key)?.job?.status).toBe("done");
    }, { timeout: 10_000 });
    await done("zcode:p-multi");
    expect(start).toHaveBeenCalledTimes(1);
    expect(existsSync(join(projectDirOf(dataDir, projectKey(single)), "index.sqlite"))).toBe(false);
    await service.setEnabled("zcode:p-single", true);
    await done("zcode:p-single");
    service.setVisibleWorkspaces(visible);
    expect(start.mock.calls).toEqual([["zcode:p-multi"], ["zcode:p-single"]]);
    await service.deleteProject("zcode:p-single");
    service.setVisibleWorkspaces(visible);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("persists a project switch across all folders and deletes the stored index", async () => {
    await service.setEnabled("zcode:p-multi", false);
    expect(isProjectEnabledFor(dataDir, "p-multi", [projectKey(project), projectKey(secondRoot)])).toBe(false);
    const settings = readSettings(dataDir);
    expect(settings.zcodeProjects["p-multi"]?.enabled).toBe(false);
    expect(settings.projects[projectKey(project)]?.enabled).toBe(false);
    expect(settings.projects[projectKey(secondRoot)]?.enabled).toBe(false);
    expect(service.list([{ root: project }]).find((item) => item.key === "zcode:p-multi")?.enabled).toBe(false);

    await service.setEnabled("zcode:p-multi", true);
    service.startUpdate("zcode:p-multi");
    for (let attempt = 0; attempt < 150; attempt++) {
      const entry = service.list().find((item) => item.key === "zcode:p-multi");
      if (entry?.job?.status === "done") break;
      await sleep(100);
    }
    const projectDir = projectDirOf(dataDir, projectKey(project));
    expect(existsSync(join(projectDir, "index.sqlite"))).toBe(true);

    const deleted = await service.deleteProject("zcode:p-multi");
    expect(deleted).toMatchObject({ key: "zcode:p-multi", deleted: true, pending: false });
    expect(existsSync(join(projectDir, "index.sqlite"))).toBe(false);
    expect(isProjectEnabledFor(dataDir, "p-multi", [projectKey(project), projectKey(secondRoot)])).toBe(false);

    const entry = service.list([{ root: project }]).find((item) => item.key === "zcode:p-multi");
    expect(entry?.enabled).toBe(false);
    expect(entry?.indexExists).toBe(false);
    expect(entry?.stats.filesIndexed).toBe(0);
  });

  it("lists statistics from the summary cache and reports uncached large indexes as pending", async () => {
    service.startUpdate("zcode:p-multi");
    for (let attempt = 0; attempt < 150; attempt++) {
      const entry = service.list().find((item) => item.key === "zcode:p-multi");
      if (entry?.job?.status === "done") break;
      await sleep(100);
    }
    const projectDir = projectDirOf(dataDir, projectKey(project));
    expect(existsSync(summaryCachePath(projectDir))).toBe(true);
    // With inline summarizing disabled, the cache alone must be enough to show full statistics.
    const cached = readIndexSummary(projectDir, { syncMaxBytes: 0 });
    expect(cached.statsPending).toBeFalsy();
    expect(cached.filesIndexed).toBe(3);

    // Without the cache, a large-database policy yields a pending placeholder instead of opening it.
    await rm(summaryCachePath(projectDir), { force: true });
    const pendingService = new IndexAdminService({
      dataDir,
      pluginRoot: project,
      projectDbPath,
      syncSummaryMaxBytes: 0,
    });
    try {
      const pending = pendingService.list([{ root: project }]).find((item) => item.key === "zcode:p-multi");
      expect(pending?.indexExists).toBe(true);
      expect(pending?.stats.statsPending).toBe(true);
      expect(pending?.stats.filesIndexed).toBe(0);
    } finally {
      await pendingService.dispose();
    }
  });

  it("cancels a running update when the project is switched off", async () => {
    service.startUpdate("zcode:p-multi");
    await service.setEnabled("zcode:p-multi", false);
    const entry = service.list().find((item) => item.key === "zcode:p-multi");
    expect(entry?.enabled).toBe(false);
    expect(entry?.job?.status === "running").toBe(false);
  });

  it("shows unlinked legacy index directories and deletes them", async () => {
    const legacyDir = projectDirOf(dataDir, "deadbeefdeadbeef");
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, "index.sqlite"), "not a real db", "utf8");
    const projects = service.list();
    const legacy = projects.find((item) => item.key === "legacy:deadbeefdeadbeef");
    expect(legacy).toBeDefined();
    expect(legacy!.legacy).toBe(true);
    const deleted = await service.deleteProject("legacy:deadbeefdeadbeef");
    expect(deleted.deleted).toBe(true);
    expect(existsSync(join(legacyDir, "index.sqlite"))).toBe(false);
  });
});

describe("IndexAdminService without a ZCode project database", () => {
  let project: string;
  let dataDir: string;
  let service: IndexAdminService;

  beforeEach(async () => {
    project = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-admin-folder-")));
    dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-admin-folder-data-"));
    await write(project, "src/a.ts", "export function alpha() { return 1; }\n");
    registerProjectSync(dataDir, project);
    service = new IndexAdminService({ dataDir, pluginRoot: project, projectDbPath: join(dataDir, "missing.sqlite") });
  });

  afterEach(async () => {
    await service.dispose();
    await rm(project, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  it("falls back to a standalone folder project", async () => {
    const key = `folder:${projectKey(project)}`;
    const entry = service.list([{ root: project, focused: true }]).find((item) => item.key === key);
    expect(entry).toBeDefined();
    expect(entry!.enabled).toBe(true);
    expect(entry!.roots[0]!.root).toBe(project);

    await service.setEnabled(key, false);
    expect(isProjectEnabled(dataDir, project)).toBe(false);
    await service.setEnabled(key, true);

    service.startUpdate(key);
    for (let attempt = 0; attempt < 150; attempt++) {
      const current = service.list().find((item) => item.key === key);
      if (current?.job?.status === "done") break;
      await sleep(100);
    }
    const done = service.list().find((item) => item.key === key);
    expect(done?.stats.filesIndexed).toBe(1);
  });
});
