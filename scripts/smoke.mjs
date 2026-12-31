import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

/**
 * End-to-end smoke test of the built plugin: spawns `plugins/zcode-code-index/mcp-server.mjs`
 * over stdio (real worker threads), exercises every tool on a throwaway project, then
 * checks all four hook modes. Usage: node scripts/smoke.mjs [projectDir]
 */
const root = resolve(import.meta.dirname, "..");
// The Windows launcher can find Git Bash even when sh is not globally on PATH.
const sh = process.platform === "win32" ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")]
  .filter(Boolean).map((base) => join(base, "Git", "bin", "sh.exe")).find(existsSync) ?? "sh" : "sh";
const serverPath = join(root, "plugins", "zcode-code-index", "mcp-server.mjs");
const project = process.argv[2] ? resolve(process.argv[2]) : await createProject();
const dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-smoke-data-"));
const canonicalProject = resolve(project).split("\\").join("/");
const projectKey = createHash("sha256").update(process.platform === "win32" ? canonicalProject.toLowerCase() : canonicalProject).digest("hex").slice(0, 16);
const summaryPath = join(dataDir, "projects", projectKey, "summary.json");
// Isolate from the user's real ZCode project database; the smoke test creates its own fixture.
const projectDbPath = join(dataDir, "zcode-projects.sqlite");
process.env.ZCODE_CODE_INDEX_PROJECT_DB = projectDbPath;
process.env.ZCODE_SESSION_DB_PATH = join(dataDir, "sessions.sqlite");

async function createProject() {
  const dir = await mkdtemp(join(tmpdir(), "zcode-code-index-smoke-project-"));
  const write = async (relativePath, content) => {
    await mkdir(dirname(join(dir, relativePath)), { recursive: true });
    await writeFile(join(dir, relativePath), content, "utf8");
  };
  await write(
    "src/store.ts",
    `import { beta } from "./util";
/** Holds items. */
export class Store {
  items: string[] = [];
  add(item: string) { this.items.push(item); return beta(item); }
}
export function alpha(n: number) { return new Store().add(String(n)); }
`,
  );
  await write("src/util.ts", `export function beta(s: string) { return s.trim(); }\n`);
  await write(
    "src/main.ts",
    `import { alpha } from "./store";
alpha(1);
`,
  );
  await write(
    "app/Sample.java",
    `package app;
import java.util.List;
/** Service. */
public class Service {
  public int serve(List<String> xs) { return xs.size() + helper(); }
  private static int helper() { return 1; }
}
`,
  );
  await write(
    "docs/readme.md",
    `# Docs

Overview of the smoke project.

## Dynamic tabs

动态页签展示最新动态和提醒。

## Other

Unrelated section.
`,
  );
  await write("sql/tasks.sql", "-- tasks\nSELECT '直播审核' FROM tasks\nWHERE active = 1;\n");
  await write("app/Big.java", "package app;\nclass Big {\n" + "  // padding\n".repeat(120) + "  void go() {}\n}\n");
  await write("app/Other.java", "package app;\nclass Other { void go() {} }\n");
  await write("app/Flow.java", `package app;
interface AuditTaskRepository extends IRepository<AuditTask> { void submit(); }
class Flow {
  private final AuditTaskRepository taskRepository;
  void execute() { taskRepository.getById(1); taskRepository.submit(); }
  void getById(int id) {}
}
interface Sender { void sendNow(); }
class Courier implements Sender { public void sendNow() {} }
`);
  return dir;
}

const child = spawn(process.execPath, [serverPath], {
  cwd: project,
  env: { ...process.env, ZCODE_PROJECT_DIR: project, ZCODE_PLUGIN_DATA: dataDir },
  stdio: ["pipe", "pipe", "pipe"],
});
const stderr = [];
child.stderr.on("data", (chunk) => stderr.push(String(chunk)));

let nextId = 1;
const pending = new Map();
const reader = createInterface({ input: child.stdout });
reader.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    console.error("non-JSON stdout line:", line);
    return;
  }
  if (message.id !== undefined && pending.has(message.id)) {
    const { resolve: done, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else done(message.result);
  }
});

function request(method, params) {
  const id = nextId++;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return new Promise((resolvePromise, reject) => pending.set(id, { resolve: resolvePromise, reject }));
}
function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
}

