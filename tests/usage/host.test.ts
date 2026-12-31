import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PREFIXES, turnKey } from "../../src/usage/common.js";
import { hostUsage } from "../../src/usage/host.js";

describe("read-only ZCode usage", () => {
  let dir: string, path: string, db: DatabaseSync;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "index-usage-host-"));
    path = join(dir, "session.sqlite");
    db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE tool_usage (session_id,turn_id,tool_name,status,started_at,completed_at,duration_ms,output_bytes);
      CREATE TABLE turn_usage (session_id,turn_id,status,model_request_count,tool_call_count,input_tokens,
        cache_read_input_tokens,output_tokens,computed_total_tokens,duration_ms, PRIMARY KEY(session_id,turn_id));
      CREATE TABLE model_usage (session_id,turn_id,query_source,computed_total_tokens);
    `);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("counts every session/turn pair once, keeps cache separate and excludes unrelated prefixes and earlier parallel work", () => {
    const [a, b] = PREFIXES;
    db.exec(`
      INSERT INTO tool_usage VALUES
        ('secret','turn','${a}search_text','completed',100,150,50,10),
        ('secret','turn','${b}search_text','completed',101,121,20,12),
        ('secret','turn','${a}index_status','completed',100,110,10,30),
        ('second','turn','${b}read_symbol','error',145,155,10,1),
        ('second','turn','${b}search_docs','cancelled',144,NULL,NULL,NULL),
        ('secret',NULL,'${a}read_symbol','running',140,NULL,NULL,NULL),
        ('secret','turn','Read','completed',119,165,46,200),
        ('secret','turn','Read','completed',121,160,39,100),
        ('secret','turn','Read','completed',151,170,19,27),
        ('secret','turn','PowerShell','completed',125,175,50,20),
        ('secret','turn','Bash','completed',155,160,5,20),
        ('secret','turn','Grep','completed',156,159,3,17),
        ('second','turn','Glob','completed',160,161,1,13),
        ('secret','other','${a}search_file','completed',99,111,12,10),
        ('secret','other','${a}search_file','completed',201,210,9,11),
        ('secret','other','mcp__other__search_text','completed',115,141,26,9);
      INSERT INTO turn_usage VALUES
        ('secret','turn','completed',2,9,100,80,10,110,200),
        ('second','turn','running',1,3,20,4,5,25,NULL),
        ('secret','other','completed',8,15,999,999,999,999,999);
      INSERT INTO model_usage VALUES
        ('secret','turn','main_turn',60),('secret','turn','main_turn',50),
        ('secret','turn','subagent',888),('second','turn','main_turn',25);
    `);
    const before = readFileSync(path);
    const snapshot = hostUsage(100, 200, path, { salt: "salt", turns: new Set([turnKey("salt", "secret", "turn")!]) });
    expect(readFileSync(path)).toEqual(before);
    expect(JSON.stringify(snapshot)).not.toContain("secret");
    expect(snapshot).toMatchObject({
      error: null, calls: 5, sessions: 2, turns: 2, probes: 1, unlinked: 1, shared: 1, completed: 2, errors: 1,
      cancelled: 1, other: 1, measured: 3, bytes: 23, timed: 2, median: 35, p95: 50, eligible: 1,
      usage: { matched: 2, completed: 1, requests: 3, tools: 12, input: 120, cached: 84, output: 15, tokens: 135, timed: 1 },
      models: { matched: 2, requests: 3, tokens: 135 },
    });
    if (!("later" in snapshot)) throw new Error("missing host usage");
    expect(snapshot.tools[0]).toMatchObject({ calls: 2, completed: 2, median: 35, bytes: 22 });
    expect(snapshot.later).toMatchObject([
      { name: "Read", turns: 1, calls: 2, bytes: 127 }, { name: "Grep", turns: 1, calls: 1 },
      { name: "Glob", turns: 0 }, { name: "Shell", turns: 1, calls: 2, bytes: 40 }, { name: "Agent", turns: 0 },
    ]);
  });

  it("groups exact session ancestry once per model request across turns without adding parallel durations", () => {
    db.exec(`
      CREATE TABLE session(id PRIMARY KEY,parent_id);
      INSERT INTO session VALUES ('private-root',NULL),('branch','private-root'),('nested','branch'),('other',NULL),
        ('lost','gone'),('cycle','cycle2'),('cycle2','cycle');
      INSERT INTO tool_usage VALUES ('branch','t1','${PREFIXES[1]}search_text','completed',111,114,3,4),
        ('private-root','t1','${PREFIXES[0]}read_symbol','completed',111,115,4,5),
        ('private-root','t1','${PREFIXES[0]}search_file','completed',111,115,4,5),
        ('other','t1','${PREFIXES[0]}index_status','completed',111,115,4,5);
      DROP TABLE model_usage;
      CREATE TABLE model_usage(id,session_id,turn_id,query_source,input_tokens,cache_read_input_tokens,
        output_tokens,computed_total_tokens,started_at,duration_ms);
      INSERT INTO model_usage VALUES
        ('r1','private-root','t1','main_turn',100,80,5,105,110,80),
        ('r1','private-root','t1','main_turn',100,80,5,105,110,80),
        ('r2','private-root','t2','main_turn',20,15,3,23,180,10),
        ('r3','branch','t1','subagent',40,30,5,45,115,70),
        ('r4','nested','x','subagent',5,2,1,6,117,65),
        ('r5','private-root','t1','session_title',100,9,10,110,110,8),
        ('r6','other','t1','main_turn',100,20,10,110,110,55),
        ('r7','branch','x','subagent',100,9,10,110,98,4),
        ('r8','lost','x','subagent',100,9,10,110,110,9),
        ('r9','cycle','x','subagent',100,9,10,110,110,9),
        ('r10','branch','x','main_turn',100,9,10,110,110,9),
        ('r11','other',NULL,'main_turn',3,4,0,3,116,6),
        (NULL,'private-root','t1','main_turn',1,0,0,1,116,6),
        ('conflict','other','t1','main_turn',1,0,0,1,116,6),
        ('conflict','branch','t2','subagent',1,0,0,1,116,6);
    `);
    const report = hostUsage(100, 200, path);
    if (!("families" in report)) throw new Error("missing report");
    expect(report.families).toMatchObject({
      excluded: 5, duplicates: 2,
      withIndex: {
        roots: 1, children: 2, turns: 2, multiTurn: 1,
        main: { requests: 2, cached: 95, uncached: 25, output: 8, tokens: 128 },
        child: { requests: 2, cached: 32, uncached: 13, output: 6, tokens: 51 },
        total: { requests: 4, measured: 4, cached: 127, uncached: 38, output: 14, tokens: 179 },
      },
      withoutIndex: { roots: 1, children: 0, unknownTurns: 1, total: { requests: 2, measured: 1, tokens: 110 } },
    });
    expect(JSON.stringify(report.families)).not.toMatch(/duration|private-root|nested|branch|r11/);
    db.exec("DROP TABLE session");
    expect(hostUsage(100, 200, path)).toMatchObject({ families: null, calls: 3 });
  });

  it("retains available metrics for empty, incomplete and older databases", () => {
    expect(hostUsage(0, 200, path)).toMatchObject({ calls: 0, median: null, usage: { matched: 0, tokens: null } });
    db.exec(`INSERT INTO tool_usage VALUES ('x','t','${PREFIXES[0]}search_file','completed',15,NULL,NULL,NULL);
      DROP TABLE model_usage;`);
    expect(hostUsage(0, 200, path)).toMatchObject({ calls: 1, eligible: 0, median: null, bytes: null, models: null, usage: { matched: 0, input: null } });
    db.exec("DROP TABLE turn_usage");
    expect(hostUsage(0, 200, path)).toMatchObject({ calls: 1, usage: null });
    db.exec("DROP TABLE tool_usage");
    expect(hostUsage(0, 200, path)).toEqual({ error: "schema" });
  });

  it("does not create a missing database or wait indefinitely for an exclusive lock", () => {
    const missing = join(dir, "missing");
    expect(hostUsage(0, 200, missing)).toEqual({ error: "missing" });
    expect(existsSync(missing)).toBe(false);
    db.exec("BEGIN EXCLUSIVE");
    expect(hostUsage(0, 200, path)).toEqual({ error: "busy" });
    db.exec("ROLLBACK");
  });
});
