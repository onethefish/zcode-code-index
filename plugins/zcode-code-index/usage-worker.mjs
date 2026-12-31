import { createRequire as __zcodeCreateRequire } from 'node:module'; const require = __zcodeCreateRequire(import.meta.url);

// src/usage/worker.ts
import { parentPort, workerData } from "node:worker_threads";

// src/usage/common.ts
import { createHmac } from "node:crypto";
var DAY = 864e5;
var TOOLS = [
  "search_text",
  "search_file",
  "search_docs",
  "search_symbol",
  "read_symbol",
  "find_references",
  "analyze_calls",
  "get_symbol_at",
  "get_file_structure"
];
var PREFIXES = ["mcp__plugin_zcode-code-index_code-index__", "mcp__code-index__"];
var HOST_TOOLS = /* @__PURE__ */ new Map();
for (const prefix of PREFIXES) {
  for (const tool of [...TOOLS, "index_status"]) HOST_TOOLS.set(prefix + tool, tool);
}
function turnKey(salt, session, turn) {
  if (typeof session !== "string" || !session.trim() || typeof turn !== "string" || !turn.trim()) return null;
  return createHmac("sha256", salt).update(JSON.stringify([session, turn])).digest("hex");
}
function latency(samples) {
  samples.sort((a, b) => a - b);
  const n = samples.length;
  return {
    timed: n,
    median: n ? (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2 : null,
    p95: n ? samples[Math.ceil(n * 0.95) - 1] : null,
    max: samples.at(-1) ?? null
  };
}

// src/usage/host.ts
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
function failure(error) {
  const code = error.errcode;
  if (code === 5 || code === 6) return "busy";
  if (code === 1 || code === 17) return "schema";
  return "unavailable";
}
function volume() {
  return { calls: 0, measured: 0, bytes: null };
}
function addCall(target, bytes) {
  target.calls++;
  if (typeof bytes === "number" && bytes >= 0) {
    target.measured++;
    target.bytes = (target.bytes ?? 0) + bytes;
  }
}
function counters() {
  return { ...volume(), completed: 0, errors: 0, cancelled: 0, other: 0, durations: [] };
}
function summarize({ durations, ...counts2 }) {
  return { ...counts2, ...latency(durations) };
}
var followUps = {
  Read: ["Read"],
  Grep: ["Grep"],
  Glob: ["Glob"],
  Shell: ["Bash", "Shell", "PowerShell"],
  Agent: ["Task", "Agent", "Explore"]
};
function sessionDbPath() {
  return process.env.ZCODE_SESSION_DB_PATH?.trim() || join(homedir(), ".zcode", "cli", "db", "db.sqlite");
}
function hostUsage(from, now, path = sessionDbPath(), local) {
  let db;
  try {
    if (!statSync(path, { throwIfNoEntry: false })) return { error: "missing" };
    db = new DatabaseSync(path, { readOnly: true, timeout: 200 });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
    const report = aggregate(db, from, now, local);
    db.exec("COMMIT");
    return report;
  } catch (error) {
    return { error: failure(error) };
  } finally {
    db?.close();
  }
}
function aggregate(db, from, now, local) {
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
  const tools = new Map(TOOLS.map((name) => [name, counters()]));
  const days2 = /* @__PURE__ */ new Set();
  const sessions = /* @__PURE__ */ new Set();
  let probes = 0, unlinked = 0;
  for (const row of db.prepare(plugin + " SELECT * FROM plugin").iterate(...args)) {
    const name = HOST_TOOLS.get(String(row.tool_name));
    if (!name) continue;
    if (name === "index_status") {
      probes++;
      continue;
    }
    for (const target of [all, tools.get(name)]) {
      addCall(target, row.output_bytes);
      if (row.status === "completed") {
        target.completed++;
        if (typeof row.duration_ms === "number" && row.duration_ms >= 0) target.durations.push(row.duration_ms);
      } else if (row.status === "error") target.errors++;
      else if (row.status === "cancelled") target.cancelled++;
      else target.other++;
    }
    days2.add(new Date(Number(row.started_at)).toDateString());
    const session = typeof row.session_id === "string" && row.session_id.trim();
    if (session) sessions.add(session);
    if (!session || typeof row.turn_id !== "string" || !row.turn_id.trim()) unlinked++;
  }
  let turns = 0, eligible = 0, shared = 0;
  for (const { session_id, turn_id, returned } of db.prepare(selected + " SELECT * FROM selected").iterate(...args)) {
    turns++;
    if (typeof returned === "number" && returned <= now) eligible++;
    if (local && local.turns.has(turnKey(local.salt, session_id, turn_id))) shared++;
  }
  const one = (sql) => {
    try {
      return db.prepare(selected + sql).get(...args);
    } catch (error) {
      if (failure(error) === "schema") return null;
      throw error;
    }
  };
  const hasDuration = db.prepare("PRAGMA table_info(turn_usage)").all().some((column) => column.name === "duration_ms");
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
  const groups = Object.entries(followUps).flatMap(([name, tools2]) => tools2.map((tool) => [name, tool]));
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
  const later = Object.keys(followUps).map((name) => follow.find((r) => r.name === name) ?? { name, turns: 0, ...volume() });
  return {
    error: null,
    ...summarize(all),
    days: days2.size,
    sessions: sessions.size,
    turns,
    probes,
    unlinked,
    eligible,
    shared: local ? shared : null,
    tools: [...tools].map(([name, counts2]) => ({ name, ...summarize(counts2) })),
    usage,
    models,
    later
  };
}

// src/usage/results.ts
var OUTCOMES = [
  "hit",
  "source",
  "outline",
  "empty",
  "ambiguous",
  "partialMatch",
  "disabled",
  "invalid",
  "error",
  "unknown"
];

// src/usage/store.ts
import { existsSync, mkdirSync } from "node:fs";
import { join as join2 } from "node:path";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";
var RETENTION = 7 * DAY;
var QUESTIONS = ["definition", "reference", "flow", "docs", "other"];
var HOOKS = ["session", "prompt", "attempt", "statusAttempt", "dispatch", "agentGuide", "repeat", "large"];
var usagePath = (dir2) => join2(dir2, "usage.sqlite");
function settings(db) {
  const row = db.prepare("SELECT enabled, salt, generation FROM usage_settings WHERE id=1").get();
  if (!row || typeof row.salt !== "string" || typeof row.generation !== "string") throw new Error("usage settings unavailable");
  return row;
}
function readUsage(dir2, read, timeout = 100) {
  const path = usagePath(dir2);
  if (!existsSync(path)) return void 0;
  const db = new DatabaseSync2(path, { readOnly: true, timeout });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    return read(db, settings(db));
  } finally {
    db.close();
  }
}

