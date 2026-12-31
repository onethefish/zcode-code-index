import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOST_TOOLS, latency, TOOLS, turnKey } from "./common.js";
import { familyUsage } from "./families.js";
import { navigationUsage, type Observations } from "./navigation.js";

type LocalLink = { salt: string; turns: Set<string>; observations?: Observations };

function failure(error: unknown) {
  const code = (error as { errcode?: number }).errcode;
  if (code === 5 || code === 6) return "busy";
  if (code === 1 || code === 17) return "schema";
  return "unavailable";
}

function volume() {
  return { calls: 0, measured: 0, bytes: null as number | null };
}

function addCall(target: ReturnType<typeof volume>, bytes: unknown) {
  target.calls++;
  if (typeof bytes === "number" && bytes >= 0) {
    target.measured++;
    target.bytes = (target.bytes ?? 0) + bytes;
  }
}

function counters() {
  return { ...volume(), completed: 0, errors: 0, cancelled: 0, other: 0, durations: [] as number[] };
}

function summarize({ durations, ...counts }: ReturnType<typeof counters>) {
  return { ...counts, ...latency(durations) };
}

const followUps = {
  Read: ["Read"], Grep: ["Grep"], Glob: ["Glob"],
  Shell: ["Bash", "Shell", "PowerShell"], Agent: ["Task", "Agent", "Explore"],
};

export function sessionDbPath() {
  return process.env.ZCODE_SESSION_DB_PATH?.trim() || join(homedir(), ".zcode", "cli", "db", "db.sqlite");
}

/** Snapshot of usage facts only. Never retry with a writable handle, even for WAL or older schemas. */
export function hostUsage(from: number, now: number, path = sessionDbPath(), local?: LocalLink) {
  let db: DatabaseSync | undefined;
  try {
    if (!statSync(path, { throwIfNoEntry: false })) return { error: "missing" } as const;
    db = new DatabaseSync(path, { readOnly: true, timeout: 200 });
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
    const report = aggregate(db, from, now, local);
    db.exec("COMMIT");
    return report;
  } catch (error) {
    return { error: failure(error) };
  } finally {
    db?.close();
  }
}

