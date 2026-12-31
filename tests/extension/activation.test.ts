import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setProjectEnabledByKey } from "../../src/config/project-settings.js";
import { activate, deactivate, type ExtensionContext } from "../../src/extension/main.js";
import { projectDirOf, readSummaryCache } from "../../src/index/summary.js";
import { clearZcodeProjectsCache } from "../../src/projects/zcode-projects.js";
import { projectKey } from "../../src/util/paths.js";
import { createZcodeProjectDatabase, insertZcodeProject } from "../helpers/zcode-db.js";

function session(workspacePath: string) {
  return { focused: true, workspace: { workspacePath } };
}

describe("automatic desktop indexing", () => {
  let dir: string;
  let data: string;
  let first: string;
  let second: string;
  let other: string;
  let ctx: ExtensionContext;
  let change: (event: { sessions?: ReturnType<typeof session>[] }) => void;
  const dispose = vi.fn();
  const index = (root: string) => projectDirOf(data, projectKey(root));
  const exists = (root: string) => existsSync(join(index(root), "index.sqlite"));
  const indexed = (root: string, count: number) =>
    vi.waitFor(() => expect(readSummaryCache(index(root))?.filesIndexed).toBe(count), { timeout: 10_000 });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "zcode-auto-"));
    data = join(dir, "data");
    first = await mkdtemp(join(dir, "first-"));
    second = await mkdtemp(join(dir, "second-"));
    other = await mkdtemp(join(dir, "other-"));
    for (const root of [first, second, other]) await writeFile(join(root, "note.md"), "# A section\n");
    const dbPath = join(dir, "projects.sqlite");
    vi.stubEnv("ZCODE_CODE_INDEX_PROJECT_DB", dbPath);
    const db = createZcodeProjectDatabase(dbPath);
    insertZcodeProject(db, { id: "multi", name: "Multi", roots: [{ path: first, primary: true }, { path: second }] });
    insertZcodeProject(db, { id: "other", name: "Other", roots: [{ path: other, primary: true }] });
    db.close();
    dispose.mockClear();
    ctx = {
      extension: { id: "test", version: "test", dataPath: data, path: dir },
      log: { info() {}, warn() {}, error() {} },
      commands: { register: () => ({ dispose() {} }) },
      views: { register: () => ({ dispose() {} }), async open() {} },
      workbench: {
        async visibleSessions() { return [session(second), session(first), session(second)]; },
        onDidChange(listener) { change = listener; return { dispose }; },
      },
    };
  });

  afterEach(async () => {
    await deactivate();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    clearZcodeProjectsCache();
    await rm(dir, { recursive: true, force: true });
  });

  it("warms only visible projects without opening the panel, and handles switches and disposal", async () => {
    await activate(ctx);
    await indexed(first, 2);
    expect(exists(second)).toBe(false);
    expect(exists(other)).toBe(false);
    change({ sessions: [session(other)] });
    await indexed(other, 1);
    await writeFile(join(second, "new.md"), "# New\n");
    change({});
    await indexed(first, 3);
    await deactivate();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("detects a project opened later on hosts with only a visible sessions snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let sessions: ReturnType<typeof session>[] = [];
    const visibleSessions = vi.fn(async () => sessions);
    ctx.workbench = { visibleSessions };
    await activate(ctx);
    expect(exists(first)).toBe(false);
    sessions = [session(second)];
    await vi.advanceTimersByTimeAsync(2_000);
    await indexed(first, 2);
    await deactivate();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(visibleSessions).toHaveBeenCalledTimes(2);
  });

  it("ignores stale snapshots, disabled projects and invalid paths, and handles unregistered folders", async () => {
    let finish!: (sessions: ReturnType<typeof session>[]) => void;
    ctx.workbench!.visibleSessions = () => new Promise((resolve) => { finish = resolve; });
    setProjectEnabledByKey(data, projectKey(first), false);
    const folder = await mkdtemp(join(dir, "standalone-"));
    await writeFile(join(folder, "readme.md"), "# Local\n");
    await activate(ctx);
    change({ sessions: [session(second), session("relative"), session(join(dir, "missing")), session(folder)] });
    finish([session(other)]);
    await indexed(folder, 1);
    expect(exists(first)).toBe(false);
    expect(exists(other)).toBe(false);
    expect(exists(join(dir, "missing"))).toBe(false);
  });
});
