import { readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  projectEnabledFromSettings,
  readSettings,
  setProjectEnabledFor,
} from "../config/project-settings.js";
import { clearControlCommand, deleteIndexFiles, readControlCommand, writeControlCommand } from "../index/control.js";
import { IndexPipeline } from "../index/pipeline.js";
import {
  projectDirOf,
  readIndexSummary,
  SUMMARY_SYNC_MAX_BYTES,
  type IndexSummary,
} from "../index/summary.js";
import { projectIndexSignature, resolveProjectForRoot } from "../projects/context.js";
import { readRegistry, registerProjectSync } from "../projects/registry.js";
import {
  orderedProjectRoots,
  readZcodeProjects,
  rootCompareKey,
  type ZcodeProject,
} from "../projects/zcode-projects.js";
import { noopLogger, type Logger } from "../util/log.js";
import { normalizeRoot, projectKey } from "../util/paths.js";

export interface CurrentWorkspace {
  root: string;
  focused?: boolean;
}

export interface JobSnapshot {
  key: string;
  status: "running" | "done" | "error";
  phase: string;
  startedAt: number;
  finishedAt: number | null;
  filesDiscovered: number;
  filesIndexed: number;
  filesPending: number;
  filesFailed: number;
  symbols: number;
  refs: number;
  docSections: number;
  progress: { done: number; total: number; filesPerSecond: number } | null;
  error: string | null;
}

export interface AdminRoot {
  root: string;
  key: string;
  isPrimary: boolean;
  exists: boolean;
}

export interface AdminProject {
  /** Console identifier: `zcode:<projectId>`, `folder:<rootKey>` or `legacy:<dir>`. */
  key: string;
  projectId: string | null;
  name: string;
  /** Source folders (primary first; multi-folder projects have more than one). */
  roots: AdminRoot[];
  /** Primary/working source folder. */
  root: string;
  enabled: boolean;
  current: boolean;
  focused: boolean;
  registered: boolean;
  lastOpened: string | null;
  /** True for index directories that no longer belong to a known project/folder. */
  legacy: boolean;
  indexExists: boolean;
  pendingDelete: boolean;
  stats: IndexSummary;
  job: JobSnapshot | null;
}

export interface AdminOptions {
  dataDir: string;
  pluginRoot: string;
  log?: Logger;
  workerPath?: string;
  projectDbPath?: string;
  /** Bundled worker script used to summarize large uncached index databases off the main thread. */
  summaryWorkerPath?: string;
  /** Databases (main file + WAL) at or below this size are summarized inline; larger ones go to the worker. */
  syncSummaryMaxBytes?: number;
}

/** Worker results that failed are retried only after this cool-down, so a broken database cannot spin. */
const SUMMARY_FAILURE_COOLDOWN_MS = 30_000;

interface SummaryWorkerMessage {
  projectDir?: string;
  ok?: boolean;
  error?: string;
}

interface Entry {
  key: string;
  projectId: string | null;
  name: string;
  roots: AdminRoot[];
  root: string;
  indexKey: string;
  registered: boolean;
  lastOpened: string | null;
  legacy: boolean;
  current: boolean;
  focused: boolean;
}

interface RunningJob {
  snapshot: JobSnapshot;
  cancelled: boolean;
  pipeline: IndexPipeline | null;
  done: Promise<void>;
}

const UPDATE_TIMEOUT_MS = 10 * 60_000;
const JOB_POLL_MS = 200;

function zcodeEntry(project: ZcodeProject): Entry | undefined {
  const ordered = orderedProjectRoots(project);
  if (ordered.length === 0) return undefined;
  const primary = ordered.find((item) => item.isPrimary)?.root ?? ordered[0]!.root;
  const roots: AdminRoot[] = ordered.map((item) => ({
    root: item.root,
    key: projectKey(item.root),
    isPrimary: normalizeRoot(item.root) === normalizeRoot(primary),
    exists: isDirectory(item.root),
  }));
  // Ensure the primary folder is marked even if ZCode's data had no is_primary flag.
  if (!roots.some((item) => item.isPrimary)) roots[0]!.isPrimary = true;
  return {
    key: `zcode:${project.id}`,
    projectId: project.id,
    name: project.name || basename(primary),
    roots,
    root: primary,
    indexKey: projectKey(primary),
    registered: false,
    lastOpened: null,
    legacy: false,
    current: false,
    focused: false,
  };
}

