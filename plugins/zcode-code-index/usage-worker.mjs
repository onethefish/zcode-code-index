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

// src/usage/families.ts
var id = (value) => typeof value === "string" && !!value.trim();
var tokens = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function totals() {
  return { requests: 0, measured: 0, cached: 0, uncached: 0, output: 0, tokens: 0 };
}
function add(t, row) {
  t.requests++;
  const { input_tokens: input, cache_read_input_tokens: cache, output_tokens: output, computed_total_tokens: total } = row;
  if (!tokens(input) || !tokens(cache) || input < cache || !tokens(output) || !tokens(total)) return;
  t.measured++;
  t.cached += cache;
  t.uncached += input - cache;
  t.output += output;
  t.tokens += total;
}
function group() {
  return { main: totals(), child: totals(), total: totals(), roots: 0, children: 0, turns: 0, multiTurn: 0, unknownTurns: 0 };
}
function familyUsage(db, from, now, indexed) {
  const parents = /* @__PURE__ */ new Map();
  for (const row of db.prepare("SELECT id, parent_id FROM session").iterate()) {
    if (id(row.id)) parents.set(row.id, parents.has(row.id) ? "" : row.parent_id === null ? null : String(row.parent_id));
  }
  function root(session) {
    const visited = /* @__PURE__ */ new Set();
    while (!visited.has(session)) {
      visited.add(session);
      const parent = parents.get(session);
      if (parent === null) return session;
      if (!id(parent)) return;
      session = parent;
    }
  }
  const withIndex = group(), withoutIndex = group();
  const activeRoots = new Set([...indexed].map(root));
  const families = /* @__PURE__ */ new Map();
  const requests = /* @__PURE__ */ new Map();
  let excluded = 0, duplicates = 0;
  const rows = db.prepare(`SELECT id, session_id, turn_id, query_source, input_tokens, cache_read_input_tokens,
      output_tokens, computed_total_tokens FROM model_usage
    WHERE started_at BETWEEN ? AND ? AND query_source IN ('main_turn','subagent')`).iterate(from, now);
  for (const row of rows) {
    if (!id(row.id)) {
      excluded++;
      continue;
    }
    const previous = requests.get(row.id);
    if (previous === void 0) requests.set(row.id, row);
    else {
      duplicates++;
      if (previous && Object.keys(row).some((key) => previous[key] !== row[key])) requests.set(row.id, null);
    }
  }
  for (const row of requests.values()) {
    const session = row?.session_id;
    const parent = id(session) ? root(session) : void 0;
    if (!row || !id(session) || !parent || parent === session !== (row.query_source === "main_turn")) {
      excluded++;
      continue;
    }
    const family = families.get(parent) ?? { mainTurns: /* @__PURE__ */ new Set(), children: /* @__PURE__ */ new Set(), unknown: false };
    families.set(parent, family);
    const bucket = activeRoots.has(parent) ? withIndex : withoutIndex;
    if (session === parent) {
      if (id(row.turn_id)) family.mainTurns.add(row.turn_id);
      else family.unknown = true;
      add(bucket.main, row);
    } else {
      family.children.add(session);
      add(bucket.child, row);
    }
    add(bucket.total, row);
  }
  for (const [parent, family] of families) {
    const bucket = activeRoots.has(parent) ? withIndex : withoutIndex;
    bucket.roots++;
    bucket.children += family.children.size;
    bucket.turns += family.mainTurns.size;
    if (family.mainTurns.size > 1) bucket.multiTurn++;
    if (!family.mainTurns.size || family.unknown) bucket.unknownTurns++;
  }
  return { withIndex, withoutIndex, excluded, duplicates };
}

