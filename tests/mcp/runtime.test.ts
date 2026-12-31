import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexAdminService } from "../../src/admin/service.js";
import { setProjectEnabledByKey, setProjectEnabledFor } from "../../src/config/project-settings.js";
import { clearControlCommand, controlPath, readControlCommand, writeControlCommand } from "../../src/index/control.js";
import { readSummaryCache } from "../../src/index/summary.js";
import { ProjectRuntime } from "../../src/mcp/runtime.js";
import { runHook } from "../../src/mcp/hooks.js";
import { clearZcodeProjectsCache } from "../../src/projects/zcode-projects.js";
import { normalizeRoot, projectKey, toPosix } from "../../src/util/paths.js";
import { noopLogger } from "../../src/util/log.js";
import { createZcodeProjectDatabase, insertZcodeProject } from "../helpers/zcode-db.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

async function hookOutput(kind: "session-start" | "prompt", cwd: string, dataDir: string, prompt?: string): Promise<string> {
  const input = Readable.from([JSON.stringify({ cwd, ...(prompt ? { prompt } : {}) })]);
  let output = "";
  const stdout = {
    write(chunk: string | Uint8Array) {
      output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    },
  };
  await runHook(kind, { stdin: input as unknown as NodeJS.ReadableStream, stdout: stdout as unknown as NodeJS.WritableStream }, { ...process.env, ZCODE_PLUGIN_DATA: dataDir });
  return output;
}

