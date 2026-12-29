import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isProjectEnabled,
  isProjectEnabledByKey,
  isProjectEnabledFor,
  projectEnabledFromSettings,
  readSettings,
  setProjectEnabledByKey,
  setProjectEnabledFor,
  settingsPath,
} from "../../src/config/project-settings.js";
import { readRegistry, registerProjectSync, registryPath } from "../../src/projects/registry.js";
import { normalizeRoot, projectKey } from "../../src/util/paths.js";

describe("per-project index settings", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-settings-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("defaults to enabled when no settings file exists", () => {
    expect(isProjectEnabled(dataDir, "/tmp/a")).toBe(true);
    expect(isProjectEnabled(undefined, "/tmp/a")).toBe(true);
    expect(readSettings(dataDir)).toEqual({ version: 1, projects: {}, zcodeProjects: {} });
  });

  it("persists a per-folder switch", () => {
    const rootA = "/tmp/project-a";
    const rootB = "/tmp/project-b";
    setProjectEnabledByKey(dataDir, projectKey(rootA), false);
    expect(isProjectEnabled(dataDir, rootA)).toBe(false);
    expect(isProjectEnabled(dataDir, rootB)).toBe(true);
    expect(isProjectEnabledByKey(dataDir, projectKey(rootA))).toBe(false);

    setProjectEnabledByKey(dataDir, projectKey(rootA), true);
    expect(isProjectEnabled(dataDir, rootA)).toBe(true);
  });

  it("writes valid JSON and recovers from a corrupt file", async () => {
    await writeFile(settingsPath(dataDir), "{not json", "utf8");
    expect(isProjectEnabled(dataDir, "/tmp/a")).toBe(true);
    setProjectEnabledByKey(dataDir, projectKey("/tmp/a"), false);
    const parsed = JSON.parse(await readFile(settingsPath(dataDir), "utf8")) as {
      version: number;
      projects: Record<string, { enabled: boolean; updatedAt?: string }>;
    };
    expect(parsed.version).toBe(1);
    expect(parsed.projects[projectKey("/tmp/a")]?.enabled).toBe(false);
    expect(typeof parsed.projects[projectKey("/tmp/a")]?.updatedAt).toBe("string");
  });

  it("applies a project-level switch across all of its source folders", async () => {
    const rootA = "/tmp/multi-a";
    const rootB = "/tmp/multi-b";
    const keyA = projectKey(rootA);
    const keyB = projectKey(rootB);

    // Legacy folder-level disable applies when no project-level entry exists yet.
    setProjectEnabledByKey(dataDir, keyA, false);
    expect(projectEnabledFromSettings(readSettings(dataDir), "project-1", [keyA, keyB])).toBe(false);

    setProjectEnabledFor(dataDir, { projectId: "project-1", roots: [rootA, rootB] }, true);
    expect(isProjectEnabledFor(dataDir, "project-1", [keyA, keyB])).toBe(true);
    expect(isProjectEnabledByKey(dataDir, keyA)).toBe(true);
    expect(isProjectEnabledByKey(dataDir, keyB)).toBe(true);

    setProjectEnabledFor(dataDir, { projectId: "project-1", roots: [rootA, rootB] }, false);
    expect(isProjectEnabledFor(dataDir, "project-1", [keyA, keyB])).toBe(false);
    // Mirrors are written so folder-only readers (and a newly added project folder fallback) agree.
    expect(isProjectEnabled(dataDir, rootB)).toBe(false);

    const parsed = JSON.parse(await readFile(settingsPath(dataDir), "utf8")) as {
      zcodeProjects: Record<string, { enabled: boolean }>;
      projects: Record<string, { enabled: boolean }>;
    };
    expect(parsed.zcodeProjects["project-1"]?.enabled).toBe(false);
    expect(parsed.projects[keyA]?.enabled).toBe(false);
    expect(parsed.projects[keyB]?.enabled).toBe(false);
  });

  it("registers projects and tolerates bad registry lines", async () => {
    const root = "/tmp/registry-project";
    registerProjectSync(dataDir, root);
    registerProjectSync(dataDir, "/tmp/other-project");
    registerProjectSync(dataDir, root);
    const entries = readRegistry(dataDir);
    expect(entries.map((entry) => entry.key).sort()).toEqual([projectKey(root), projectKey("/tmp/other-project")].sort());
    expect(entries.find((entry) => entry.key === projectKey(root))?.root).toBe(normalizeRoot(root));

    const file = registryPath(dataDir);
    const text = await readFile(file, "utf8");
    await writeFile(file, `broken line\n${text}`, "utf8");
    expect(readRegistry(dataDir).length).toBe(2);
  });
});