// src/usage/navigation.ts
import { posix, win32 } from "node:path";
var positive = (n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
function pathKey(value, directory) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return;
  const base = typeof directory === "string" ? directory : "";
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i;
  if (windows.test(value)) return win32.normalize(value).toLowerCase();
  if (/^[a-z]:|^\\|^\/\//i.test(value)) return;
  if (posix.isAbsolute(value)) return posix.normalize(value);
  if (value.split(/[\\/]/).includes("..")) return;
  if (windows.test(base)) return win32.join(base, value).toLowerCase();
  if (posix.isAbsolute(base)) return posix.join(base, value);
}
var query = String.raw`
  WITH calls AS MATERIALIZED (
    SELECT t.tool_call_id AS call, t.tool_name AS tool, t.turn_id AS turn, t.started_at AS start,
      t.completed_at AS finish, t.output_bytes AS bytes, s.directory AS dir,
      p.data ->> '$.state.input.limit' AS lim, p.data ->> '$.state.input.offset' AS off,
      p.data ->> '$.state.input.file_path' AS requested,
      p.data ->> '$.state.metadata.readFileState.path' AS actual,
      p.data ->> '$.state.output' AS result,
      count(*) OVER (PARTITION BY t.tool_call_id) AS copies
    FROM part p CROSS JOIN tool_usage t ON t.session_id=p.session_id AND t.tool_call_id=(p.data ->> '$.callID')
      JOIN session s ON s.id=p.session_id
    WHERE p.session_id=? AND t.turn_id IN (SELECT value FROM json_each(?))
      AND t.started_at>=? AND t.completed_at BETWEEN t.started_at AND ?
      AND t.tool_name IN (?,?,?,?,?) AND t.status='completed' AND t.truncated=0
      AND length(CAST(p.data AS BLOB))<=1048576 AND json_valid(p.data)
      AND p.data ->> '$.type'='tool' AND p.data ->> '$.tool'=t.tool_name
      AND p.data ->> '$.state.status'='completed'
      AND coalesce(p.data ->> '$.state.metadata.serialization.truncated',0)=0
  ), numbered AS (
    SELECT c.call, l.key AS idx, substr(l.value,1,instr(l.value,char(9))-1) AS prefix
    FROM calls c JOIN json_each('[' || replace(json_quote(replace(rtrim(c.result,char(10)),char(10),char(1))),'\u0001','","') || ']') l
    WHERE c.tool='Read' AND c.copies=1 AND typeof(c.result)='text'
      AND instr(c.result,char(1))=0 AND instr(c.result,'\u0001')=0
  ), ranges AS (
    SELECT call, min(cast(prefix AS INTEGER)) AS first, max(cast(prefix AS INTEGER)) AS last
    FROM numbered GROUP BY call
    HAVING min(cast(prefix AS INTEGER)-idx)=max(cast(prefix AS INTEGER)-idx)
      AND min(trim(prefix)=printf('%d',cast(prefix AS INTEGER)))=1
  )
  SELECT c.call,c.turn,c.tool,c.start,c.finish,c.bytes,c.dir,c.lim,c.off,c.requested,c.actual,r.first,r.last,
    CASE WHEN c.tool<>'Read' AND json_valid(c.result) THEN json_object(
      'file',c.result ->> '$.file','outline',json_array_length(c.result,'$.outline'),
      'ambiguous',c.result ->> '$.error'='Ambiguous declaration.',
      'source',length(trim(c.result ->> '$.source'))>0,
      'startLine',c.result ->> '$.startLine','endLine',c.result ->> '$.endLine',
      'locations',(SELECT json_group_array(json_object(
        'name',j.value ->> '$.name','kind',j.value ->> '$.kind','file',j.value ->> '$.file',
        'line',j.value ->> '$.line','endLine',j.value ->> '$.endLine','column',j.value ->> '$.column',
        'body',json_type(j.value,'$.hasBody')='true'))
        FROM json_each(CASE WHEN json_type(c.result,'$.candidates')='array' THEN c.result -> '$.candidates'
          ELSE json_array(c.result -> '$.symbol') END) j WHERE j.type='object' AND j.key<8)
    ) END AS info
  FROM calls c LEFT JOIN ranges r ON c.call=r.call WHERE c.copies=1 ORDER BY c.start,c.finish
`;
function volume() {
  return { calls: 0, measured: 0, bytes: null };
}
function countRead(target, bytes) {
  target.calls++;
  if (typeof bytes === "number" && bytes >= 0) {
    target.measured++;
    target.bytes = (target.bytes ?? 0) + bytes;
  }
}
function navigationUsage(db, from, now, sessions, salt, observations) {
  const stats = {
    ambiguous: 0,
    candidates: 0,
    retried: 0,
    withBody: 0,
    covered: 0,
    overlapping: 0,
    outlines: 0,
    sameFile: 0,
    limited: 0,
    verifiedReads: 0,
    unreadable: 0,
    afterOutline: volume(),
    coveringReads: volume()
  };
  const statement = db.prepare(query);
  const names = PREFIXES.flatMap((p) => [p + "read_symbol", p + "get_file_structure"]);
  for (const [session, turns] of sessions) {
    const byTurn = /* @__PURE__ */ new Map();
    for (const row of statement.iterate(session, JSON.stringify(turns), from, now, "Read", ...names)) {
      const turn = String(row.turn);
      const rows = byTurn.get(turn) ?? [];
      rows.push(row);
      byTurn.set(turn, rows);
    }
    for (const [turn, rows] of byTurn) {
      const events = observations.get(turnKey(salt, session, turn)).slice();
      const ambiguities = [];
      const outlines = [];
      for (const row of rows) {
        const start = Number(row.start), finish = Number(row.finish);
        if (row.tool === "Read") {
          const path = pathKey(row.actual ?? row.requested, row.dir);
          const { first, last, off, lim } = row;
          if (!path || row.requested != null && pathKey(row.requested, row.dir) !== path || !positive(first) || !positive(last) || last < first || off != null && off !== first || lim != null && (!positive(lim) || last - first + 1 > lim)) {
            stats.unreadable++;
            continue;
          }
          stats.verifiedReads++;
          let follows = false, covers = false;
          for (const outline of outlines) {
            if (start <= outline.finish || outline.path !== path) continue;
            follows = true;
            if (outline.read) continue;
            outline.read = true;
            stats.sameFile++;
            if (positive(lim)) stats.limited++;
          }
          if (follows) countRead(stats.afterOutline, row.bytes);
          for (const a of ambiguities) {
            if (start <= a.finish) continue;
            for (const target of a.targets) {
              if (!target.body || target.file !== path || first > target.endLine || last < target.line) continue;
              if (!a.overlap) stats.overlapping++;
              a.overlap = true;
              if (first > target.line || last < target.endLine) continue;
              covers = true;
              if (!a.covered) stats.covered++;
              a.covered = true;
            }
          }
          if (covers) countRead(stats.coveringReads, row.bytes);
          continue;
        }
        if (typeof row.info !== "string") continue;
        const info = JSON.parse(row.info);
        const structure = HOST_TOOLS.get(String(row.tool)) === "get_file_structure";
        const outcome = structure ? "hit" : info.ambiguous ? "ambiguous" : info.source ? "source" : null;
        const matches = events.filter((e) => e.outcome === outcome && e.at >= start && e.at <= finish);
        if (!matches.length || matches.some((e) => e.scope !== matches[0].scope)) continue;
        const { scope } = matches[0];
        events.splice(events.indexOf(matches[0]), 1);
        if (structure) {
          const path = pathKey(info.file, row.dir);
          if (!path || !positive(info.outline)) continue;
          outlines.push({ path, finish, read: false });
          stats.outlines++;
          continue;
        }
        const targets = info.locations.flatMap((item) => {
          const file = pathKey(item.file, row.dir);
          return file && positive(item.line) && positive(item.endLine) && item.endLine >= item.line && positive(item.column) && typeof item.name === "string" && typeof item.kind === "string" ? [{ ...item, file }] : [];
        });
        if (info.ambiguous) {
          stats.ambiguous++;
          if (!targets.length) continue;
          stats.candidates++;
          if (targets.some((t) => t.body)) stats.withBody++;
          ambiguities.push({ finish, scope, targets, retried: false, covered: false, overlap: false });
        } else if (info.source && targets.length === 1) {
          const s = targets[0];
          if (s.line !== info.startLine || !positive(info.endLine) || info.endLine < s.line || info.endLine > s.endLine) continue;
          for (const a of ambiguities) {
            if (a.retried || scope !== a.scope || start <= a.finish) continue;
            if (a.targets.some((t) => t.file === s.file && t.line === s.line && t.column === s.column && t.endLine === s.endLine && t.name === s.name && t.kind === s.kind)) {
              a.retried = true;
              stats.retried++;
            }
          }
        }
      }
    }
  }
  return stats;
}

// src/usage/host.ts
function failure(error) {
  const code = error.errcode;
  if (code === 5 || code === 6) return "busy";
  if (code === 1 || code === 17) return "schema";
  return "unavailable";
}
function volume2() {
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
  return { ...volume2(), completed: 0, errors: 0, cancelled: 0, other: 0, durations: [] };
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
  const observed = /* @__PURE__ */ new Map();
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
  const later = Object.keys(followUps).map((name) => follow.find((r) => r.name === name) ?? { name, turns: 0, ...volume2() });
  let families = null, navigation = null;
  try {
    families = familyUsage(db, from, now, sessions);
  } catch {
  }
  if (observed.size && local?.observations) {
    try {
      navigation = navigationUsage(db, from, now, observed, local.salt, local.observations);
    } catch {
    }
  }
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
    later,
    families,
    navigation
  };
}

