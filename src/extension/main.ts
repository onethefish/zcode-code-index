import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { IndexAdminService, type CurrentWorkspace, type JobSnapshot } from "../admin/service.js";
import { changeUsage } from "../usage/store.js";
import type { usageReport } from "../usage/report.js";
import { createLogger } from "../util/log.js";

/** Minimal shape of the ZCode extension host context used by this plugin. */
interface VisibleSession {
  sessionId?: string;
  focused?: boolean;
  workspace?: { workspacePath?: string; workspaceIdentity?: string };
}

interface ViewCall {
  view?: { id?: string };
}

interface ViewTool {
  description?: string;
  inputSchema?: Record<string, unknown>;
  run: (input: unknown, call: ViewCall) => unknown;
}

interface ViewInstance {
  id: string;
  viewId: string;
  notify(uri: string): void;
  onDidClose(listener: () => void): { dispose(): void };
}

interface ViewDefinition {
  entry: string;
  onDidOpen?: (view: ViewInstance) => void;
  tools?: Record<string, ViewTool>;
  resources?: Record<string, { mimeType?: string; read: (call: ViewCall) => string | Promise<string> }>;
}

export interface ExtensionContext {
  extension: { id: string; version: string; path: string; dataPath: string };
  log: { info(message: string): void; warn(message: string): void; error(message: string): void };
  commands: { register(id: string, handler: (call?: unknown) => unknown): { dispose(): void } };
  views: {
    register(id: string, definition: ViewDefinition): { dispose(): void };
    open(id: string, scope?: unknown): Promise<void>;
  };
  workbench?: {
    visibleSessions?: () => Promise<VisibleSession[]>;
    onDidChange?: (listener: (event: { sessions?: VisibleSession[] }) => void) => { dispose(): void };
  };
  slots?: { update(id: string, patch: Record<string, unknown>, scope?: unknown): void };
  env?: { get(): Promise<{ locale?: string }> };
}

let service: IndexAdminService | undefined;
let workspaceSubscription: { dispose(): void } | undefined;

