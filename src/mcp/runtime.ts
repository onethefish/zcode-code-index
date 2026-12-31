import { statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { clearControlCommand, deleteIndexFiles, readControlCommand } from "../index/control.js";
import { IndexPipeline } from "../index/pipeline.js";
import { resolveProjectForRoot, projectIndexSignature, type ResolvedProject } from "../projects/context.js";
import type { Logger } from "../util/log.js";
import { normalizeRoot } from "../util/paths.js";

const MAINTAIN_INTERVAL_MS = 2_000;

export interface RuntimeOptions {
  /** Override for ZCode's project database (tests / unusual installs). */
  projectDbPath?: string;
}

/**
 * Owns the optional index pipeline of one MCP session. A session belongs to a ZCode
 * project (which may have several source folders); the project-level switch decides
 * whether indexing runs, and the pipeline covers every source folder of the project.
 * The pipeline starts in the background with the session and closes when the
 * user switches the project off or requests a delete from the Index Manager console.
 * All state transitions are serialized so tool calls and background maintenance
 * cannot open/close the database at the same time.
 */
export class ProjectRuntime {
  private resolution: ResolvedProject;
  private pipeline: IndexPipeline | null = null;
  private pipelineConfig: string | null = null;
  private opening: Promise<IndexPipeline> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    readonly root: string,
    readonly dataDir: string,
    private readonly log: Logger,
    private readonly options: RuntimeOptions = {},
  ) {
    this.resolution = this.resolve();
  }

  /** Directory holding this project's index (changes if ZCode project roots/primary change). */
  get projectDir(): string {
    return join(this.dataDir, "projects", this.resolution.indexKey);
  }

  get projectResolution(): ResolvedProject {
    return this.resolution;
  }

  /** Periodically picks up setting changes, project-root edits and delete requests. */
  startWatching(): void {
    if (this.timer || this.disposed) return;
    // Do not wait for tools/call (or block the MCP handshake on a cold scan).
    void this.maintain();
    this.timer = setInterval(() => {
      void this.maintain();
    }, MAINTAIN_INTERVAL_MS);
    this.timer.unref?.();
  }

  isEnabled(): boolean {
    return this.resolve().enabled;
  }

  /** Returns the open pipeline when indexing is enabled for this project, else null. */
  pipelineForTool(): Promise<IndexPipeline | null> {
    return this.serialize(() => this.reconcile(false));
  }

  private async reconcile(background: boolean): Promise<IndexPipeline | null> {
    if (this.disposed) return null;
    const resolved = this.resolve();
    this.resolution = resolved;
    if (!(await this.applyControl(resolved))) return null;
    if (!resolved.enabled || (this.pipeline && this.pipelineConfig !== projectIndexSignature(resolved))) {
      await this.closePipeline();
    }
    if (this.disposed || !resolved.enabled) return null;
    if (background && !this.pipeline) {
      // A host probing MCP capabilities without a workspace can inherit a generic cwd.
      if (!resolved.projectId && (resolved.root === homedir() || dirname(resolved.root) === resolved.root)) return null;
      if (!statSync(resolved.root, { throwIfNoEntry: false })?.isDirectory()) return null;
    }
    return this.openPipeline(resolved);
  }

  /** Warm up at startup, on re-enable and on changes to the project's source folders. */
  async maintain(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.serialize(() => this.reconcile(true));
    } catch (error) {
      this.log.warn("runtime maintenance failed", { error: describe(error) });
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopTimer();
    await this.serialize(() => this.closePipeline());
  }

  disposeSync(): void {
    this.disposed = true;
    this.stopTimer();
    try {
      this.pipeline?.disposeSync();
    } catch {
      // already closed
    }
    this.pipeline = null;
    this.pipelineConfig = null;
  }

  private resolve(): ResolvedProject {
    return resolveProjectForRoot(this.root, this.dataDir, { projectDbPath: this.options.projectDbPath });
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private openPipeline(resolved: ResolvedProject): Promise<IndexPipeline> {
    if (this.pipeline) return Promise.resolve(this.pipeline);
    if (this.opening) return this.opening;
    const projectDir = join(this.dataDir, "projects", resolved.indexKey);
    const primary = normalizeRoot(resolved.primaryRoot ?? this.root);
    const extraRoots = resolved.roots
      .map((entry) => normalizeRoot(entry))
      .filter((entry) => entry !== primary);
    const signature = projectIndexSignature(resolved);
    const storePath = join(projectDir, "index.sqlite");
    const lockPath = join(projectDir, "index.lock");
    this.opening = IndexPipeline.open({ root: primary, extraRoots, storePath, lockPath, log: this.log })
      .then((pipeline) => {
        this.pipeline = pipeline;
        this.pipelineConfig = signature;
        return pipeline;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  private async closePipeline(): Promise<void> {
    if (this.opening) {
      await this.opening.catch(() => undefined);
    }
    const pipeline = this.pipeline;
    this.pipeline = null;
    this.pipelineConfig = null;
    if (!pipeline) return;
    try {
      await pipeline.close();
    } catch (error) {
      this.log.warn("closing pipeline failed", { error: describe(error) });
      try {
        pipeline.disposeSync();
      } catch {
        // already disposed
      }
    }
  }

  private async applyControl(resolved: ResolvedProject): Promise<boolean> {
    const projectDir = join(this.dataDir, "projects", resolved.indexKey);
    const command = readControlCommand(projectDir);
    if (!command) return true;
    this.log.info("applying index control request", { id: command.id, action: command.action });
    await this.closePipeline();
    const result = deleteIndexFiles(projectDir);
    if (!result.ok) {
      this.log.warn("control request could not remove every index file", { error: result.error });
      return false;
    }
    clearControlCommand(projectDir, command.id);
    return !readControlCommand(projectDir);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