/** Fresh, sequential stdio client for restart, switch and multi-root checks. */
async function withServer(run) {
  const server = spawn(process.execPath, [serverPath], {
    cwd: project, env: { ...process.env, ZCODE_PROJECT_DIR: project, ZCODE_PLUGIN_DATA: dataDir }, stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = new Promise((done) => server.once("close", done));
  const responses = createInterface({ input: server.stdout });
  const lines = responses[Symbol.asyncIterator]();
  let id = 0;
  const send = (message) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const call = async (method, params) => {
    send({ method, params, id: ++id });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error("MCP server exited before replying to " + method);
      const message = JSON.parse(line.value);
      if (message.id !== id) continue;
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
  };
  const timeout = setTimeout(() => server.kill(), 30_000);
  try {
    await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
    send({ method: "notifications/initialized", params: {} });
    await run(async (name, args, _meta) => text(await call("tools/call", { name, arguments: args, _meta })));
  } finally {
    clearTimeout(timeout);
    responses.close();
    server.kill();
    await closed;
  }
}

const failures = [];
function check(condition, label) {
  console.log(`${condition ? "ok  " : "FAIL"} ${label}`);
  if (!condition) failures.push(label);
}
const started = Date.now();
const text = (result) => JSON.parse(result.content[0].text);

try {
  const pluginRoot = join(root, "plugins", "zcode-code-index");
  const builtManifest = JSON.parse(await readFile(join(pluginRoot, ".zcode-plugin", "plugin.json"), "utf8"));
  const agentMarkdown = await readFile(join(pluginRoot, "agents", "code-index-explorer.md"), "utf8").catch(() => "");
  const agentHeader = agentMarkdown.split(/^---\r?$/m)[1] ?? "";
  const skillMarkdown = await readFile(join(pluginRoot, "skills", "code-index", "SKILL.md"), "utf8");
  check(
    builtManifest.agents === "agents" &&
      /^---\r?\n[\s\S]*name: code-index-explorer[\s\S]*\r?\n---/.test(agentMarkdown) &&
      agentMarkdown.includes("mcp__plugin_zcode-code-index_code-index__search_symbol"),
    "bundled code-index-explorer subagent ships with the plugin",
  );
  check(/^maxTurns: 16\r?$/m.test(agentHeader) && /^injectAgentsMd: false\r?$/m.test(agentHeader) && !/^model:/m.test(agentHeader),
    "bundled agent declares maxTurns 16, no AGENTS.md injection and no model override");
  check([agentMarkdown, skillMarkdown].every((s) => s.includes("includeCalls") && s.includes("file:line") && s.includes("详细调查")),
    "bundled agent and skill cover combined reads, evidence and explicit detail requests");

  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke", version: "0" },
  });
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const market = JSON.parse(await readFile(join(root, "marketplace.json"), "utf8"));
  const buildInfo = JSON.parse(await readFile(join(pluginRoot, "BUILD_INFO.json"), "utf8"));
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(root, "plugin", ".zcode-plugin", "plugin.json"), "utf8"));
  const readme = await readFile(join(root, "README.md"), "utf8");
  const cliVersion = await new Promise((resolve, reject) => {
    const cli = spawn(process.execPath, [serverPath, "--version"]);
    let out = "";
    cli.stdout.on("data", chunk => out += chunk);
    cli.once("error", reject);
    cli.once("close", code => resolve(code === 0 ? out.trim() : ""));
  });
  check([init.serverInfo?.version, cliVersion, lock.version, lock.packages[""].version, market.plugins[0].version,
    manifest.version, builtManifest.version, buildInfo.version].every(v => v === pkg.version) &&
    readme.includes("### " + pkg.version) && readme === await readFile(join(pluginRoot, "README.md"), "utf8"),
    "MCP, --version, lockfile, manifests, build info and README agree");
  check(Boolean(init.serverInfo?.name), `initialize -> ${init.serverInfo?.name} ${init.serverInfo?.version}`);
  notify("notifications/initialized", {});

  const tools = await request("tools/list", {});
  const names = tools.tools.map((tool) => tool.name).sort();
  check(
    JSON.stringify(names) ===
      JSON.stringify(["analyze_calls", "find_references", "get_file_structure", "get_symbol_at", "index_status", "read_symbol", "search_docs", "search_file", "search_symbol", "search_text"]),
    `tools/list -> ${names.join(", ")}`,
  );

  check(names.every((name) => agentMarkdown.includes(`mcp__plugin_zcode-code-index_code-index__${name}`)), "explorer allows every MCP tool");
  check(["read_symbol", "search_text"].every((name) => tools.tools.find((t) => t.name === name)?.annotations?.readOnlyHint), "new tools advertise read-only access");
  const schema = (name) => tools.tools.find((t) => t.name === name)?.inputSchema.properties;
  check(schema("read_symbol").includeCalls?.type === "boolean" && schema("search_text").context?.type === "integer" &&
    !(schema("search_text").context.maximum < 6), "MCP schema advertises includeCalls and accepts context 6");

  // Reading index_status first would mask a regression to indexing on first tool use.
  if (!process.argv[2]) {
    let summary;
    for (let i = 0; i < 120; i++) {
      const raw = await readFile(summaryPath, "utf8").catch(() => "");
      summary = raw && JSON.parse(raw).summary;
      if (summary?.filesIndexed >= 5 && summary.filesPending === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    check(summary?.filesIndexed >= 5 && summary.filesPending === 0, "MCP indexes the workspace before the first tools/call");
  }

  let status;
  for (let i = 0; i < 100; i++) {
    status = text(await request("tools/call", { name: "index_status", arguments: {} }));
    if (status.filesPending === 0 && status.filesIndexed > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check(status.filesIndexed >= 5 && status.filesPending === 0, `index_status -> ${status.filesIndexed} indexed, ${status.filesPending} pending, worker=${status.workerMode}`);
  check(status.workerMode === "workers", "indexing ran in worker threads");
  check(status.docSections >= 3, `index_status docs -> ${status.docSections} doc sections`);

  const search = text(await request("tools/call", { name: "search_symbol", arguments: { query: "beta" } }));
  check(search.symbols.length === 1 && search.symbols[0].file === "src/util.ts", `search_symbol beta -> ${search.symbols[0]?.name} @ ${search.symbols[0]?.file}:${search.symbols[0]?.line}`);

  const outline = text(await request("tools/call", { name: "get_file_structure", arguments: { file: "src/store.ts" } }));
  check(outline.outline.length === 2 && outline.outline[0].name === "Store" && outline.outline[0].doc === "Holds items.", `get_file_structure -> ${outline.outline.map((n) => `${n.kind} ${n.name}(${n.children?.length ?? 0})`).join(", ")}`);

  const queryTool = async (name, args) => text(await request("tools/call", { name, arguments: args }));
  const ambiguous = await queryTool("read_symbol", { name: "sendNow" });
  check(!ambiguous.source && ambiguous.candidates[0].hasBody && ambiguous.candidates[1].hasBody === false &&
    (await queryTool("read_symbol", ambiguous.retry)).source === "public void sendNow() {}",
    "bundled extractor preserves method bodies and precise read_symbol retries");
  const minimal = await queryTool("get_file_structure", { file: "src/store.ts", detail: "minimal", kinds: ["method"] });
  check(minimal.outline.length === 1 && minimal.outline[0].children.length === 1 && !("signature" in minimal.outline[0]) &&
    minimal.outline[0].children[0].endLine === 5, "minimal method outline keeps Store.add with its parent");
  const method = await queryTool("read_symbol", { name: "add", container: "Store" });
  const byLine = await queryTool("read_symbol", { file: "src/store.ts", line: 5 });
  check(method.source?.includes("beta(item)") && method.startLine === 5 && method.endLine === 5 && byLine.source === method.source,
    "read_symbol resolves by name or position");
  const bounded = await queryTool("read_symbol", { name: "Store", maxLines: 1, maxChars: 512 });
  check(bounded.truncated && bounded.endLine === 3 && JSON.stringify(bounded).length <= 512, "read_symbol honors output limits");
  const big = await queryTool("read_symbol", { name: "Big", includeCalls: true });
  check(!big.source && !big.calls && big.mode === "outline" && big.truncated && big.outline[0]?.line === 123,
    "read_symbol suggests a method in an oversized type");
  const missing = await queryTool("read_symbol", { file: "app/Flow.java", line: 1, name: "execute" });
  const candidate = missing.candidates?.[0];
  check(!missing.source && missing.error && candidate?.file === "app/Flow.java" && candidate.line === 5 && candidate.column === 3,
    "read_symbol suggests an exact retry on a conflicting name and position");
  const combined = await queryTool("read_symbol", { file: candidate.file, line: candidate.line, column: candidate.column, includeCalls: true });
  check(combined.source?.includes("taskRepository.submit()") && combined.calls?.targets?.length === 1 &&
    combined.calls.targets[0].symbol === "app.AuditTaskRepository.submit" && combined.calls.targets[0].via[0].line === 5 &&
    combined.calls.targets[0].via[0].confidence === "high" && !method.calls, "read_symbol returns verified source and optional direct calls");
  const sql = await queryTool("search_text", { query: "直播审核", paths: ["sql"], extensions: ["sql"], context: 1 });
  check(sql.matches?.length === 1 && sql.matches[0].line === 2 && sql.matches[0].before[0] === "-- tasks" &&
    sql.matches[0].after[0].includes("active"), "search_text finds SQL with context");
  const limited = await queryTool("search_text", { query: "beta", limit: 1, maxChars: 512 });
  check(limited.truncated && limited.matches.length === 1 && JSON.stringify(limited).length <= 512, "search_text honors match and JSON limits");
  const clamped = await queryTool("search_text", { query: "直播审核", paths: ["sql"], context: 6, limit: 201, maxChars: 25000 });
  check(clamped.adjusted?.context === 5 && clamped.adjusted.limit === 200 && clamped.adjusted.maxChars === 24000 &&
    clamped.matches?.[0]?.line === 2, "search_text clamps context 6 and oversized budgets at the MCP boundary");
  for (const args of [{ context: 1.5 }, { context: "6" }, { limit: 0 }, { maxChars: 1 }, { extensions: ["../"] }]) {
    const invalid = await request("tools/call", { name: "search_text", arguments: { query: "beta", ...args } });
    check(invalid.isError === true, `search_text still rejects ${JSON.stringify(args)}`);
  }
  const cap = await queryTool("analyze_calls", { name: "alpha", direction: "incoming", maxNodes: 1 });
  check(cap.truncated && cap.nodes === 1 && !cap.tree.children, "analyze_calls counts the root and caps file-level callers");
  const flow = await queryTool("analyze_calls", { name: "execute", container: "Flow", direction: "outgoing", depth: 1 });
  check(flow.nodes === 2 && flow.tree.children[0].symbol === "app.AuditTaskRepository.submit" &&
    flow.tree.children[0].via[0].confidence === "high", "Java field resolution omits unknown inherited targets");

  const storeLine = (await readFile(join(project, "src", "store.ts"), "utf8")).split(/\r?\n/)[4];
  const betaColumn = storeLine.indexOf("beta") + 1;
  const at = text(await request("tools/call", { name: "get_symbol_at", arguments: { file: "src/store.ts", line: 5, column: betaColumn } }));
  check(at.resolved?.resolutions?.[0]?.symbol?.qualifiedName === "beta" && at.resolved.resolutions[0].confidence === "high", `get_symbol_at beta call -> ${at.resolved?.resolutions?.[0]?.symbol?.qualifiedName} (${at.resolved?.resolutions?.[0]?.confidence})`);

  const refs = text(await request("tools/call", { name: "find_references", arguments: { name: "beta" } }));
  check(refs.references.length === 1 && refs.references[0].file === "src/store.ts", `find_references beta -> ${refs.references.length} refs in ${refs.files} file(s)`);

  const incoming = text(await request("tools/call", { name: "analyze_calls", arguments: { name: "alpha", direction: "incoming" } }));
  check(incoming.tree.children.length === 1 && incoming.tree.children[0].fileLevel === "src/main.ts", `analyze_calls incoming alpha -> ${incoming.tree.children.map((c) => c.symbol ?? `file-level:${c.fileLevel}`).join(", ")}`);

  const outgoing = text(await request("tools/call", { name: "analyze_calls", arguments: { name: "add", container: "Store", direction: "outgoing" } }));
  check(outgoing.tree.children.map((c) => c.symbol).join(",") === "beta" && outgoing.tree.children[0].via[0].line === 5, `analyze_calls outgoing Store.add -> ${outgoing.tree.children.map((c) => `${c.symbol}@${c.via[0]?.file}:${c.via[0]?.line}`).join(", ")}`);

  const javaRefs = text(await request("tools/call", { name: "find_references", arguments: { name: "helper", container: "Service" } }));
  check(javaRefs.references.length === 1 && javaRefs.references[0].file === "app/Sample.java", `find_references Service.helper -> ${javaRefs.references.length} ref`);

  const files = text(await request("tools/call", { name: "search_file", arguments: { pattern: "*.ts" } }));
  const filePaths = files.folders.flatMap((folder) => folder.files.map((name) => (folder.dir ? `${folder.dir}/${name}` : name)));
  check(JSON.stringify(filePaths) === JSON.stringify(["src/main.ts", "src/store.ts", "src/util.ts"]), `search_file *.ts -> ${filePaths.join(", ")}`);

  const docs = text(await request("tools/call", { name: "search_docs", arguments: { query: "动态 提醒" } }));
  check(
    docs.matches.length === 1 && docs.matches[0].file === "docs/readme.md" && docs.matches[0].headingPath === "Docs > Dynamic tabs",
    `search_docs 动态 提醒 -> ${docs.matches.map((m) => `${m.headingPath}@${m.file}:${m.line}`).join(", ")}`,
  );
  const docOutline = text(await request("tools/call", { name: "get_file_structure", arguments: { file: "docs/readme.md" } }));
  check(
    docOutline.kind === "document" && docOutline.outline.length === 1 && docOutline.outline[0].children.length === 2,
    `get_file_structure docs/readme.md -> ${docOutline.outline.map((n) => `${n.name}(${n.children?.length ?? 0})`).join(", ")}`,
  );

  // Restart on the same data dir: the stored index must be reused without re-indexing.
  reader.close();
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  await withServer(async (tool) => {
    const again = await tool("search_symbol", { query: "Service" });
    check(again.symbols[0]?.name === "Service" && again.symbols[0]?.qualifiedName === undefined, `restart reuses index -> ${again.symbols[0]?.name} @ ${again.symbols[0]?.file}:${again.symbols[0]?.line}`);
  });

  // Per-project switch: a disabled project answers with state "disabled" and hooks stay quiet.
  const settingsFile = join(dataDir, "settings.json");
  await writeFile(settingsFile, JSON.stringify({ version: 1, projects: { [projectKey]: { enabled: false } } }), "utf8");
  await withServer(async (tool) => {
    for (const [name, args] of [["search_symbol", { query: "beta" }], ["index_status", {}], ["read_symbol", { name: "beta" }], ["search_text", { query: "alpha" }]]) {
      const result = await tool(name, args);
      check(result.disabled && result.state === "disabled" && !result.source && !result.matches, `disabled project -> ${name} honors switch`);
    }
  });
  const disabledHookOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "session-start"], { env: { ...process.env, ZCODE_PLUGIN_DATA: dataDir }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project })}
`);
  });
  check(/disabled/.test(JSON.parse(disabledHookOut).hookSpecificOutput?.additionalContext || ""), "hook session-start mentions disabled index");
  const disabledPromptOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: { ...process.env, ZCODE_PLUGIN_DATA: dataDir }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "直播审核执行流程" })}
`);
  });
  check(disabledPromptOut.trim() === "", "hook prompt stays silent while index disabled");
  await rm(settingsFile, { force: true });

  // Hook modes.
  const hookEnv = { ...process.env, ZCODE_PLUGIN_DATA: dataDir };
  const sessionOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "session-start"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project })}\n`);
  });
  const sessionJson = JSON.parse(sessionOut);
  check(
    sessionJson.hookSpecificOutput?.hookEventName === "SessionStart" &&
      /index is available/.test(sessionJson.hookSpecificOutput.additionalContext) &&
      /code-index-explorer/.test(sessionJson.hookSpecificOutput.additionalContext),
    "hook session-start emits context and points at code-index-explorer",
  );

  const promptOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "请帮我看看 直播 审核是如何执行的。" })}\n`);
  });
  const promptHook = JSON.parse(promptOut).hookSpecificOutput;
  check(promptHook?.hookEventName === "UserPromptSubmit" && /analyze_calls.*depth 1.*read_symbol/.test(promptHook.additionalContext),
    "hook suggests a shallow trace for a workflow question");
  const quiet = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "请执行 npm test" })}\n`);
  });
  check(quiet.trim() === "", "hook prompt stays silent for unrelated prompts");
  const docPromptOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "需求文档里的动态页签是怎么设计的？" })}\n`);
  });
  check(/search_docs/.test(JSON.parse(docPromptOut).hookSpecificOutput?.additionalContext || ""), "hook prompt matches documentation question");

  // The sh wrappers used by hooks.json.
  const hooksDir = join(root, "plugins", "zcode-code-index", "hooks");
  const wrapper = await new Promise((done) => {
    const p = spawn(sh, [join(hooksDir, "advise-prompt")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "where is alpha defined?" })}\n`);
  });
  check(wrapper.code === 0 && JSON.parse(wrapper.out).hookSpecificOutput?.hookEventName === "UserPromptSubmit", "sh wrapper advise-prompt works");
  const sessionWrapper = await new Promise((done) => {
    const p = spawn(sh, [join(hooksDir, "advise-session")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(`${JSON.stringify({ cwd: project })}\n`);
  });
  check(sessionWrapper.code === 0 && JSON.parse(sessionWrapper.out).hookSpecificOutput?.hookEventName === "SessionStart", "sh wrapper advise-session works");

  // PreToolUse / PostToolUse hooks: subagent prompt guidance, session index tracking and broad-search reminders.
  const agentPreOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "pre-tool"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-agent",
        tool_name: "Agent",
        tool_use_id: "call-smoke-agent",
        tool_input: { description: "find alpha", prompt: "Find alpha.", subagent_type: "general-purpose" },
      })}\n`,
    );
  });
  const agentPre = JSON.parse(agentPreOut);
  check(
    agentPre.hookSpecificOutput?.hookEventName === "PreToolUse" && /code-index subagent guidance/.test(agentPre.hookSpecificOutput?.updatedInput?.prompt || ""),
    "hook pre-tool appends subagent guidance",
  );

  const explorePreOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "pre-tool"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-explore",
        tool_name: "Agent",
        tool_use_id: "call-smoke-explore",
        tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
      })}\n`,
    );
  });
  const explorePre = JSON.parse(explorePreOut);
  check(
    explorePre.hookSpecificOutput?.hookEventName === "PreToolUse" &&
      /code-index explore guidance/.test(explorePre.hookSpecificOutput?.updatedInput?.prompt || "") &&
      !explorePre.hookSpecificOutput?.additionalContext,
    "hook pre-tool appends reading guidance to Explore dispatches",
  );

  const explorerPreOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "pre-tool"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-index-explorer",
        tool_name: "Agent",
        tool_use_id: "call-smoke-index-explorer",
        tool_input: { description: "explore with index", prompt: "Where is alpha defined?", subagent_type: "code-index-explorer" },
      })}\n`,
    );
  });
  check(explorerPreOut.trim() === "", "hook pre-tool leaves code-index-explorer dispatch prompts untouched");

  const postOut = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "post-tool"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-post",
        tool_name: "Grep",
        tool_use_id: "call-smoke-post",
        tool_input: { pattern: "Service" },
        tool_response: { numFiles: 20, truncated: false, filenames: [] },
      })}\n`,
    );
  });
  const postJson = JSON.parse(postOut);
  check(
    postJson.hookSpecificOutput?.hookEventName === "PostToolUse" && /search_symbol/.test(postJson.hookSpecificOutput?.additionalContext || ""),
    "hook post-tool reminds on broad search result",
  );

  const preWrapper = await new Promise((done) => {
    const p = spawn(sh, [join(hooksDir, "advise-tool-pre")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-pre-wrapper",
        tool_name: "Agent",
        tool_use_id: "call-smoke-pre-wrapper",
        tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "general-purpose" },
      })}\n`,
    );
  });
  check(preWrapper.code === 0 && JSON.parse(preWrapper.out).hookSpecificOutput?.hookEventName === "PreToolUse", "sh wrapper advise-tool-pre works");
  const postWrapper = await new Promise((done) => {
    const p = spawn(sh, [join(hooksDir, "advise-tool-post")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(
      `${JSON.stringify({
        cwd: project,
        session_id: "smoke-post-wrapper",
        tool_name: "Glob",
        tool_use_id: "call-smoke-post-wrapper",
        tool_input: { pattern: "**/*" },
        tool_response: { numFiles: 30, truncated: true, filenames: [] },
      })}\n`,
    );
  });
  check(postWrapper.code === 0 && JSON.parse(postWrapper.out).hookSpecificOutput?.hookEventName === "PostToolUse", "sh wrapper advise-tool-post works");

  // Standalone lightweight hook entry used by hooks.json for Bash tool calls.
  const hookEntry = join(root, "plugins", "zcode-code-index", "hook.mjs");
  const runBashHook = (id, command) => new Promise((done) => {
    const p = spawn(process.execPath, [hookEntry, "pre-tool"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(`${JSON.stringify({ cwd: project, session_id: "smoke-bash-hook", tool_use_id: id, tool_name: "Bash", tool_input: { command } })}\n`);
  });
  const quietBash = await runBashHook("bash-0", "git status");
  const shellGrep1 = await runBashHook("bash-1", "cd src && grep -rn alpha .");
  const shellGrep2 = await runBashHook("bash-2", "grep -rn beta src");
  check(
    quietBash.code === 0 && quietBash.out.trim() === "" && shellGrep1.out.trim() === "" &&
      JSON.parse(shellGrep2.out).hookSpecificOutput?.additionalContext?.includes("Shell grep"),
    "hook.mjs reminds on consecutive broad shell greps and stays quiet on plain Bash",
  );
  await withServer(async (tool) => {
    const pathMissResult = await tool("search_text", { query: "alpha", paths: ["no/such/directory"] });
    check(
      pathMissResult.pathMiss === true && pathMissResult.scanned === 0 && pathMissResult.truncated === false &&
        typeof pathMissResult.hint === "string" && pathMissResult.hint.length > 0,
      "search_text flags pathMiss with a recovery hint when paths match no files",
    );
  });

  const log = await readFile(join(dataDir, "logs", "index.log"), "utf8").catch(() => "");
  check(/indexing finished/.test(log), "log file written under ZCODE_PLUGIN_DATA/logs");

  // Extension entry: activate with a minimal host context and drive the Index Manager view tools.
  const pluginDir = join(root, "plugins", "zcode-code-index");
  const extensionModule = await import(pathToFileURL(join(pluginDir, "extension-main.mjs")).href);
  const viewDefs = new Map();
  const commandHandlers = new Map();
  const fakeCtx = {
    extension: { id: "zcode-code-index@smoke", version: builtManifest.version, path: pluginDir, dataPath: dataDir },
    log: { info() {}, warn() {}, error() {} },
    commands: { register(id, handler) { commandHandlers.set(id, handler); return { dispose() {} }; } },
    views: {
      register(id, definition) { viewDefs.set(id, definition); return { dispose() {} }; },
      async open() {},
    },
    workbench: { async visibleSessions() { return [{ sessionId: "sess_smoke", focused: true, workspace: { workspacePath: project } }]; } },
  };
  await extensionModule.activate(fakeCtx);
  const managerView = viewDefs.get("index-manager");
  check(Boolean(managerView && commandHandlers.has("open-index-manager")), "extension registers index-manager view and command");
  const callView = (name, args) => managerView.tools[name].run(args ?? {}, {});
  const noStats = await callView("usage_report");
  check(noStats.ok && noStats.host.error === "missing" && !noStats.local && !existsSync(join(dataDir, "usage.sqlite")),
    "usage report handles missing host database and starts opted out");
  if (!process.argv[2]) {
    check((await callView("set_usage_enabled", { enabled: true })).ok, "enable offline plugin statistics");
    const context = { session_id: "sample-session", turn_id: "one-turn", runtime_scope: "main" };
    const nested = { "com.zcode/request-context": context };
    const fixture = new DatabaseSync(process.env.ZCODE_SESSION_DB_PATH);
    fixture.exec(`CREATE TABLE tool_usage(session_id,turn_id,tool_name,status,started_at,completed_at,duration_ms,output_bytes);
      INSERT INTO tool_usage VALUES('sample-session','one-turn','mcp__code-index__read_symbol','completed',${Date.now() - 10},${Date.now()},10,20);`);
    fixture.close();
    await new Promise((done) => {
      const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: hookEnv, stdio: ["pipe", "ignore", "inherit"] });
      p.once("close", done);
      p.stdin.end(JSON.stringify({ cwd: project, sessionId: context.session_id, turnId: context.turn_id, prompt: "查找定义" }));
    });
    await withServer(async (tool) => {
      await tool("index_status", {}, nested);
      await tool("read_symbol", { name: "go" }, nested);
      await tool("read_symbol", { name: "Big" }, context);
      await tool("read_symbol", { name: "beta" }, context);
      await tool("read_symbol", { name: "absentSmokeName" }, context);
      const before = (await callView("usage_report", { days: 7 })).local;
      check(before.ambiguous === 1 && before.outlines === 1 && before.recovered === 0 && before.members === 0,
        "unrelated source cannot resolve an ambiguous declaration or outline");
      await tool("read_symbol", { file: "app/Big.java", line: 123, name: "go" }, nested);
      const { local, host } = await callView("usage_report", { days: 1 });
      check(local.calls === 5 && local.probes === 1 && local.scopes.main === 5 && local.results.empty === 1 &&
        local.results.source === 2 && local.members === 1 && local.recovered === 1 && local.applicable.hit === 1 &&
        local.applicable.eligible === 1 && host.shared === 1 && !host.usage,
        "MCP flat and nested metadata, hook and read-only host facts correlate in the usage worker");
      check((await callView("set_usage_enabled", { enabled: false })).ok, "stop plugin recording");
      await tool("search_symbol", { query: "beta" }, context);
      check((await callView("usage_report")).local.calls === 5, "running MCP sees the switch");
    });
    await callView("clear_usage");
    const after = await callView("usage_report");
    check(after.local.first === null && !after.local.enabled && after.host.calls === 1, "clearing plugin stats preserves host records");
  }
  const firstList = await callView("list_projects");
  const listedProject = firstList.projects?.find((item) => item.roots?.some((entry) => entry.root === project));
  check(firstList.ok === true && Boolean(listedProject) && listedProject.current === true, `list_projects -> ${listedProject?.name ?? "missing"} (${firstList.projects?.length ?? 0})`);
  const toggledOff = await callView("set_project_enabled", { key: listedProject.key, enabled: false });
  check(toggledOff.ok === true && toggledOff.enabled === false, "set_project_enabled -> false");
  const deleted = await callView("delete_project", { key: listedProject.key });
  check(deleted.ok === true && (deleted.deleted === true || deleted.pending === true), `delete_project -> deleted=${deleted.deleted} pending=${deleted.pending}`);

  // Multi-root ZCode project: one project with two source folders, switched and indexed as a whole.
  const secondRoot = await mkdtemp(join(tmpdir(), "zcode-code-index-smoke-second-"));
  await mkdir(join(secondRoot, "lib"), { recursive: true });
  await writeFile(join(secondRoot, "lib", "extra.ts"), "export function extraHelper() { return 7; }\n", "utf8");
  const fixtureDb = new DatabaseSync(projectDbPath);
  fixtureDb.exec(`
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY, host_id TEXT NOT NULL, name TEXT NOT NULL,
      name_overridden INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
      pinned_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE project_roots (
      project_id TEXT NOT NULL, root_path TEXT NOT NULL, position INTEGER NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, root_path)
    );
  `);
  fixtureDb
    .prepare("INSERT INTO projects(project_id, host_id, name, name_overridden, position, pinned, deleted, created_at, updated_at) VALUES('p-smoke-multi', 'local', 'Smoke Multi', 0, 0, 0, 0, 1, 1)")
    .run();
  fixtureDb.prepare("INSERT INTO project_roots(project_id, root_path, position, is_primary) VALUES('p-smoke-multi', ?, 0, 1)").run(project);
  fixtureDb.prepare("INSERT INTO project_roots(project_id, root_path, position, is_primary) VALUES('p-smoke-multi', ?, 1, 0)").run(secondRoot);
  fixtureDb.close();

  const multiList = await callView("list_projects");
  const multi = multiList.projects?.find((item) => item.key === "zcode:p-smoke-multi");
  check(
    multi?.projectId === "p-smoke-multi" && multi.roots?.length === 2 && multi.roots[0]?.isPrimary === true,
    `multi-root project -> ${multi?.name ?? "missing"} roots=${multi?.roots?.length ?? 0}`,
  );
  const enabledMulti = await callView("set_project_enabled", { key: "zcode:p-smoke-multi", enabled: true });
  check(enabledMulti.ok === true && enabledMulti.enabled, "enable visible multi-root project");
  let multiDone = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    const current = await callView("list_projects");
    const entry = current.projects?.find((item) => item.key === "zcode:p-smoke-multi");
    if (entry?.job?.status === "done") {
      multiDone = entry;
      break;
    }
    if (entry?.job?.status === "error") throw new Error(entry.job.error ?? "multi-root update failed");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  check(Boolean(multiDone) && multiDone.stats.filesIndexed >= 5, `automatic multi-root index built -> ${multiDone?.stats.filesIndexed ?? 0} files`);
  const updateStarted = await callView("update_project", { key: "zcode:p-smoke-multi" });
  check(updateStarted.ok === true && updateStarted.job?.status === "running", "update_project (multi-root) started");
  await withServer(async (tool) => {
    const file = join(secondRoot, "lib", "extra.ts").replaceAll("\\", "/");
    const hit = await tool("search_text", { query: "extraHelper", paths: ["lib"], extensions: ["ts"] });
    check(hit.matches?.[0]?.file === file && hit.index?.roots?.length === 2, "search_text finds secondary-root file");
    const source = await tool("read_symbol", { file, line: 1 });
    check(source.source?.includes("return 7") && source.symbol.file === file, "read_symbol reads secondary-root absolute path");
  });
  const multiOff = await callView("set_project_enabled", { key: "zcode:p-smoke-multi", enabled: false });
  const settingsAfterToggle = JSON.parse(await readFile(settingsFile, "utf8"));
  check(
    multiOff.ok === true && settingsAfterToggle.zcodeProjects?.["p-smoke-multi"]?.enabled === false,
    "multi-root switch stored at project level",
  );
  const multiDeleted = await callView("delete_project", { key: "zcode:p-smoke-multi" });
  check(multiDeleted.ok === true && (multiDeleted.deleted === true || multiDeleted.pending === true), `multi-root delete_project -> pending=${multiDeleted.pending}`);
  let multiCleared = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const current = await callView("list_projects");
    const entry = current.projects?.find((item) => item.key === "zcode:p-smoke-multi");
    if (entry && !entry.pendingDelete && !entry.indexExists) {
      multiCleared = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  check(multiCleared, "multi-root index deleted (or cleared by the live MCP runtime)");
  await rm(secondRoot, { recursive: true, force: true });
  await extensionModule.deactivate();
} catch (error) {
  failures.push(`exception: ${error instanceof Error ? error.stack : String(error)}`);
  console.error(error);
} finally {
  reader.close();
  child.kill();
}

if (stderr.length > 0) console.log(`server stderr (${stderr.length} chunks):\n${stderr.join("").slice(0, 2000)}`);
console.log(`\n${failures.length === 0 ? "SMOKE PASSED" : `SMOKE FAILED (${failures.length})`}: ${failures.join("; ")} in ${Date.now() - started} ms`);
if (!process.argv[2]) await rm(project, { recursive: true, force: true });
await rm(dataDir, { recursive: true, force: true });
process.exit(failures.length === 0 ? 0 : 1);
