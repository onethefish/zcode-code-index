import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY, type Tool } from "../../src/usage/common.js";
import { usageReport } from "../../src/usage/report.js";
import { classify } from "../../src/usage/results.js";
import { changeUsage, recordHook, UsageRecorder } from "../../src/usage/store.js";

const symbol = { file: "sensitive/path.ts", line: 9, column: 4, kind: "method", name: "secretMethod" };
const source = { symbol, source: "private code 文本" };
const ambiguous = { candidates: [symbol], error: "Ambiguous declaration." };
const outline = { mode: "outline", symbol: { file: symbol.file }, outline: [symbol], truncated: true };
const ids = { session_id: "private-session", turn_id: "private-turn", runtime_scope: "main" };
const nested = { "com.zcode/request-context": { ...ids, workspace_path: "sensitive/path" } };

describe("MCP result classification", () => {
  it.each<[Tool, unknown, string]>([
    ["read_symbol", { candidates: [symbol], error: "No matching declaration. Check name and position." }, "empty"],
    ["read_symbol", ambiguous, "ambiguous"], ["read_symbol", source, "source"], ["read_symbol", outline, "outline"],
    ["read_symbol", { error: "Stale declaration or changed file." }, "error"],
    ["read_symbol", { error: "Provide `name`, or `file` + `line` for the declaration." }, "invalid"],
    ["read_symbol", { disabled: true }, "disabled"], ["read_symbol", {}, "unknown"],
    ["search_text", { matches: [] }, "empty"], ["search_text", { matches: [], pathMiss: true }, "pathMiss"],
    ["search_text", { matches: [], pathMiss: false }, "empty"], ["search_symbol", { symbols: [{}] }, "hit"],
    ["search_file", { folders: [] }, "empty"], ["search_docs", { matches: [], partialMatches: [{}] }, "partialMatch"],
    ["get_symbol_at", { position: {}, resolved: { resolutions: [] } }, "empty"],
    ["get_symbol_at", { resolved: { resolutions: [{}] } }, "hit"],
    ["get_file_structure", { outline: [] }, "empty"], ["find_references", { references: [] }, "empty"],
    ["analyze_calls", { root: symbol, nodes: 1, tree: {} }, "empty"], ["analyze_calls", { tree: { children: [{}] } }, "hit"],
  ])("classifies %s by the actual payload %#", (tool, value, kind) => expect(classify(tool, value)).toBe(kind));
});

