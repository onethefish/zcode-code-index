import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREFIXES } from "../../src/usage/common.js";
import { usageReport } from "../../src/usage/report.js";
import { changeUsage, UsageRecorder } from "../../src/usage/store.js";

const ids = { session_id: "test-private", turn_id: "a", runtime_scope: "main" };
const file = "src/Hidden.java";
const absolute = "c:\\sample\\SRC\\Hidden.java";
const location = { name: "privateMethod", file, kind: "method", line: 12, column: 3, endLine: 15 };
const candidate = (item = location) => ({
  error: "Ambiguous declaration.", candidates: [{ ...item, hasBody: false, file: "api/Hidden.java" }, { ...item, hasBody: true }],
});
const outline = { file, outline: [{ name: "privateMethod", line: 12, endLine: 15 }] };
const lines = (start = 10, length = 20) => Array.from({ length }, (_, i) => (start + i) + "\tsecret source").join("\n");
const input = { file_path: absolute, offset: 10, limit: 20 };

// Boot the actual panel with a synthetic extension bridge. Exercise its tab handlers and rendering.
async function panel(report: unknown, locale: string) {
  const view = readFileSync("plugin/extension-view-index-manager.js", "utf8");
  const clicks = new Map<string, () => void>();
  const nodes = new Map([...view.matchAll(/ id="([^"]+)"/g)].map(([, name]) => [name, {
    innerHTML: "", setAttribute() {}, addEventListener(_: string, handler: () => void) { clicks.set(name, handler); },
  }]));
  const calls: string[] = [];
  const zcode = { hostContext: { locale }, callTool: async (name: string) => {
    calls.push(name);
    return { structuredContent: name === "usage_report" ? report : { ok: true, projects: [] } };
  } };
  runInNewContext(view.split("<script>")[1].split("</script>")[0], {
    window: { zcode, addEventListener() {} }, setTimeout() {}, clearTimeout() {},
    document: { getElementById: (id: string) => nodes.get(id), documentElement: { dataset: {} }, addEventListener() {} },
  });
  await setImmediate();
  expect(calls).toEqual(["list_projects"]);
  clicks.get("usage-tab")!();
  await setImmediate();
  expect(calls).toEqual(["list_projects", "usage_report"]);
  return nodes.get("usage")!.innerHTML;
}

