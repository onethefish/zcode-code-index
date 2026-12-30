import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

/**
 * End-to-end smoke test of the built plugin: spawns `plugins/zcode-code-index/mcp-server.mjs`
 * over stdio (real worker threads), exercises every tool on a throwaway project, then
 * checks both hook modes. Usage: node scripts/smoke.mjs [projectDir]
 */
const root = resolve(import.meta.dirname, "..");
const serverPath = join(root, "plugins", "zcode-code-index", "mcp-server.mjs");
const project = process.argv[2] ? resolve(process.argv[2]) : await createProject();
const dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-smoke-data-"));
// Isolate from the user's real ZCode project database; the smoke test creates its own fixture.
const projectDbPath = join(dataDir, "zcode-projects.sqlite");
process.env.ZCODE_CODE_INDEX_PROJECT_DB = projectDbPath;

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
  check(
    builtManifest.agents === "agents" &&
      /^---\r?\n[\s\S]*name: code-index-explorer[\s\S]*\r?\n---/.test(agentMarkdown) &&
      agentMarkdown.includes("mcp__plugin_zcode-code-index_code-index__search_symbol"),
    "bundled code-index-explorer subagent ships with the plugin",
  );

  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke", version: "0" },
  });
  check(Boolean(init.serverInfo?.name), `initialize -> ${init.serverInfo?.name} ${init.serverInfo?.version}`);
  notify("notifications/initialized", {});

  const tools = await request("tools/list", {});
  const names = tools.tools.map((tool) => tool.name).sort();
  check(
    JSON.stringify(names) ===
      JSON.stringify(["analyze_calls", "find_references", "get_file_structure", "get_symbol_at", "index_status", "search_docs", "search_file", "search_symbol"]),
    `tools/list -> ${names.join(", ")}`,
  );

  // Wait for background indexing of the throwaway project.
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
  const second = spawn(process.execPath, [serverPath], { cwd: project, env: { ...process.env, ZCODE_PROJECT_DIR: project, ZCODE_PLUGIN_DATA: dataDir }, stdio: ["pipe", "pipe", "pipe"] });
  const secondReader = createInterface({ input: second.stdout });
  const secondPending = new Map();
  secondReader.on("line", (line) => {
    const message = JSON.parse(line);
    const entry = secondPending.get(message.id);
    if (entry) {
      secondPending.delete(message.id);
      entry(message.result);
    }
  });
  const call = (id, method, params) => {
    second.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise((r) => secondPending.set(id, r));
  };
  await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  second.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
  const again = JSON.parse((await call(2, "tools/call", { name: "search_symbol", arguments: { query: "Service" } })).content[0].text);
  check(again.symbols[0]?.name === "Service" && again.symbols[0]?.qualifiedName === undefined, `restart reuses index -> ${again.symbols[0]?.name} @ ${again.symbols[0]?.file}:${again.symbols[0]?.line}`);
  secondReader.close();
  second.kill();

  // Per-project switch: a disabled project answers with state "disabled" and hooks stay quiet.
  const canonicalProject = resolve(project).split("\\").join("/");
  const projectKey = createHash("sha256").update(process.platform === "win32" ? canonicalProject.toLowerCase() : canonicalProject).digest("hex").slice(0, 16);
  const settingsFile = join(dataDir, "settings.json");
  await writeFile(settingsFile, JSON.stringify({ version: 1, projects: { [projectKey]: { enabled: false } } }), "utf8");
  const third = spawn(process.execPath, [serverPath], { cwd: project, env: { ...process.env, ZCODE_PROJECT_DIR: project, ZCODE_PLUGIN_DATA: dataDir }, stdio: ["pipe", "pipe", "pipe"] });
  const thirdReader = createInterface({ input: third.stdout });
  const thirdPending = new Map();
  thirdReader.on("line", (line) => {
    const message = JSON.parse(line);
    const entry = thirdPending.get(message.id);
    if (entry) { thirdPending.delete(message.id); entry(message.result); }
  });
  const callThird = (id, method, params) => {
    third.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}
`);
    return new Promise((r) => thirdPending.set(id, r));
  };
  await callThird(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  third.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}
`);
  const disabledSearch = text(await callThird(2, "tools/call", { name: "search_symbol", arguments: { query: "beta" } }));
  check(disabledSearch.disabled === true && disabledSearch.state === "disabled", `disabled project -> state=${disabledSearch.state}`);
  const disabledStatus = text(await callThird(3, "tools/call", { name: "index_status", arguments: {} }));
  check(disabledStatus.state === "disabled", `disabled project index_status -> state=${disabledStatus.state}`);
  thirdReader.close();
  third.kill();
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
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "谁调用了 alpha？" })}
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
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "谁调用了 alpha？" })}\n`);
  });
  check(JSON.parse(promptOut).hookSpecificOutput?.hookEventName === "UserPromptSubmit", "hook prompt matches call-chain question");
  const quiet = await new Promise((done) => {
    const p = spawn(process.execPath, [serverPath, "hook", "prompt"], { env: hookEnv, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", () => done(out));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "帮我调整一下页面颜色" })}\n`);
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
    const p = spawn("sh", [join(hooksDir, "advise-prompt")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += String(c)));
    p.on("close", (code) => done({ out, code }));
    p.stdin.end(`${JSON.stringify({ cwd: project, prompt: "where is alpha defined?" })}\n`);
  });
  check(wrapper.code === 0 && JSON.parse(wrapper.out).hookSpecificOutput?.hookEventName === "UserPromptSubmit", "sh wrapper advise-prompt works");
  const sessionWrapper = await new Promise((done) => {
    const p = spawn("sh", [join(hooksDir, "advise-session")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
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
    const p = spawn("sh", [join(hooksDir, "advise-tool-pre")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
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
    const p = spawn("sh", [join(hooksDir, "advise-tool-post")], { env: { ...hookEnv, CLAUDE_PLUGIN_ROOT: join(root, "plugins", "zcode-code-index") }, stdio: ["pipe", "pipe", "pipe"] });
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

  const log = await readFile(join(dataDir, "logs", "index.log"), "utf8").catch(() => "");
  check(/indexing finished/.test(log), "log file written under ZCODE_PLUGIN_DATA/logs");

  // Extension entry: activate with a minimal host context and drive the Index Manager view tools.
  const pluginDir = join(root, "plugins", "zcode-code-index");
  const extensionModule = await import(pathToFileURL(join(pluginDir, "extension-main.mjs")).href);
  const viewDefs = new Map();
  const commandHandlers = new Map();
  const fakeCtx = {
    extension: { id: "zcode-code-index@smoke", version: "0.5.2", path: pluginDir, dataPath: dataDir },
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
  const updateStarted = await callView("update_project", { key: "zcode:p-smoke-multi" });
  check(updateStarted.ok === true && updateStarted.job?.status === "running", "update_project (multi-root) started");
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
  check(Boolean(multiDone) && multiDone.stats.filesIndexed >= 5, `multi-root index built -> ${multiDone?.stats.filesIndexed ?? 0} files`);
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
  extensionModule.deactivate();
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
