import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DAY, record, turnKey, type Tool } from "./common.js";
import { classify, FollowThrough } from "./results.js";

export const RETENTION = 7 * DAY;
export const QUESTIONS = ["definition", "reference", "flow", "docs", "other"] as const;
export type Question = typeof QUESTIONS[number];
export const HOOKS = ["session", "prompt", "attempt", "statusAttempt", "dispatch", "agentGuide", "repeat", "large"] as const;
type Hook = typeof HOOKS[number];
type Settings = { enabled: number; salt: string; generation: string; since?: number };
const usagePath = (dir: string) => join(dir, "usage.sqlite");

function settings(db: DatabaseSync): Settings {
  const row = db.prepare("SELECT * FROM usage_settings WHERE id=1").get();
  if (!row || typeof row.salt !== "string" || typeof row.generation !== "string") throw new Error("usage settings unavailable");
  return row as Settings;
}

/** Only a view action may initialize storage. Rotate the generation to invalidate pending writes and in-memory matches. */
export function changeUsage(dir: string, action: boolean | "clear"): void {
  const path = usagePath(dir);
  if (action !== true && !existsSync(path)) return;
  let db: DatabaseSync | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    const fresh = !existsSync(path);
    db = new DatabaseSync(path, { timeout: 300 });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    if (fresh) {
      db.exec(`
        CREATE TABLE usage_settings (id INTEGER PRIMARY KEY, enabled INTEGER, salt TEXT, generation TEXT);
        CREATE TABLE events (
          at INTEGER, turn TEXT, scope TEXT, name TEXT, outcome TEXT, duration INTEGER, bytes INTEGER,
          truncated INTEGER, partial INTEGER, stale INTEGER, trackable INTEGER, recovered INTEGER, member INTEGER,
          enabled INTEGER, guided INTEGER
        ) STRICT;
        CREATE INDEX events_at ON events(at);
      `);
      db.prepare("INSERT INTO usage_settings VALUES (1, 0, ?, ?)").run(randomUUID(), randomUUID());
    }
    // Older stores gain this boundary only on a user action. Never migrate during a tool call.
    const previous = settings(db);
    if (!("since" in previous)) db.exec("ALTER TABLE usage_settings ADD COLUMN since INTEGER");
    if (action === "clear") {
      db.exec("DELETE FROM events");
      db.prepare("UPDATE usage_settings SET salt=?, generation=?, since=? WHERE id=1").run(randomUUID(), randomUUID(), Date.now());
    } else {
      db.prepare("UPDATE usage_settings SET enabled=?, generation=?, since=? WHERE id=1")
        .run(Number(action), randomUUID(), previous.enabled && action && previous.since || Date.now());
      prune(db);
    }
    db.exec("COMMIT");
  } catch {
    throw new Error("Usage storage unavailable");
  } finally {
    db?.close();
  }
}

function prune(db: DatabaseSync) {
  db.prepare("DELETE FROM events WHERE at < ?").run(Date.now() - RETENTION);
}

export function readUsage<T>(dir: string, read: (db: DatabaseSync, config: Settings) => T, timeout = 100): T | undefined {
  const path = usagePath(dir);
  if (!existsSync(path)) return undefined;
  const db = new DatabaseSync(path, { readOnly: true, timeout });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    return read(db, settings(db));
  } finally {
    db.close();
  }
}

function write(dir: string, append: (db: DatabaseSync, config: Settings) => void) {
  let db: DatabaseSync | undefined;
  try {
    const path = usagePath(dir);
    if (!existsSync(path)) return;
    db = new DatabaseSync(path, { timeout: 15 });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    const config = settings(db);
    if (config.enabled !== 1) return;
    prune(db);
    append(db, config);
    db.exec("COMMIT");
  } catch {
    // Best effort. Never send analytics failures to the MCP channel, hook output or log.
  } finally {
    db?.close();
  }
}

export function recordHook(
  dir: string, payload: Record<string, unknown>, event: Hook,
  enabled = true, guided = false, question?: Question,
) {
  write(dir, (db, config) => {
    const turn = turnKey(config.salt, payload.sessionId ?? payload.session_id, payload.turnId ?? payload.turn_id);
    db.prepare("INSERT INTO events(at,turn,name,outcome,enabled,guided) VALUES (?,?,?,?,?,?)")
      .run(Date.now(), turn, event, question ?? null, Number(enabled), Number(guided));
  });
}

export class UsageRecorder {
  private readonly follow = new FollowThrough();
  private generation?: string;
  constructor(private readonly dir: string) {}

  begin(tool: Tool, meta: unknown) {
    try {
      const config = readUsage(this.dir, (_db, config) => config, 0);
      if (this.generation !== config?.generation) {
        this.follow.clear();
        this.generation = config?.generation;
      }
      if (config?.enabled !== 1) return;
      const flat = record(meta);
      const nested = record(flat?.["com.zcode/request-context"]);
      // Never splice IDs from conflicting contexts. ZCode normally supplies the same pair twice.
      const context = nested?.session_id != null || nested?.turn_id != null ? nested : flat;
      const turn = turnKey(config.salt, context?.session_id, context?.turn_id);
      const runtime = nested?.runtime_scope ?? flat?.runtime_scope;
      const scope = runtime === "main" || runtime === "subagent" ? runtime : "unknown";
      const started = performance.now();
      return (value: unknown, text: string, failed = false) => {
        try {
          if (config.generation !== this.generation) return;
          const duration = Math.round(performance.now() - started);
          const at = Date.now();
          const outcome = classify(tool, value, failed);
          const result = record(value) ?? {};
          const index = record(result.index);
          const truncated = result.truncated === true || record(result.calls)?.truncated === true || result.outlineTruncated === true;
          const key = turn ? config.generation + scope + turn : null;
          const proof = tool === "read_symbol" ? this.follow.observe(key, outcome, result, started, at) : undefined;
          const fields = [
            at, turn, scope, tool, outcome, duration, Buffer.byteLength(text), Number(truncated),
            Number(index?.partial === true), Number(index?.stale === true),
            Number(!!proof?.trackable), proof?.recovered ?? 0, proof?.member ?? 0,
          ];
          this.enqueue(config.generation, fields);
        } catch {
          // Even an unrecognized return shape must not change the tool reply.
        }
      };
    } catch {
      return undefined;
    }
  }

  // Schedule only the whitelisted scalars after the reply. A clear or switch while the tool ran wins.
  private enqueue(generation: string, fields: (number | string | null)[]) {
    setImmediate(() => write(this.dir, (db, config) => {
      if (config.generation !== generation) return;
      db.prepare(`INSERT INTO events(at,turn,scope,name,outcome,duration,bytes,truncated,partial,stale,trackable,recovered,member)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...fields);
    }));
  }
}
