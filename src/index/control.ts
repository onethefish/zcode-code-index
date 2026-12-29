import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "../util/atomic.js";

/**
 * Cross-process control channel between the extension console and the per-session
 * MCP processes. A delete that cannot unlink the SQLite file while a session holds
 * it open is left as a command here; each MCP process polls and performs it after
 * closing its own handle (and keeps the pipeline closed while the project is off).
 */
export interface ControlCommand {
  id: string;
  action: "delete";
  ts: number;
}

export const CONTROL_FILE = "control.json";

/** Files owned by the index inside `projects/<key>/`. */
export const INDEX_FILES = ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", "index.lock"];

export function controlPath(projectDir: string): string {
  return join(projectDir, CONTROL_FILE);
}

export function readControlCommand(projectDir: string): ControlCommand | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(controlPath(projectDir), "utf8").replace(/^\uFEFF/, ""));
    if (typeof raw !== "object" || raw === null) return undefined;
    const value = raw as Record<string, unknown>;
    if (typeof value.id !== "string" || !value.id || value.action !== "delete") return undefined;
    return { id: value.id, action: "delete", ts: typeof value.ts === "number" ? value.ts : 0 };
  } catch {
    return undefined;
  }
}

export function writeControlCommand(projectDir: string, action: ControlCommand["action"]): ControlCommand {
  const command: ControlCommand = { id: randomUUID(), action, ts: Date.now() };
  writeFileAtomicSync(controlPath(projectDir), `${JSON.stringify(command)}\n`);
  return command;
}

/** Removes the command file, or only when it still holds the command with this id. */
export function clearControlCommand(projectDir: string, id?: string): void {
  if (id !== undefined) {
    const current = readControlCommand(projectDir);
    if (current && current.id !== id) return;
  }
  try {
    rmSync(controlPath(projectDir), { force: true });
  } catch {
    // A leftover marker is harmless: it is idempotent and retried by MCP processes.
  }
}

/** Best-effort removal of the SQLite files and lock. Reports the first failure (usually EBUSY on Windows). */
export function deleteIndexFiles(projectDir: string): { ok: boolean; error?: string } {
  let firstError: string | undefined;
  for (const name of INDEX_FILES) {
    try {
      rmSync(join(projectDir, name), { force: true });
    } catch (error) {
      if (!firstError) {
        const code = (error as NodeJS.ErrnoException).code;
        firstError = `${name}: ${code ?? (error instanceof Error ? error.message : String(error))}`;
      }
    }
  }
  return firstError ? { ok: false, error: firstError } : { ok: true };
}
