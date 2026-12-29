import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

/**
 * Indexes a real repository with the built plugin and times a few queries.
 * Usage: node scripts/bench.mjs <projectDir> [--keep] [--queries <jsonFile>]
 * BENCH_QUERIES may hold a JSON array of { tool, args, summarize? } (summarize is JS over the payload).
 */
const root = resolve(import.meta.dirname, "..");
const serverPath = join(root, "plugins", "zcode-code-index", "mcp-server.mjs");
const project = resolve(process.argv[2] ?? "");
const keep = process.argv.includes("--keep");
if (!process.argv[2]) {
  console.error("usage: node scripts/bench.mjs <projectDir> [--keep]");
  process.exit(2);
}
const dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-bench-"));

const child = spawn(process.execPath, [serverPath], {
  cwd: project,
  env: { ...process.env, ZCODE_PROJECT_DIR: project, ZCODE_PLUGIN_DATA: dataDir, ZCODE_CODE_INDEX_DEBUG: "1" },
  stdio: ["pipe", "pipe", "pipe"],
});
const stderrLines = [];
child.stderr.on("data", (chunk) => {
  for (const line of String(chunk).split(/\r?\n/)) if (line) stderrLines.push(line);
});
const pending = new Map();
let nextId = 1;
const reader = createInterface({ input: child.stdout });
reader.on("line", (line) => {
  const message = JSON.parse(line);
  const entry = pending.get(message.id);
  if (entry) {
    pending.delete(message.id);
    entry(message.result);
  }
});
const request = (method, params) => {
  const id = nextId++;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((done) => pending.set(id, done));
};
const call = async (name, args) => {
  const started = performance.now();
  const result = await request("tools/call", { name, arguments: args });
  const ms = Math.round(performance.now() - started);
  return { value: JSON.parse(result.content[0].text), ms, isError: Boolean(result.isError) };
};

const exited = new Promise((done) => child.once("exit", done));
const boot = performance.now();
await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "0" } });
child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

let last = "";
let status;
for (;;) {
  status = (await call("index_status", {})).value;
  const progress = status.indexing ? `${status.indexing.done}/${status.indexing.total} ${status.indexing.filesPerSecond}/s` : "-";
  const line = `${status.state} indexed=${status.filesIndexed} pending=${status.filesPending} failed=${status.filesFailed} symbols=${status.symbols} refs=${status.references} progress=${progress}`;
  if (line !== last) {
    console.log(`[${((performance.now() - boot) / 1000).toFixed(1)}s] ${line}`);
    last = line;
  }
  if (status.state === "ready" && status.filesPending === 0 && status.filesIndexed > 0) break;
  if (status.state === "error") break;
  await new Promise((r) => setTimeout(r, status.indexing ? 2000 : 300));
}
const totalSeconds = ((performance.now() - boot) / 1000).toFixed(1);
let dbSize = "n/a";
try {
  const projectsDir = join(dataDir, "projects");
  for (const entry of await readdir(projectsDir)) {
    const info = await stat(join(projectsDir, entry, "index.sqlite"));
    dbSize = `${(info.size / 1024 / 1024).toFixed(1)} MB`;
  }
} catch {
  // size is informational only
}
console.log(`\nCOLD INDEX: ${totalSeconds}s, ${status.filesIndexed} files, ${status.symbols} symbols, ${status.references} refs, db ${dbSize}, mode ${status.workerMode}, via ${status.totalFilesInListing} listed files\n`);

// Re-scan on a warm index: how long does a no-op refresh + query take?
const warm = await call("search_symbol", { query: status.symbols > 1000 ? "e" : "a", limit: 1 });
console.log(`warm query (includes no-op scan when due): ${warm.ms} ms\n`);

for (const query of JSON.parse(process.env.BENCH_QUERIES ?? "[]")) {
  const result = await call(query.tool, query.args);
  const summary = query.summarize ? new Function("value", query.summarize)(result.value) : JSON.stringify(result.value).slice(0, 300);
  console.log(`${result.ms} ms  ${query.tool} ${JSON.stringify(query.args)}\n    ${summary}`);
}

child.stdin.end();
child.kill();
await exited;
reader.close();
const warnings = stderrLines.filter((line) => /warn|error|failed/.test(line));
if (warnings.length > 0) console.log(`\nserver warnings (${warnings.length}):\n${warnings.slice(0, 40).join("\n")}`);
if (keep) console.log(`\ndata kept at ${dataDir} (log: ${join(dataDir, "logs", "index.log")})`);
else await rm(dataDir, { recursive: true, force: true });
process.exit(0);