describe("ProjectRuntime per-project switch", () => {
  let project: string;
  let dataDir: string;
  let runtime: ProjectRuntime;

  let projectDbPath: string;

  beforeEach(async () => {
    project = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-runtime-project-")));
    dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-runtime-data-"));
    projectDbPath = join(dataDir, "tasks-index.sqlite");
    await write(project, "src/a.ts", "export function alpha() { return 1; }\n");
    runtime = new ProjectRuntime(project, dataDir, noopLogger, { projectDbPath });
  });

  afterEach(async () => {
    await runtime.dispose();
    clearZcodeProjectsCache();
    await rm(project, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  it("does not open or create the index while the project is disabled", async () => {
    setProjectEnabledByKey(dataDir, projectKey(project), false);
    runtime.startWatching();
    await runtime.maintain();
    expect(await runtime.pipelineForTool()).toBeNull();
    expect(existsSync(join(runtime.projectDir, "index.sqlite"))).toBe(false);

    expect(await hookOutput("session-start", project, dataDir)).toMatch(/disabled/);
    expect(await hookOutput("prompt", project, dataDir, "谁调用了 alpha？")).toBe("");
    expect(await hookOutput("prompt", project, dataDir, "需求文档里怎么说明的？")).toBe("");
  });

  it("does not advertise an empty SQLite file as a ready index", async () => {
    await write(runtime.projectDir, "index.sqlite", "");
    expect(await hookOutput("session-start", project, dataDir)).toContain("Index may be partial");
  });

  it("finishes the initial scan before any tool call and resumes automatically after re-enabling", async () => {
    expect(await hookOutput("session-start", project, dataDir)).toContain("No index yet");
    runtime.startWatching();
    runtime.startWatching();
    await vi.waitFor(() => expect(readSummaryCache(runtime.projectDir)?.filesIndexed).toBe(1), { timeout: 10_000 });

    setProjectEnabledByKey(dataDir, projectKey(project), false);
    await runtime.maintain();
    await write(project, "src/b.ts", "export const beta = 2;");
    setProjectEnabledByKey(dataDir, projectKey(project), true);
    await runtime.maintain();
    await vi.waitFor(() => expect(readSummaryCache(runtime.projectDir)?.filesIndexed).toBe(2), { timeout: 10_000 });
  });

  it("picks up a visible workspace update from the extension without reporting stale counts", async () => {
    runtime.startWatching();
    await vi.waitFor(() => expect(readSummaryCache(runtime.projectDir)?.filesIndexed).toBe(1), { timeout: 10_000 });
    const admin = new IndexAdminService({ dataDir, pluginRoot: project, projectDbPath });
    try {
      await write(project, "src/b.ts", "export const beta = 2;");
      admin.setVisibleWorkspaces([{ root: project }]);
      await vi.waitFor(() => expect(readSummaryCache(runtime.projectDir)?.filesIndexed).toBe(2), { timeout: 10_000 });
    } finally {
      await admin.dispose();
    }
    const pipeline = await runtime.pipelineForTool();
    expect(await pipeline!.ensureFresh()).toMatchObject({ filesIndexed: 2, filesPending: 0, filesDiscovered: 2 });
    await runtime.dispose();
    expect(readSummaryCache(runtime.projectDir)?.filesIndexed).toBe(2);
  });

  it("shares a pipeline with early queries and closes when switched off", async () => {
    setProjectEnabledByKey(dataDir, projectKey(project), true);
    runtime.startWatching();
    const pipeline = await runtime.pipelineForTool();
    expect(pipeline).not.toBeNull();
    expect(await runtime.pipelineForTool()).toBe(pipeline);
    await pipeline!.ensureFresh();
    await pipeline!.waitUntilComplete(30_000);
    expect(existsSync(join(runtime.projectDir, "index.sqlite"))).toBe(true);
    expect(await hookOutput("session-start", project, dataDir)).toMatch(/index is available/);
    expect(await hookOutput("prompt", project, dataDir, "谁调用了 alpha？")).toMatch(/analyze_calls/);
    const docPrompt = await hookOutput("prompt", project, dataDir, "需求文档里的动态页签是怎么设计的？");
    expect(docPrompt).not.toMatch(/analyze_calls/);
    expect(docPrompt).toMatch(/search_docs/);

    setProjectEnabledByKey(dataDir, projectKey(project), false);
    await runtime.maintain();
    expect(runtime.isEnabled()).toBe(false);
    expect(await runtime.pipelineForTool()).toBeNull();
    expect(existsSync(join(runtime.projectDir, "index.lock"))).toBe(false);

    // Existing index data is kept; enabling again reuses it.
    expect(existsSync(join(runtime.projectDir, "index.sqlite"))).toBe(true);
    setProjectEnabledByKey(dataDir, projectKey(project), true);
    expect(await runtime.pipelineForTool()).not.toBeNull();
  });

  it("applies a deferred delete request from the console after closing the database", async () => {
    const pipeline = await runtime.pipelineForTool();
    expect(pipeline).not.toBeNull();
    expect(existsSync(join(runtime.projectDir, "index.sqlite"))).toBe(true);

    setProjectEnabledByKey(dataDir, projectKey(project), false);
    const command = writeControlCommand(runtime.projectDir, "delete");
    expect(readControlCommand(runtime.projectDir)?.id).toBe(command.id);
    await runtime.maintain();

    expect(existsSync(join(runtime.projectDir, "index.sqlite"))).toBe(false);
    expect(existsSync(controlPath(runtime.projectDir))).toBe(false);
    expect(readControlCommand(runtime.projectDir)).toBeUndefined();

    // A stale clear with another id must not remove a newer request.
    const newer = writeControlCommand(runtime.projectDir, "delete");
    clearControlCommand(runtime.projectDir, "other-id");
    expect(readControlCommand(runtime.projectDir)?.id).toBe(newer.id);
    clearControlCommand(runtime.projectDir, newer.id);
    expect(readControlCommand(runtime.projectDir)).toBeUndefined();
  });

  it("indexes every source folder of a multi-root ZCode project and follows the project switch", async () => {
    const secondRoot = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-runtime-second-")));
    try {
      await write(secondRoot, "lib/b.ts", "export function beta() { return 2; }\n");
      const db = createZcodeProjectDatabase(projectDbPath);
      insertZcodeProject(db, {
        id: "project-multi",
        name: "Multi",
        roots: [{ path: project, primary: true }, { path: secondRoot }],
      });
      db.close();
      clearZcodeProjectsCache();

      const multi = new ProjectRuntime(project, dataDir, noopLogger, { projectDbPath });
      try {
        const pipeline = await multi.pipelineForTool();
        expect(pipeline).not.toBeNull();
        expect(pipeline!.rootPaths).toEqual([project, secondRoot]);
        await pipeline!.ensureFresh();
        expect(await pipeline!.waitUntilComplete(30_000)).toBe(true);
        const files = [...pipeline!.store.fileStamps().keys()].sort();
        expect(files).toEqual([toPosix(join(project, "src/a.ts")), toPosix(join(secondRoot, "lib/b.ts"))].sort());
        expect(multi.projectDir).toBe(join(dataDir, "projects", projectKey(project)));

        // A project-level switch disables the whole multi-root project.
        setProjectEnabledFor(dataDir, { projectId: "project-multi", roots: [project, secondRoot] }, false);
        await multi.maintain();
        expect(await multi.pipelineForTool()).toBeNull();
        setProjectEnabledFor(dataDir, { projectId: "project-multi", roots: [project, secondRoot] }, true);
        expect(await multi.pipelineForTool()).not.toBeNull();
      } finally {
        await multi.dispose();
      }
    } finally {
      await rm(secondRoot, { recursive: true, force: true });
    }
  });
});