/**
 * Index administration for the extension console. ZCode projects come from the
 * app's project database (one project = one or more source folders); folders that
 * do not belong to any ZCode project are shown as standalone entries. Runs inside
 * the extension host; concurrency with session MCP processes is handled by the same
 * single-writer lock the MCP servers use plus the control file for deletes.
 */
export class IndexAdminService {
  private readonly dataDir: string;
  private readonly workerPath: string;
  private readonly log: Logger;
  private readonly projectDbPath: string | undefined;
  private readonly summaryWorkerPath: string | undefined;
  private readonly syncSummaryMaxBytes: number;
  private readonly jobs = new Map<string, RunningJob>();
  private readonly lastJobs = new Map<string, JobSnapshot>();
  private workspaces: CurrentWorkspace[] = [];
  private visible = new Map<string, { root: string; signature: string; pending: boolean }>();
  private warming = false;
  private disposed = false;
  private summaryWorker: Worker | null = null;
  private readonly summaryQueue: string[] = [];
  private summaryInFlight: string | null = null;
  private readonly summaryFailedAt = new Map<string, number>();

  constructor(options: AdminOptions) {
    this.dataDir = options.dataDir;
    this.workerPath = options.workerPath ?? join(options.pluginRoot, "index-worker.mjs");
    this.log = options.log ?? noopLogger;
    this.projectDbPath = options.projectDbPath;
    this.summaryWorkerPath = options.summaryWorkerPath;
    this.syncSummaryMaxBytes = options.syncSummaryMaxBytes ?? SUMMARY_SYNC_MAX_BYTES;
  }

  /** One update per visible project, even when several sessions show different roots of it. */
  setVisibleWorkspaces(workspaces: CurrentWorkspace[]): void {
    if (this.disposed) return;
    this.workspaces = workspaces;
    const next: typeof this.visible = new Map();
    for (const { root } of [...workspaces].sort((a, b) => Number(!!b.focused) - Number(!!a.focused))) {
      if (!isAbsolute(root) || !isDirectory(root)) continue;
      const project = resolveProjectForRoot(root, this.dataDir, { projectDbPath: this.projectDbPath });
      if (!project.enabled || next.has(project.indexKey)) continue;
      const previous = this.visible.get(project.indexKey);
      const signature = projectIndexSignature(project);
      next.set(project.indexKey, { root, signature, pending: previous?.signature !== signature || previous.pending });
    }
    this.visible = next;
    if (!this.warming) void this.warmVisibleProjects();
  }

  /** Serialize automatic jobs so opening multiple tabs does not spawn a worker pool per tab. */
  private async warmVisibleProjects(): Promise<void> {
    this.warming = true;
    try {
      for (;;) {
        const item = [...this.visible.values()].find((entry) => entry.pending);
        if (!item) return;
        item.pending = false;
        try {
          // The switch, folder layout or delete marker may have changed while queued.
          const project = resolveProjectForRoot(item.root, this.dataDir, { projectDbPath: this.projectDbPath });
          if (!project.enabled || !isDirectory(item.root) || readControlCommand(projectDirOf(this.dataDir, project.indexKey))) continue;
          if (!project.projectId) registerProjectSync(this.dataDir, item.root);
          const key = project.projectId ? `zcode:${project.projectId}` : `folder:${project.indexKey}`;
          this.log.info("warming visible project", { key });
          this.startUpdate(key);
          await this.jobs.get(key)?.done;
        } catch (error) {
          this.log.warn("visible project warm-up failed", { root: item.root, error: describe(error) });
        }
      }
    } finally {
      this.warming = false;
    }
  }

  /**
   * Statistics for the panel: reads the small summary cache or summarizes small
   * databases inline; large uncached databases are queued to the background
   * worker and reported as pending in the meantime, keeping the host responsive.
   */
  private summaryOf(projectDir: string): IndexSummary {
    const summary = readIndexSummary(projectDir, { syncMaxBytes: this.syncSummaryMaxBytes });
    if (summary.statsPending) this.queueSummary(projectDir);
    return summary;
  }

  private queueSummary(projectDir: string): void {
    if (!this.summaryWorkerPath) return;
    if (this.summaryInFlight === projectDir || this.summaryQueue.includes(projectDir)) return;
    const failedAt = this.summaryFailedAt.get(projectDir);
    if (failedAt !== undefined && Date.now() - failedAt < SUMMARY_FAILURE_COOLDOWN_MS) return;
    this.summaryQueue.push(projectDir);
    this.pumpSummaryWorker();
  }