// src/usage/results.ts
var OUTCOMES = [
  "hit",
  "source",
  "outline",
  "empty",
  "pathMiss",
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
  const row = db.prepare("SELECT * FROM usage_settings WHERE id=1").get();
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
    member: false,
    seenCall: false,
    firstMiss: false,
    firstPathMiss: false,
    laterCalls: 0,
    laterHit: false
  };
}
function localUsage(db, enabled, from, now, linked, observations, since) {
  const totals2 = metrics();
  const tools = new Map(TOOLS.map((name) => [name, metrics()]));
  const turns = /* @__PURE__ */ new Map();
  const hooks = counts(HOOKS);
  const scopes = counts(["main", "subagent", "unknown"]);
  let probes = 0, unlinked = 0, missingPrompts = 0, disabledPrompts = 0, promptGuides = 0, sessionGuides = 0;
  let first = null;
  const rows = db.prepare("SELECT * FROM events WHERE at BETWEEN ? AND ? ORDER BY at, rowid").iterate(from, now);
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
    const outcome = Object.hasOwn(totals2.results, String(row.outcome)) ? row.outcome : "unknown";
    const hit = outcome === "hit" || outcome === "source" || outcome === "outline";
    for (const stats of [totals2, tool]) {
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
    if (enabled && Number(row.at) >= since && (name === "read_symbol" && (outcome === "ambiguous" || outcome === "source") || name === "get_file_structure" && outcome === "hit")) {
      const events = observations.get(key) ?? [];
      events.push({ at: Number(row.at), outcome, scope });
      observations.set(key, events);
    }
    turn.used = true;
    if (!turn.seenCall) {
      turn.seenCall = true;
      turn.firstMiss = outcome === "empty" || outcome === "pathMiss";
      turn.firstPathMiss = outcome === "pathMiss";
    } else {
      turn.laterCalls++;
      turn.laterHit ||= hit;
    }
    turn.hit ||= hit;
    turn.ambiguous ||= outcome === "ambiguous" && !!row.trackable;
    turn.outline ||= outcome === "outline" && !!row.trackable;
    turn.recovered ||= outcome === "source" && Number(row.recovered) >= from && !!row.recovered;
    turn.member ||= outcome === "source" && Number(row.member) >= from && !!row.member;
  }
  const applicable = adoption();
  const questions = new Map(QUESTIONS.map((q) => [q, adoption()]));
  const firstEmpty = { turns: 0, pathMissTurns: 0, retried: 0, laterHit: 0, abandoned: 0 };
  let ambiguous = 0, recovered = 0, outlines = 0, members = 0, withoutPrompt = 0;
  for (const turn of turns.values()) {
    if (turn.firstMiss) {
      firstEmpty.turns++;
      firstEmpty.pathMissTurns += Number(turn.firstPathMiss);
      if (turn.laterCalls > 0) firstEmpty.retried++;
      else firstEmpty.abandoned++;
      if (turn.laterHit) firstEmpty.laterHit++;
    }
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
    for (const group2 of turn.question === "other" ? [category] : [category, applicable]) {
      group2.eligible++;
      group2.guided += Number(turn.guided);
      group2.attempted += Number(turn.attempted);
      group2.dispatched += Number(turn.dispatched);
      group2.status += Number(turn.status);
      group2.reminded += Number(turn.reminded);
      group2.used += Number(turn.used);
      group2.hit += Number(turn.hit);
    }
  }
  return {
    enabled,
    from,
    first,
    ...summarize2(totals2),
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
    firstEmpty,
    applicable,
    questions: [...questions].map(([name, group2]) => ({ name, ...group2 })),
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
  const observations = /* @__PURE__ */ new Map();
  try {
    local = readUsage(dir2, (db, config) => {
      salt = config.salt;
      return localUsage(db, config.enabled === 1, Math.max(from, now - RETENTION), now, turns, observations, config.since ?? from);
    });
  } catch {
    localError = true;
  }
  const host = hostUsage(from, now, path, local && salt ? { salt, turns, observations } : void 0);
  return { days: days2, now, host, local: local ?? null, localError };
}

// src/usage/worker.ts
var { dir, days } = workerData;
parentPort.postMessage(usageReport(dir, days));