describe("opt-in plugin usage", () => {
  let dir: string, path: string, recorder: UsageRecorder;
  const snapshot = (days = 7) => usageReport(dir, days, Date.now(), join(dir, "missing"));
  const read = (value: unknown, meta: unknown = ids) => recorder.begin("read_symbol", meta)?.(value, JSON.stringify(value));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "code-index-analytics-"));
    path = join(dir, "usage.sqlite");
    recorder = new UsageRecorder(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts off, never saves content, measures UTF-8 and rejects writes crossing a clear or disable", async () => {
    read(source);
    recordHook(dir, ids, "prompt", true, true, "definition");
    expect(snapshot().local).toBeNull();
    expect(existsSync(path)).toBe(false);
    changeUsage(dir, true);
    recordHook(dir, { ...ids, prompt: "secretPrompt" }, "prompt", true, true, "definition");
    read(source, nested);
    await setImmediate();
    const report = snapshot();
    expect(report.local).toMatchObject({
      enabled: true, calls: 1, hits: 1, bytes: Buffer.byteLength(JSON.stringify(source)), turns: 1, scopes: { main: 1 },
      applicable: { eligible: 1, used: 1, hit: 1 }, results: { source: 1 },
    });
    read(ambiguous);
    await setImmediate();
    for (const data of [JSON.stringify(report), readFileSync(path, "utf8")]) {
      expect(data).not.toMatch(/sensitive|secretPrompt|secretMethod|private-session|private-turn|private code|workspace_path|Ambiguous declaration/);
    }
    const pending = recorder.begin("read_symbol", ids);
    read(source);
    changeUsage(dir, "clear");
    pending?.(source, "late");
    await setImmediate();
    expect(snapshot().local).toMatchObject({ enabled: true, calls: 0, first: null, hooks: { prompt: 0 } });
    read(source);
    await setImmediate();
    expect(snapshot().local).toMatchObject({ recovered: 0, calls: 1 });
    read(source);
    changeUsage(dir, false);
    read(source);
    await setImmediate();
    expect(snapshot().local).toMatchObject({ enabled: false, calls: 1 });
  });

  it("requires a later exact candidate or member read in the same session, turn and runtime", async () => {
    changeUsage(dir, true);
    const parallel = recorder.begin("read_symbol", ids)!;
    read(ambiguous, nested);
    read(outline, nested);
    parallel(source, "parallel");
    for (const changes of [{ line: 1 }, { column: 5 }, { kind: "class" }, { name: "different" }, { file: "different" }]) {
      read({ ...source, symbol: { ...symbol, ...changes } });
    }
    read(source, { ...ids, turn_id: "another" });
    read(source, { ...ids, session_id: "another" });
    read(source, { ...ids, runtime_scope: "subagent" });
    read(ambiguous, {});
    read(outline, {});
    read(source, {});
    read(source, { ...ids, "com.zcode/request-context": { session_id: "conflict" } });
    read({ error: "Ambiguous project file." }, { ...ids, turn_id: "untraceable" });
    await setImmediate();
    expect(snapshot().local).toMatchObject({ ambiguous: 1, recovered: 0, outlines: 1, members: 0, unlinked: 4 });
    read(ambiguous);
    read(source);
    read(source);
    await setImmediate();
    expect(snapshot().local).toMatchObject({ ambiguous: 1, recovered: 1, outlines: 1, members: 1 });
  });

  it("separates probes, attempts, dispatch, callbacks, hits and missing context", async () => {
    changeUsage(dir, true);
    for (const name of ["status", "attempt", "dispatch", "empty", "match"]) {
      const context = { sessionId: ids.session_id, turnId: name };
      const meta = { session_id: ids.session_id, turn_id: name };
      recordHook(dir, context, "prompt", true, true, "docs");
      if (name === "status") recorder.begin("index_status", meta)?.({}, "{}");
      if (name === "attempt" || name === "dispatch") recordHook(dir, context, name);
      if (name === "empty") recorder.begin("search_text", meta)?.({ matches: [], index: { partial: true, stale: true } }, "[]");
      if (name === "match") read({ ...source, calls: { truncated: true } }, meta);
    }
    recorder.begin("search_file", {})?.(null, "exception body", true);
    await setImmediate();
    expect(snapshot().local).toMatchObject({
      calls: 3, probes: 1, unlinked: 1, truncated: 1, stale: 1, partial: 1, hits: 1, results: { empty: 1, error: 1 },
      applicable: { eligible: 5, attempted: 1, dispatched: 1, status: 1, used: 2, hit: 1 },
    });
  });

  it("separates pathMiss from empty and aggregates same-turn behavior after a first empty query without saving hints", async () => {
    changeUsage(dir, true);
    const callText = (value: unknown, turn: string) =>
      recorder.begin("search_text", { session_id: ids.session_id, turn_id: turn })?.(value, JSON.stringify(value));
    const callSymbol = (value: unknown, turn: string) =>
      recorder.begin("search_symbol", { session_id: ids.session_id, turn_id: turn })?.(value, JSON.stringify(value));

    // t1: pathMiss first, never queries index again in the turn.
    callText({ matches: [], scanned: 0, pathMiss: true, hint: "secret-folder-hint" }, "t1");
    // t2: pathMiss first, then a hit later in the same turn.
    callText({ matches: [], scanned: 0, pathMiss: true }, "t2");
    callSymbol({ symbols: [{ name: "alpha" }] }, "t2");
    // t3: genuine empty first, retried with another empty (retried, not laterHit).
    callText({ matches: [], scanned: 4 }, "t3");
    callText({ matches: [], scanned: 6 }, "t3");
    // t4: hit first, then empty: not a first-empty turn.
    callSymbol({ symbols: [{ name: "beta" }] }, "t4");
    callText({ matches: [] }, "t4");
    // Unlinked pathMiss still counts in results but not in firstEmpty.
    recorder.begin("search_text", {})?.({ matches: [], pathMiss: true }, "{}");
    await setImmediate();

    const local = snapshot().local!;
    expect(local.results.pathMiss).toBe(3);
    expect(local.results.empty).toBe(3);
    expect(local.calls).toBe(8);
    expect(local.hits).toBe(2);
    expect(local.firstEmpty).toEqual({ turns: 3, pathMissTurns: 2, retried: 2, laterHit: 1, abandoned: 1 });
    expect(JSON.stringify(local)).not.toContain("secret-folder-hint");
    expect(readFileSync(path, "utf8")).not.toContain("secret-folder-hint");
  });

  it("expires old events and keeps host errors independent", async () => {
    changeUsage(dir, true);
    read(source);
    await setImmediate();
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE events SET at=?").run(Date.now() - 2 * DAY);
      expect(snapshot(1).local?.calls).toBe(0);
      expect(snapshot(7).local?.calls).toBe(1);
      db.prepare("UPDATE events SET at=?").run(Date.now() - 8 * DAY);
      expect(snapshot(30).local?.calls).toBe(0);
      recordHook(dir, ids, "attempt");
      expect(db.prepare("SELECT count(*) AS n FROM events").get()?.n).toBe(1);
      db.exec("BEGIN EXCLUSIVE");
      expect(() => read(source)).not.toThrow();
      expect(() => recordHook(dir, ids, "attempt")).not.toThrow();
    } finally {
      db.close();
    }
    writeFileSync(path, "corrupt");
    expect(() => read(source)).not.toThrow();
    expect(snapshot()).toMatchObject({ localError: true, host: { error: "missing" } });
  });
});