  private pumpSummaryWorker(): void {
    if (this.summaryInFlight !== null || this.summaryQueue.length === 0) return;
    if (!this.summaryWorkerPath) {
      this.summaryQueue.length = 0;
      return;
    }
    const worker = this.ensureSummaryWorker();
    if (!worker) {
      this.summaryQueue.length = 0;
      return;
    }
    const projectDir = this.summaryQueue.shift()!;
    this.summaryInFlight = projectDir;
    try {
      worker.postMessage({ projectDir });
    } catch (error) {
      this.log.warn("summary worker post failed", { projectDir, error: describe(error) });
      this.summaryFailedAt.set(projectDir, Date.now());
      this.summaryInFlight = null;
      this.dropSummaryWorker(worker);
      this.pumpSummaryWorker();
    }
  }

  private ensureSummaryWorker(): Worker | null {
    if (this.summaryWorker) return this.summaryWorker;
    if (!this.summaryWorkerPath) return null;
    let worker: Worker;
    try {
      worker = new Worker(this.summaryWorkerPath);
    } catch (error) {
      this.log.warn("summary worker start failed", { error: describe(error) });
      return null;
    }
    worker.on("message", (message: SummaryWorkerMessage) => {
      // A terminated worker may still have a message queued; ignore anything that is not the current one.
      if (this.summaryWorker !== worker) return;
      const projectDir = typeof message?.projectDir === "string" ? message.projectDir : this.summaryInFlight;
      if (projectDir) {
        if (message?.ok === false) {
          this.summaryFailedAt.set(projectDir, Date.now());
          if (message.error) this.log.warn("summary worker failed", { projectDir, error: message.error });
        } else {
          this.summaryFailedAt.delete(projectDir);
        }
      }
      this.summaryInFlight = null;
      this.pumpSummaryWorker();
    });
    worker.on("error", (error) => {
      if (this.summaryWorker !== worker) return;
      this.log.warn("summary worker error", { error: describe(error) });
      this.dropSummaryWorker(worker);
      this.pumpSummaryWorker();
    });
    worker.on("exit", (code) => {
      if (this.summaryWorker !== worker) return;
      this.summaryWorker = null;
      if (this.summaryInFlight !== null) {
        this.summaryFailedAt.set(this.summaryInFlight, Date.now());
        this.summaryInFlight = null;
      }
      if (code !== 0) this.log.warn("summary worker exited", { code });
      this.pumpSummaryWorker();
    });
    worker.unref?.();
    this.summaryWorker = worker;
    return worker;
  }

  private dropSummaryWorker(worker: Worker): void {
    const current = this.summaryWorker === worker;
    if (current) this.summaryWorker = null;
    if (current && this.summaryInFlight !== null) {
      this.summaryFailedAt.set(this.summaryInFlight, Date.now());
      this.summaryInFlight = null;
    }
    try {
      void worker.terminate();
    } catch {
      // already terminated
    }
  }

