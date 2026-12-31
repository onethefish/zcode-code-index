import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

type Row = Record<string, SQLOutputValue>;
const id = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const tokens = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function totals() {
  return { requests: 0, measured: 0, cached: 0, uncached: 0, output: 0, tokens: 0 };
}

function add(t: ReturnType<typeof totals>, row: Row) {
  t.requests++;
  const { input_tokens: input, cache_read_input_tokens: cache, output_tokens: output, computed_total_tokens: total } = row;
  // Use one consistent sample across all four columns. Do not silently turn missing cache usage into zero.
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

/** One request timeline per window. Parentage is a session fact, not evidence of a particular parent turn. */
export function familyUsage(db: DatabaseSync, from: number, now: number, indexed: Set<string>) {
  const parents = new Map<string, string | null>();
  for (const row of db.prepare("SELECT id, parent_id FROM session").iterate()) {
    if (id(row.id)) parents.set(row.id, parents.has(row.id) ? "" : row.parent_id === null ? null : String(row.parent_id));
  }
  function root(session: string) {
    const visited = new Set<string>();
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
  const families = new Map<string, { mainTurns: Set<string>; children: Set<string>; unknown: boolean }>();
  const requests = new Map<string, Row | null>();
  let excluded = 0, duplicates = 0;
  // id identifies a physical model request. Different attempts can each consume tokens.
  const rows = db.prepare(`SELECT id, session_id, turn_id, query_source, input_tokens, cache_read_input_tokens,
      output_tokens, computed_total_tokens FROM model_usage
    WHERE started_at BETWEEN ? AND ? AND query_source IN ('main_turn','subagent')`).iterate(from, now);
  for (const row of rows) {
    if (!id(row.id)) { excluded++; continue; }
    const previous = requests.get(row.id);
    if (previous === undefined) requests.set(row.id, row);
    else {
      duplicates++;
      if (previous && Object.keys(row).some(key => previous[key] !== row[key])) requests.set(row.id, null);
    }
  }
  for (const row of requests.values()) {
    const session = row?.session_id;
    const parent = id(session) ? root(session) : undefined;
    if (!row || !id(session) || !parent || (parent === session) !== (row.query_source === "main_turn")) {
      excluded++;
      continue;
    }
    const family = families.get(parent) ?? { mainTurns: new Set<string>(), children: new Set<string>(), unknown: false };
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
