import type { DatabaseSync } from "node:sqlite";
import { DAY, latency, TOOLS, type QueryTool } from "./common.js";
import { hostUsage, sessionDbPath } from "./host.js";
import type { Observations } from "./navigation.js";
import { OUTCOMES, type Outcome } from "./results.js";
import { HOOKS, QUESTIONS, readUsage, RETENTION, type Question } from "./store.js";

function counts<T extends string>(values: readonly T[]) {
  return Object.fromEntries(values.map(key => [key, 0])) as Record<T, number>;
}

function metrics() {
  return {
    calls: 0, hits: 0, bytes: 0, durations: [] as number[], truncated: 0, partial: 0, stale: 0,
    results: counts(OUTCOMES),
  };
}

function summarize({ durations, ...stats }: ReturnType<typeof metrics>) {
  return { ...stats, ...latency(durations) };
}

function adoption() {
  return { eligible: 0, guided: 0, attempted: 0, dispatched: 0, status: 0, reminded: 0, used: 0, hit: 0 };
}

function turnState() {
  return {
    question: undefined as Question | undefined, guided: false, attempted: false, dispatched: false,
    status: false, reminded: false, used: false, hit: false,
    ambiguous: false, recovered: false, outline: false, member: false,
    seenCall: false, firstMiss: false, firstPathMiss: false, laterCalls: 0, laterHit: false,
  };
}

function localUsage(db: DatabaseSync, enabled: boolean, from: number, now: number, linked: Set<string>,
    observations: Observations, since: number) {
  const totals = metrics();
  const tools = new Map(TOOLS.map(name => [name, metrics()]));
  const turns = new Map<string, ReturnType<typeof turnState>>();
  const hooks = counts(HOOKS);
  const scopes = counts(["main", "subagent", "unknown"] as const);
  let probes = 0, unlinked = 0, missingPrompts = 0, disabledPrompts = 0, promptGuides = 0, sessionGuides = 0;
  let first: number | null = null;
  const rows = db.prepare("SELECT * FROM events WHERE at BETWEEN ? AND ? ORDER BY at, rowid").iterate(from, now);
  for (const row of rows) {
    first ??= Number(row.at);
    const key = typeof row.turn === "string" ? row.turn : null;
    const turn = key ? turns.get(key) ?? turnState() : undefined;
    if (key && turn) turns.set(key, turn);
    const name = String(row.name);
    if (Object.hasOwn(hooks, name)) {
      hooks[name as keyof typeof hooks]++;
      if (name === "session" && row.guided) sessionGuides++;
      if (name === "prompt") {
        if (row.guided) promptGuides++;
        if (!turn) missingPrompts++;
        if (!row.enabled) disabledPrompts++;
        if (turn && row.enabled && QUESTIONS.some(q => q === row.outcome)) {
          turn.question ??= row.outcome as Question;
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
    const tool = tools.get(name as QueryTool);
    if (!tool) continue;
    const scope = row.scope === "main" || row.scope === "subagent" ? row.scope : "unknown";
    scopes[scope]++;
    const outcome = Object.hasOwn(totals.results, String(row.outcome)) ? row.outcome as Outcome : "unknown";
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
    if (!turn || !key) { unlinked++; continue; }
    linked.add(key);
    if (enabled && Number(row.at) >= since && (
      (name === "read_symbol" && (outcome === "ambiguous" || outcome === "source")) ||
      (name === "get_file_structure" && outcome === "hit")
    )) {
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
  const questions = new Map(QUESTIONS.map(q => [q, adoption()]));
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
    const category = questions.get(turn.question)!;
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
    enabled, from, first, ...summarize(totals), probes, scopes, unlinked, turns: linked.size, withoutPrompt,
    tools: [...tools].map(([name, stats]) => ({ name, ...summarize(stats) })),
    ambiguous, recovered, outlines, members, firstEmpty, applicable, questions: [...questions].map(([name, group]) => ({ name, ...group })),
    hooks, missingPrompts, disabledPrompts, promptGuides, sessionGuides,
  };
}

export function usageReport(dir: string, days: number, now = Date.now(), path = sessionDbPath()) {
  const from = now - days * DAY;
  let local: ReturnType<typeof localUsage> | undefined;
  let localError = false;
  let salt: string | undefined;
  const turns = new Set<string>();
  const observations: Observations = new Map();
  try {
    local = readUsage(dir, (db, config) => {
      salt = config.salt;
      return localUsage(db, config.enabled === 1, Math.max(from, now - RETENTION), now, turns, observations, config.since ?? from);
    });
  } catch {
    localError = true;
  }
  const host = hostUsage(from, now, path, local && salt ? { salt, turns, observations } : undefined);
  return { days, now, host, local: local ?? null, localError };
}