  list(currentWorkspaces: CurrentWorkspace[] = []): AdminProject[] {
    const settings = readSettings(this.dataDir);
    const entries = new Map<string, Entry>();
    const byRoot = new Map<string, Entry[]>();
    const addRoot = (entry: Entry, root: string): void => {
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      if (!owners.includes(entry)) owners.push(entry);
      byRoot.set(compare, owners);
    };

    // 1. ZCode projects and all their source folders.
    for (const project of readZcodeProjects(this.projectDbPath)) {
      const entry = zcodeEntry(project);
      if (!entry) continue;
      entries.set(entry.key, entry);
      for (const item of entry.roots) addRoot(entry, item.root);
    }

    // 2. Previously opened folders from the plugin registry (associate with a project when possible).
    for (const reg of readRegistry(this.dataDir)) {
      const root = normalizeRoot(reg.root);
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      if (owners.length > 0) {
        const primaryOwners = owners.filter((entry) =>
          entry.roots.some((item) => item.isPrimary && rootCompareKey(item.root) === compare),
        );
        for (const entry of primaryOwners.length > 0 ? primaryOwners : owners) {
          entry.registered = true;
          if (reg.lastOpened && (!entry.lastOpened || reg.lastOpened > entry.lastOpened)) entry.lastOpened = reg.lastOpened;
        }
        continue;
      }
      const rootKey = projectKey(root);
      const key = `folder:${rootKey}`;
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          projectId: null,
          name: basename(root),
          roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
          root,
          indexKey: rootKey,
          registered: false,
          lastOpened: null,
          legacy: false,
          current: false,
          focused: false,
        };
        entries.set(key, entry);
        addRoot(entry, root);
      }
      entry.registered = true;
      if (reg.lastOpened && (!entry.lastOpened || reg.lastOpened > entry.lastOpened)) entry.lastOpened = reg.lastOpened;
    }

    // 3. Workspaces currently open in ZCode (even before their first index exists).
    for (const workspace of currentWorkspaces) {
      if (!workspace.root) continue;
      let root: string;
      try {
        root = normalizeRoot(workspace.root);
      } catch {
        continue;
      }
      const compare = rootCompareKey(root);
      const owners = byRoot.get(compare) ?? [];
      const primaryOwners = owners.filter((entry) =>
        entry.roots.some((item) => item.isPrimary && rootCompareKey(item.root) === compare),
      );
      const targets = primaryOwners.length > 0 ? primaryOwners : owners.length === 1 ? owners : [];
      if (targets.length > 0) {
        for (const entry of targets) {
          entry.current = true;
          if (workspace.focused === true) entry.focused = true;
        }
        continue;
      }
      const rootKey = projectKey(root);
      const key = `folder:${rootKey}`;
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          key,
          projectId: null,
          name: basename(root),
          roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
          root,
          indexKey: rootKey,
          registered: false,
          lastOpened: null,
          legacy: false,
          current: false,
          focused: false,
        };
        entries.set(key, entry);
        addRoot(entry, root);
      }
      entry.current = true;
      if (workspace.focused === true) entry.focused = true;
    }

    // 4. Index directories that no longer map to a known project or folder.
    const ownedIndexKeys = new Set([...entries.values()].map((entry) => entry.indexKey));
    let dirs: string[] = [];
    try {
      dirs = readdirSync(join(this.dataDir, "projects"), { withFileTypes: true })
        .filter((item) => item.isDirectory())
        .map((item) => item.name);
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      if (ownedIndexKeys.has(dir)) continue;
      const projectDir = projectDirOf(this.dataDir, dir);
      const summary = this.summaryOf(projectDir);
      const root = summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      entries.set(`legacy:${dir}`, {
        key: `legacy:${dir}`,
        projectId: null,
        name: root ? basename(root) : dir,
        roots: root ? [{ root, key: projectKey(root), isPrimary: true, exists: isDirectory(root) }] : [],
        root,
        indexKey: dir,
        registered: false,
        lastOpened: null,
        legacy: true,
        current: false,
        focused: false,
      });
    }

    const projects: AdminProject[] = [];
    for (const entry of entries.values()) {
      const projectDir = projectDirOf(this.dataDir, entry.indexKey);
      const summary = this.summaryOf(projectDir);
      const running = this.jobs.get(entry.key);
      const job = running ? cloneJob(running.snapshot) : cloneJobOrNull(this.lastJobs.get(entry.key));
      const stats: IndexSummary =
        job && job.status === "running"
          ? {
              ...summary,
              exists: true,
              filesTotal: job.filesDiscovered || summary.filesTotal,
              filesIndexed: job.filesIndexed,
              filesPending: job.filesPending,
              filesFailed: job.filesFailed,
              symbols: job.symbols,
              refs: job.refs,
              docSections: job.docSections,
            }
          : summary;
      const rootKeys = entry.roots.map((item) => item.key);
      const enabled = entry.projectId
        ? projectEnabledFromSettings(settings, entry.projectId, rootKeys)
        : entry.roots[0]
          ? projectEnabledFromSettings(settings, null, [entry.roots[0].key])
          : true;
      projects.push({
        key: entry.key,
        projectId: entry.projectId,
        name: entry.name,
        roots: entry.roots,
        root: entry.root,
        enabled,
        current: entry.current,
        focused: entry.focused,
        registered: entry.registered,
        lastOpened: entry.lastOpened,
        legacy: entry.legacy,
        indexExists: summary.exists,
        pendingDelete: Boolean(readControlCommand(projectDir)),
        stats,
        job,
      });
    }
    projects.sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1;
      if (a.current !== b.current) return a.current ? -1 : 1;
      const aRunning = a.job?.status === "running";
      const bRunning = b.job?.status === "running";
      if (aRunning !== bRunning) return aRunning ? -1 : 1;
      if (a.legacy !== b.legacy) return a.legacy ? 1 : -1;
      const aOpened = a.lastOpened ?? "";
      const bOpened = b.lastOpened ?? "";
      if (aOpened !== bOpened) return bOpened.localeCompare(aOpened);
      return a.name.localeCompare(b.name);
    });
    return projects;
  }

  async setEnabled(key: string, enabled: boolean): Promise<{ key: string; enabled: boolean }> {
    const entry = this.resolveEntry(key);
    if (entry.projectId) {
      setProjectEnabledFor(
        this.dataDir,
        { projectId: entry.projectId, roots: entry.roots.map((item) => item.root).filter(Boolean) },
        enabled,
      );
    } else if (entry.roots[0]) {
      setProjectEnabledFor(this.dataDir, { projectId: null, roots: [entry.roots[0].root] }, enabled);
    }
    if (!enabled) await this.cancelJob(entry.key);
    this.setVisibleWorkspaces(this.workspaces);
    return { key: entry.key, enabled };
  }

  startUpdate(key: string): JobSnapshot {
    const entry = this.resolveEntry(key);
    const running = this.jobs.get(entry.key);
    if (running) return cloneJob(running.snapshot);
    const roots = entry.roots.map((item) => item.root).filter(Boolean);
    if (roots.length === 0) throw new Error("This project has no source folders.");
    if (!roots.some(isDirectory)) {
      throw new Error(`None of the project's source folders exist: ${roots.join(", ")}`);
    }
    const snapshot: JobSnapshot = {
      key: entry.key,
      status: "running",
      phase: "starting",
      startedAt: Date.now(),
      finishedAt: null,
      filesDiscovered: 0,
      filesIndexed: 0,
      filesPending: 0,
      filesFailed: 0,
      symbols: 0,
      refs: 0,
      docSections: 0,
      progress: null,
      error: null,
    };
    const job: RunningJob = { snapshot, cancelled: false, pipeline: null, done: Promise.resolve() };
    this.jobs.set(entry.key, job);
    this.lastJobs.delete(entry.key);
    job.done = this.runUpdate(job, entry);
    return cloneJob(snapshot);
  }

  async deleteProject(key: string): Promise<{ key: string; deleted: boolean; pending: boolean; error?: string }> {
    const entry = this.resolveEntry(key);
    await this.setEnabled(entry.key, false);
    this.lastJobs.delete(entry.key);
    const projectDir = projectDirOf(this.dataDir, entry.indexKey);
    const result = deleteIndexFiles(projectDir);
    if (result.ok) {
      clearControlCommand(projectDir);
      this.log.info("deleted project index", { key: entry.key, projectDir });
      return { key: entry.key, deleted: true, pending: false };
    }
    // A live session still holds the database open (typical on Windows): ask the
    // MCP processes to delete after they close their handle.
    writeControlCommand(projectDir, "delete");
    this.log.info("deferred project index delete", { key: entry.key, projectDir, error: result.error });
    return { key: entry.key, deleted: false, pending: true, error: result.error };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.visible.clear();
    this.workspaces = [];
    for (const job of this.jobs.values()) job.cancelled = true;
    this.summaryQueue.length = 0;
    const worker = this.summaryWorker;
    this.summaryWorker = null;
    this.summaryInFlight = null;
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // already exited
      }
    }
    await Promise.all([...this.jobs.values()].map((job) => job.done.catch(() => undefined)));
  }

  private resolveEntry(key: string): Entry {
    const normalized = requireKey(key);
    if (normalized.startsWith("zcode:")) {
      const projectId = normalized.slice("zcode:".length);
      const project = readZcodeProjects(this.projectDbPath).find((item) => item.id === projectId);
      const entry = project ? zcodeEntry(project) : undefined;
      if (!entry) throw new Error(`Unknown ZCode project: ${projectId}`);
      return entry;
    }
    if (normalized.startsWith("folder:")) {
      const rootKey = normalized.slice("folder:".length);
      const reg = readRegistry(this.dataDir).find((item) => item.key === rootKey);
      const summary = this.summaryOf(projectDirOf(this.dataDir, rootKey));
      const root = reg ? normalizeRoot(reg.root) : summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      if (!root) throw new Error(`Unknown folder project: ${normalized}. Open it once in ZCode first.`);
      return {
        key: normalized,
        projectId: null,
        name: basename(root),
        roots: [{ root, key: rootKey, isPrimary: true, exists: isDirectory(root) }],
        root,
        indexKey: rootKey,
        registered: Boolean(reg),
        lastOpened: reg?.lastOpened ?? null,
        legacy: false,
        current: false,
        focused: false,
      };
    }
    if (normalized.startsWith("legacy:")) {
      const dir = normalized.slice("legacy:".length);
      const summary = this.summaryOf(projectDirOf(this.dataDir, dir));
      const root = summary.projectRoot ? normalizeRoot(summary.projectRoot) : "";
      return {
        key: normalized,
        projectId: null,
        name: root ? basename(root) : dir,
        roots: root ? [{ root, key: projectKey(root), isPrimary: true, exists: isDirectory(root) }] : [],
        root,
        indexKey: dir,
        registered: false,
        lastOpened: null,
        legacy: true,
        current: false,
        focused: false,
      };
    }
    throw new Error(`Unknown project: ${normalized}`);
  }

  private async cancelJob(key: string): Promise<void> {
    const job = this.jobs.get(key);
    if (!job) return;
    job.cancelled = true;
    try {
      await job.done;
    } catch {
      // runUpdate handles its own errors
    }
  }

  private async runUpdate(job: RunningJob, entry: Entry): Promise<void> {
    const key = job.snapshot.key;
    const projectDir = projectDirOf(this.dataDir, entry.indexKey);
    const roots = entry.roots.map((item) => normalizeRoot(item.root)).filter(Boolean);
    const primary = normalizeRoot(entry.root || roots[0]!);
    const extraRoots = roots.filter((root) => root !== primary);
    let pipeline: IndexPipeline | null = null;
    try {
      pipeline = await IndexPipeline.open({
        root: primary,
        extraRoots,
        storePath: join(projectDir, "index.sqlite"),
        lockPath: join(projectDir, "index.lock"),
        workerPath: this.workerPath,
        log: this.log,
      });
      job.pipeline = pipeline;
      if (job.cancelled) return;
      // open() already started a fresh scan. A second scan here would walk every root twice.
      await pipeline.ensureFresh({ maxWaitMs: 0 });
      const deadline = Date.now() + UPDATE_TIMEOUT_MS;
      let lastPump = 0;
      while (!job.cancelled) {
        const status = pipeline.status();
        const counts = pipeline.store.counts();
        job.snapshot.filesDiscovered = counts.files;
        job.snapshot.filesIndexed = counts.indexed;
        job.snapshot.filesPending = counts.pending;
        job.snapshot.filesFailed = counts.failed;
        job.snapshot.symbols = counts.symbols;
        job.snapshot.refs = counts.refs;
        job.snapshot.docSections = counts.sections;
        job.snapshot.progress = status.indexing
          ? { done: status.indexing.done, total: status.indexing.total, filesPerSecond: status.indexing.filesPerSecond }
          : null;
        job.snapshot.phase = status.error ? "error" : status.state === "ready" && counts.pending > 0 ? "waiting" : status.state;
        if (status.error) throw new Error(status.error);
        if (counts.pending === 0 && !status.indexing && status.state !== "scanning") break;
        if (Date.now() > deadline) throw new Error("Indexing did not finish within 10 minutes");
        if (!status.indexing && status.lock !== "self" && Date.now() - lastPump >= 750) {
          lastPump = Date.now();
          pipeline.pump();
        }
        await delay(JOB_POLL_MS);
      }
    } catch (error) {
      if (!job.cancelled) {
        job.snapshot.status = "error";
        job.snapshot.phase = "error";
        job.snapshot.error = describe(error);
        this.log.error("admin update failed", { key, error: describe(error) });
      }
    } finally {
      const current = job.pipeline;
      job.pipeline = null;
      if (current) {
        try {
          await current.close();
        } catch (error) {
          this.log.warn("closing admin pipeline failed", { key, error: describe(error) });
          try {
            current.disposeSync();
          } catch {
            // already disposed
          }
        }
      }
      if (this.jobs.get(key) === job) this.jobs.delete(key);
      // A client seeing "done" must be able to start another update immediately.
      if (job.cancelled) {
        this.lastJobs.delete(key);
      } else {
        if (job.snapshot.status === "running") {
          job.snapshot.status = "done";
          job.snapshot.phase = "ready";
        }
        job.snapshot.finishedAt = Date.now();
        job.snapshot.progress = null;
        this.lastJobs.set(key, cloneJob(job.snapshot));
      }
    }
  }
}

function requireKey(key: string): string {
  const normalized = typeof key === "string" ? key.trim() : "";
  if (!normalized || normalized.length > 200) throw new Error("Invalid project key");
  return normalized;
}

function cloneJob(job: JobSnapshot): JobSnapshot {
  return { ...job, progress: job.progress ? { ...job.progress } : null };
}

function cloneJobOrNull(job: JobSnapshot | undefined): JobSnapshot | null {
  return job ? cloneJob(job) : null;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