describe("offline navigation evidence", () => {
  let dir: string, db: DatabaseSync, path: string, recorder: UsageRecorder, serial: number, base: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nav-test-"));
    path = join(dir, "host.sqlite");
    recorder = new UsageRecorder(dir);
    base = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(base);
    changeUsage(dir, true);
    serial = 0;
    db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE session(id PRIMARY KEY,parent_id,directory);
      INSERT INTO session VALUES('test-private',NULL,'C:/Sample');
      CREATE TABLE tool_usage(session_id,turn_id,tool_name,status,started_at,completed_at,duration_ms,output_bytes,tool_call_id,truncated);
      CREATE UNIQUE INDEX tool_calls ON tool_usage(session_id,tool_call_id);
      CREATE TABLE part(session_id,data);
    `);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function tool(name: "read_symbol" | "get_file_structure" | "Read", at: number, value: unknown,
      params: object = {}, options: { status?: string; turn?: string; bytes?: number | null; skip?: boolean; scope?: string } = {}) {
    const callID = String(++serial);
    const tool = name === "Read" ? name : PREFIXES[serial % 2] + name;
    const status = options.status ?? "completed";
    const turn = options.turn ?? ids.turn_id;
    const output = typeof value === "string" ? value : JSON.stringify(value);
    db.prepare("INSERT INTO tool_usage VALUES(?,?,?,?,?,?,?,?,?,0)").run(ids.session_id, turn, tool, status,
      base + at, base + at + 4, 4, options.bytes === undefined ? 90 : options.bytes, callID);
    const data = { type: "tool", tool, callID, state: { input: params, output, status } };
    db.prepare("INSERT INTO part VALUES(?,?)").run(ids.session_id, JSON.stringify(data));
    if (name !== "Read" && !options.skip) {
      vi.mocked(Date.now).mockReturnValue(base + at + 2);
      recorder.begin(name, { ...ids, turn_id: turn, runtime_scope: options.scope ?? "main" })?.(value, output);
    }
  }

  async function report() {
    await setImmediate();
    const result = usageReport(dir, 1, base + 1000, path);
    if (!("navigation" in result.host)) throw new Error("missing host usage");
    return { navigation: result.host.navigation, local: result.local, host: result.host };
  }

  it("credits two ambiguity calls covered by one Read, with one byte sample even for repeated outlines", async () => {
    tool("get_file_structure", 1, outline);
    tool("get_file_structure", 6, outline);
    tool("read_symbol", 14, candidate());
    tool("read_symbol", 15, candidate({ ...location, line: 18, endLine: 20, name: "next" }));
    tool("Read", 30, lines(), input);
    tool("Read", 38, lines(1, 5), { file_path: file }, { bytes: null });
    const before = readFileSync(path);
    const result = await report();
    expect(result.navigation).toMatchObject({
      ambiguous: 2, candidates: 2, retried: 0, withBody: 2, overlapping: 2, covered: 2,
      coveringReads: { calls: 1, bytes: 90, measured: 1 }, outlines: 2, sameFile: 2, limited: 2,
      afterOutline: { calls: 2, measured: 1, bytes: 90 },
    });
    expect(result.local).toMatchObject({ ambiguous: 1, recovered: 0, results: { source: 0 } });
    expect(readFileSync(path)).toEqual(before);
    for (const bytes of [JSON.stringify(result), readFileSync(join(dir, "usage.sqlite"), "utf8")]) {
      expect(bytes).not.toMatch(/Hidden|privateMethod|test-private|secret source|Sample|Ambiguous declaration/);
    }
  });

  it("rejects failed, simultaneous, wrong-turn, wrong-file and unnumbered reads, distinguishing partial overlap", async () => {
    tool("get_file_structure", 9, outline);
    tool("read_symbol", 10, candidate());
    tool("Read", 11, lines(), input);
    tool("Read", 20, lines(), input, { turn: "b" });
    tool("Read", 22, lines(), input, { status: "error" });
    tool("Read", 24, lines(), { ...input, file_path: "api/Hidden.java" });
    tool("Read", 26, lines(), { ...input, file_path: "D:/sample/src/Hidden.java" });
    tool("Read", 28, "no line evidence", input);
    tool("Read", 32, lines(10, 3) + "\n" + lines(14, 3), input);
    tool("Read", 34, lines(11), input);
    tool("Read", 40, lines(10, 3), { file_path: file, offset: 10 });
    tool("Read", 45, lines(27, 2), { ...input, offset: 27 });
    expect((await report()).navigation).toMatchObject({
      covered: 0, overlapping: 1, unreadable: 3, sameFile: 1, limited: 0, afterOutline: { calls: 2, bytes: 180 },
    });
  });

  it("checks the source result and exact location for retry, leaving the original per-turn rate intact", async () => {
    const source = { symbol: location, source: "secret source", startLine: 12, endLine: 15 };
    tool("read_symbol", 4, candidate());
    tool("read_symbol", 5, source);
    tool("read_symbol", 10, source, {}, { scope: "subagent" });
    tool("read_symbol", 16, { ...source, symbol: { ...location, column: 4 } });
    tool("read_symbol", 21, { ...source, startLine: 16 });
    tool("read_symbol", 30, source, {}, { turn: "b" });
    expect((await report()).navigation).toMatchObject({ retried: 0, covered: 0 });
    tool("read_symbol", 40, source);
    tool("read_symbol", 50, source);
    expect(await report()).toMatchObject({ navigation: { retried: 1, covered: 0 }, local: { recovered: 1 } });
  });

  it("does not infer a body from paths, guesses, missing evidence or an unobserved callback", async () => {
    tool("read_symbol", 5, { error: "Ambiguous declaration.", candidates: [location] });
    tool("read_symbol", 15, candidate(), {}, { skip: true });
    tool("get_file_structure", 20, { file, outline: [] });
    tool("Read", 30, lines(), input);
    expect((await report()).navigation).toMatchObject({ ambiguous: 1, withBody: 0, covered: 0, outlines: 0 });
    db.exec("DROP TABLE part");
    expect(await report()).toMatchObject({ host: { calls: 3 }, navigation: null });
  });

  it("does not backfill when stopped, re-enabled or cleared", async () => {
    tool("read_symbol", 10, candidate());
    tool("Read", 20, lines(), input);
    expect((await report()).navigation?.covered).toBe(1);
    changeUsage(dir, false);
    expect((await report()).navigation).toBeNull();
    vi.mocked(Date.now).mockReturnValue(base + 100);
    changeUsage(dir, true);
    expect((await report()).navigation).toBeNull();
    tool("read_symbol", 120, candidate());
    tool("Read", 130, lines(), input);
    expect((await report()).navigation?.covered).toBe(1);
    changeUsage(dir, "clear");
    expect((await report()).navigation).toBeNull();
  });

  it("renders both locales and the insufficient-evidence state without polling the host", async () => {
    tool("get_file_structure", 3, outline);
    tool("read_symbol", 10, candidate());
    tool("Read", 20, lines(), input);
    db.exec(`CREATE TABLE model_usage(id,session_id,turn_id,query_source,input_tokens,cache_read_input_tokens,
        output_tokens,computed_total_tokens,started_at);
      INSERT INTO session VALUES('private-child','test-private','C:/Sample');
      INSERT INTO model_usage VALUES ('one','test-private','a','main_turn',45,40,10,55,${base}),
        ('two','private-child','b','subagent',15,5,10,25,${base});`);
    const snapshot = { ok: true, now: base + 1000, ...await report() };
    const zh = await panel(snapshot, "zh-CN");
    expect(zh).toContain("Read 完整覆盖实现");
    expect(zh).toContain("结构后阅读字节");
    expect(zh).toContain("主会话与子会话用量");
    expect(zh).toContain("<td>合计</td><td>2</td><td>45</td><td>15</td><td>20</td><td>80</td>");
    expect(zh).not.toMatch(/undefined|NaN|private-child|test-private|Hidden/);
    const en = await panel(snapshot, "en-US");
    expect(en).toContain("Source verification paths");
    expect(en).toContain("Main and child session usage");
    expect(en).not.toMatch(/undefined|NaN|[\u4e00-\u9fff]/);
    const withoutBodies = await panel({ ...snapshot, host: { ...snapshot.host,
      navigation: { ...snapshot.host.navigation, withBody: 0, covered: 0, overlapping: 0,
        coveringReads: { calls: 0, measured: 0, bytes: null } } } }, "en-US");
    expect(withoutBodies).toContain("Bytes unknown");
    expect(withoutBodies).not.toContain("— B");
    const missing = await panel({ ...snapshot, host: { error: "missing" } }, "zh-CN");
    expect(missing).toContain("样本不足");
    expect(missing).toContain("找不到本机 ZCode 会话库");
  });
});