export async function activate(ctx: ExtensionContext): Promise<void> {
  if (service) await deactivate();
  const dataDir = ctx.extension.dataPath;
  const log = createLogger(join(dataDir, "logs", "index.log"), "admin");
  const admin = new IndexAdminService({
    dataDir,
    pluginRoot: ctx.extension.path,
    log,
    summaryWorkerPath: join(ctx.extension.path, "summary-worker.mjs"),
  });
  service = admin;

  const tool = (description: string, inputSchema: Record<string, unknown>, handler: (input: Record<string, unknown>) => Promise<unknown> | unknown): ViewTool => ({
    description,
    inputSchema,
    run: async (rawInput) => {
      const input = isRecord(rawInput) ? rawInput : {};
      try {
        return { ok: true, ...(asRecord(await handler(input)) ?? {}) };
      } catch (error) {
        const message = describe(error);
        log.warn("view tool failed", { description, error: message });
        return { ok: false, error: message };
      }
    },
  });

  ctx.views.register("index-manager", {
    entry: "./extension-view-index-manager.js",
    tools: {
      usage_report: tool(
        "Read an offline usage snapshot for this device",
        { type: "object", properties: { days: { type: "integer", enum: [1, 7, 30] } } },
        ({ days = 30 }) => {
          if (days !== 1 && days !== 7 && days !== 30) throw new Error("Invalid range");
          return loadUsage(ctx.extension.path, dataDir, days);
        },
      ),
      set_usage_enabled: tool(
        "Opt in or out of local plugin statistics",
        { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] },
        ({ enabled }) => {
          if (typeof enabled !== "boolean") throw new Error("Invalid switch");
          changeUsage(dataDir, enabled);
        },
      ),
      clear_usage: tool(
        "Clear only local plugin statistics",
        { type: "object", properties: {} },
        () => changeUsage(dataDir, "clear"),
      ),
      list_projects: tool(
        "List ZCode projects (all their source folders), standalone folders, their index switch, stats and running job",
        { type: "object", properties: {} },
        async () => ({
          projects: admin.list(await currentWorkspaces(ctx)),
          dataDir,
          now: Date.now(),
        }),
      ),
      set_project_enabled: tool(
        "Enable or disable code indexing for one ZCode project (applies to all of its source folders)",
        {
          type: "object",
          properties: { key: { type: "string" }, enabled: { type: "boolean" } },
          required: ["key", "enabled"],
        },
        async (input) => {
          const key = requireString(input.key, "key");
          if (typeof input.enabled !== "boolean") throw new Error("enabled must be a boolean");
          return admin.setEnabled(key, input.enabled);
        },
      ),
      update_project: tool(
        "Scan and incrementally update one project's index across all its source folders now (creates it when missing)",
        {
          type: "object",
          properties: { key: { type: "string" } },
          required: ["key"],
        },
        async (input): Promise<{ job: JobSnapshot }> => ({ job: admin.startUpdate(requireString(input.key, "key")) }),
      ),
      delete_project: tool(
        "Disable indexing for one project and delete its stored index covering all source folders (defers to live sessions if the database is locked)",
        {
          type: "object",
          properties: { key: { type: "string" } },
          required: ["key"],
        },
        async (input) => admin.deleteProject(requireString(input.key, "key")),
      ),
    },
  });

  ctx.commands.register("open-index-manager", async () => {
    await ctx.views.open("index-manager", "app");
  });

  // A session change can arrive before the host resolves the initial snapshot.
  let revision = 0;
  const refresh = async (sessions?: VisibleSession[]): Promise<void> => {
    const request = ++revision;
    try {
      const workspaces = Array.isArray(sessions) ? workspacesOf(sessions) : await currentWorkspaces(ctx);
      if (service === admin && request === revision) admin.setVisibleWorkspaces(workspaces);
    } catch (error) {
      log.warn("workspace refresh failed", { error: describe(error) });
    }
  };
  void refresh();
  try {
    workspaceSubscription = ctx.workbench?.onDidChange?.((event) => void refresh(event?.sessions));
  } catch (error) {
    log.warn("workspace subscription unavailable", { error: describe(error) });
  }
  // Some hosts expose the visible sessions snapshot without a change event.
  if (!workspaceSubscription && ctx.workbench?.visibleSessions) {
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        await refresh();
      } finally {
        polling = false;
      }
    }, 2_000);
    timer.unref?.();
    workspaceSubscription = { dispose: () => clearInterval(timer) };
  }

  log.info("extension activated", { dataDir });
  try {
    ctx.log.info(`zcode-code-index admin ready (${dataDir})`);
  } catch {
    // logging is best-effort
  }
}

// SQLite queries on a large host database should not block workspace events or indexing.
function loadUsage(root: string, dir: string, days: number): Promise<ReturnType<typeof usageReport>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(join(root, "usage-worker.mjs"), { workerData: { dir, days } });
    const fail = () => reject(new Error("Usage report unavailable"));
    const timer = setTimeout(() => {
      void worker.terminate();
      fail();
    }, 10_000);
    worker.once("message", (report) => {
      worker.off("exit", fail);
      resolve(report);
    });
    worker.once("error", fail);
    worker.once("exit", fail);
    worker.once("exit", () => clearTimeout(timer));
  });
}

export async function deactivate(): Promise<void> {
  const current = service;
  service = undefined;
  workspaceSubscription?.dispose();
  workspaceSubscription = undefined;
  await current?.dispose();
}

async function currentWorkspaces(ctx: ExtensionContext): Promise<CurrentWorkspace[]> {
  try {
    const sessions = await ctx.workbench?.visibleSessions?.();
    return Array.isArray(sessions) ? workspacesOf(sessions) : [];
  } catch {
    return [];
  }
}

function workspacesOf(sessions: VisibleSession[]): CurrentWorkspace[] {
  const byRoot = new Map<string, CurrentWorkspace>();
  for (const session of sessions) {
    const root = session?.workspace?.workspacePath;
    if (typeof root !== "string" || !root) continue;
    const existing = byRoot.get(root);
    if (existing) {
      if (session.focused === true) existing.focused = true;
    } else {
      byRoot.set(root, { root, focused: session.focused === true });
    }
  }
  return [...byRoot.values()];
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`invalid ${name}`);
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