// src/usage/report.ts
function counts(values) {
  return Object.fromEntries(values.map((key) => [key, 0]));
}
function metrics() {
  return {
    calls: 0,
    hits: 0,
    bytes: 0,
    durations: [],
    truncated: 0,
    partial: 0,
    stale: 0,
    results: counts(OUTCOMES)
  };
}
function summarize2({ durations, ...stats }) {
  return { ...stats, ...latency(durations) };
}
function adoption() {
  return { eligible: 0, guided: 0, attempted: 0, dispatched: 0, status: 0, reminded: 0, used: 0, hit: 0 };
}
function turnState() {
  return {
    question: void 0,
    guided: false,
    attempted: false,
    dispatched: false,
    status: false,
    reminded: false,
    used: false,
    hit: false,
    ambiguous: false,
    recovered: false,
    outline: false,
    member: false
  };
}
function localUsage(db, enabled, from, now, linked) {
  const totals = metrics();
  const tools = new Map(TOOLS.map((name) => [name, metrics()]));
  const turns = /* @__PURE__ */ new Map();
  const hooks = counts(HOOKS);
  const scopes = counts(["main", "subagent", "unknown"]);
  let probes = 0, unlinked = 0, missingPrompts = 0, disabledPrompts = 0, promptGuides = 0, sessionGuides = 0;
  let first = null;
  const rows = db.prepare("SELECT * FROM events WHERE at BETWEEN ? AND ? ORDER BY at").iterate(from, now);
  for (const row of rows) {
    first ??= Number(row.at);
    const key = typeof row.turn === "string" ? row.turn : null;
    const turn = key ? turns.get(key) ?? turnState() : void 0;
    if (key && turn) turns.set(key, turn);
    const name = String(row.name);
    if (Object.hasOwn(hooks, name)) {
      hooks[name]++;
      if (name === "session" && row.guided) sessionGuides++;
      if (name === "prompt") {
        if (row.guided) promptGuides++;
        if (!turn) missingPrompts++;
        if (!row.enabled) disabledPrompts++;
        if (turn && row.enabled && QUESTIONS.some((q) => q === row.outcome)) {
          turn.question ??= row.outcome;
          turn.guided ||= !!row.guided;
        }
      }
      if (turn && row.enabled) {
        turn.attempted ||= name === "attempt";
        turn.dispatched ||= name === "dispatch";
        turn.reminded ||= name === "large" || name === "repeat";
      }
      continue;
    }
    if (name === "index_status") {
      probes++;
      if (turn) turn.status = true;
      continue;
    }
    const tool = tools.get(name);
    if (!tool) continue;
    const scope = row.scope === "main" || row.scope === "subagent" ? row.scope : "unknown";
    scopes[scope]++;
    const outcome = Object.hasOwn(totals.results, String(row.outcome)) ? row.outcome : "unknown";
    const hit = outcome === "hit" || outcome === "source" || outcome === "outline";
    for (const stats of [totals, tool]) {
      stats.calls++;
      stats.hits += Number(hit);
      stats.results[outcome]++;
      stats.bytes += Number(row.bytes);
      stats.durations.push(Number(row.duration));
      stats.partial += Number(row.partial);
      stats.stale += Number(row.stale);
      stats.truncated += Number(row.truncated);
    }
    if (!turn || !key) {
      unlinked++;
      continue;
    }
    linked.add(key);
    turn.used = true;
    turn.hit ||= hit;
    turn.ambiguous ||= outcome === "ambiguous" && !!row.trackable;
    turn.outline ||= outcome === "outline" && !!row.trackable;
    turn.recovered ||= outcome === "source" && Number(row.recovered) >= from && !!row.recovered;
    turn.member ||= outcome === "source" && Number(row.member) >= from && !!row.member;
  }
  const applicable = adoption();
  const questions = new Map(QUESTIONS.map((q) => [q, adoption()]));
  let ambiguous = 0, recovered = 0, outlines = 0, members = 0, withoutPrompt = 0;
  for (const turn of turns.values()) {
    if (turn.ambiguous) {
      ambiguous++;
      if (turn.recovered) recovered++;
    }
    if (turn.outline) {
      outlines++;
      if (turn.member) members++;
    }
    if (!turn.question) {
      if (turn.used) withoutPrompt++;
      continue;
    }
    const category = questions.get(turn.question);
    for (const group of turn.question === "other" ? [category] : [category, applicable]) {
      group.eligible++;
      group.guided += Number(turn.guided);
      group.attempted += Number(turn.attempted);
      group.dispatched += Number(turn.dispatched);
      group.status += Number(turn.status);
      group.reminded += Number(turn.reminded);
      group.used += Number(turn.used);
      group.hit += Number(turn.hit);
    }
  }
  return {
    enabled,
    from,
    first,
    ...summarize2(totals),
    probes,
    scopes,
    unlinked,
    turns: linked.size,
    withoutPrompt,
    tools: [...tools].map(([name, stats]) => ({ name, ...summarize2(stats) })),
    ambiguous,
    recovered,
    outlines,
    members,
    applicable,
    questions: [...questions].map(([name, group]) => ({ name, ...group })),
    hooks,
    missingPrompts,
    disabledPrompts,
    promptGuides,
    sessionGuides
  };
}
function usageReport(dir2, days2, now = Date.now(), path = sessionDbPath()) {
  const from = now - days2 * DAY;
  let local;
  let localError = false;
  let salt;
  const turns = /* @__PURE__ */ new Set();
  try {
    local = readUsage(dir2, (db, config) => {
      salt = config.salt;
      return localUsage(db, config.enabled === 1, Math.max(from, now - RETENTION), now, turns);
    });
  } catch {
    localError = true;
  }
  const host = hostUsage(from, now, path, local && salt ? { salt, turns } : void 0);
  return { days: days2, now, host, local: local ?? null, localError };
}

// src/usage/worker.ts
var { dir, days } = workerData;
parentPort.postMessage(usageReport(dir, days));