function aggregate(db: DatabaseSync, from: number, now: number, local?: LocalLink) {
  const toolNames = [...HOST_TOOLS.keys()];
  const args = [from, now, ...toolNames];
  const plugin = `WITH plugin AS (
    SELECT session_id, turn_id, tool_name, status, started_at, completed_at, duration_ms, output_bytes
    FROM tool_usage WHERE started_at BETWEEN ? AND ? AND tool_name IN (${toolNames.map(() => "?").join(",")})
  )`;
  const selected = `${plugin}, selected AS (
    SELECT session_id, turn_id, min(CASE WHEN status='completed' AND completed_at >= started_at THEN completed_at END) AS returned
    FROM plugin WHERE tool_name NOT GLOB '*__index_status' AND trim(session_id)<>'' AND trim(turn_id)<>''
    GROUP BY session_id, turn_id
  )`;
  const all = counters();
  const tools = new Map(TOOLS.map(name => [name, counters()]));
  const days = new Set<string>();
  const sessions = new Set<string>();
  let probes = 0, unlinked = 0;
  for (const row of db.prepare(plugin + " SELECT * FROM plugin").iterate(...args)) {
    const name = HOST_TOOLS.get(String(row.tool_name));
    if (!name) continue;
    if (name === "index_status") { probes++; continue; }
    for (const target of [all, tools.get(name)!]) {
      addCall(target, row.output_bytes);
      if (row.status === "completed") {
        target.completed++;
        if (typeof row.duration_ms === "number" && row.duration_ms >= 0) target.durations.push(row.duration_ms);
      } else if (row.status === "error") target.errors++;
      else if (row.status === "cancelled") target.cancelled++;
      else target.other++;
    }
    days.add(new Date(Number(row.started_at)).toDateString());
    const session = typeof row.session_id === "string" && row.session_id.trim();
    if (session) sessions.add(session);
    if (!session || typeof row.turn_id !== "string" || !row.turn_id.trim()) unlinked++;
  }

  let turns = 0, eligible = 0, shared = 0;
  const observed = new Map<string, string[]>();
  for (const { session_id, turn_id, returned } of db.prepare(selected + " SELECT * FROM selected").iterate(...args)) {
    turns++;
    if (typeof returned === "number" && returned <= now) eligible++;
    const key = local && turnKey(local.salt, session_id, turn_id);
    if (key && local?.turns.has(key)) {
      shared++;
      if (local.observations?.has(key)) {
        const ids = observed.get(String(session_id)) ?? [];
        ids.push(String(turn_id));
        observed.set(String(session_id), ids);
      }
    }
  }

  // Compare the two sources separately. A join between model rows and tool rows would multiply totals.
  const one = (sql: string) => {
    try {
      return db.prepare(selected + sql).get(...args);
    } catch (error) {
      if (failure(error) === "schema") return null;
      throw error;
    }
  };
  const hasDuration = db.prepare("PRAGMA table_info(turn_usage)").all().some(column => column.name === "duration_ms");
  const usage = one(`
    SELECT count(*) AS matched, count(*) FILTER (WHERE status='completed') AS completed,
      sum(model_request_count) AS requests, sum(tool_call_count) AS tools,
      sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cache_read_input_tokens) AS cached,
      sum(computed_total_tokens) AS tokens,
      ${hasDuration ? "sum(duration_ms) AS duration, count(duration_ms) AS timed" : "NULL AS duration, 0 AS timed"}
    FROM selected JOIN turn_usage USING(session_id,turn_id)`);
  const models = one(`, per_turn AS (
    SELECT session_id, turn_id, count(*) AS requests, sum(computed_total_tokens) AS tokens
    FROM selected JOIN model_usage USING(session_id,turn_id) WHERE query_source='main_turn'
    GROUP BY session_id,turn_id)
    SELECT count(*) AS matched, sum(requests) AS requests, sum(tokens) AS tokens FROM per_turn`);

  const groups = Object.entries(followUps).flatMap(([name, tools]) => tools.map(tool => [name, tool]));
  const follow = db.prepare(`${selected}, groups(name, tool_name) AS (VALUES ${groups.map(() => "(?,?)").join(",")}),
    per_turn AS (
      SELECT g.name, count(*) AS calls, count(t.output_bytes) AS measured, sum(t.output_bytes) AS bytes
      FROM selected s JOIN tool_usage t USING (session_id, turn_id)
      JOIN groups g ON g.tool_name=t.tool_name
      WHERE t.started_at BETWEEN s.returned AND ?
      GROUP BY s.session_id, s.turn_id, g.name
    )
    SELECT name, count(*) AS turns, sum(calls) AS calls, sum(measured) AS measured, sum(bytes) AS bytes
    FROM per_turn GROUP BY name`).all(...args, ...groups.flat(), now);
  const later = Object.keys(followUps).map(name => follow.find(r => r.name === name) ?? { name, turns: 0, ...volume() });

  // Optional projections fail independently on older or incompatible host schemas.
  let families = null, navigation = null;
  try { families = familyUsage(db, from, now, sessions); } catch { /* no reliable relationship or request fields */ }
  if (observed.size && local?.observations) {
    try { navigation = navigationUsage(db, from, now, observed, local.salt, local.observations); }
    catch { /* no usable tool metadata */ }
  }
  return {
    error: null, ...summarize(all), days: days.size, sessions: sessions.size, turns, probes, unlinked, eligible,
    shared: local ? shared : null, tools: [...tools].map(([name, counts]) => ({ name, ...summarize(counts) })),
    usage, models, later, families, navigation,
  };
}
