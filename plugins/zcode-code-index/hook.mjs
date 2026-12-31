#!/usr/bin/env node
import { createRequire as __zcodeCreateRequire } from 'node:module'; const require = __zcodeCreateRequire(import.meta.url);

// src/mcp/hooks.ts
import { createHash as createHash2 } from "node:crypto";
import {
  closeSync,
  existsSync as existsSync3,
  mkdirSync as mkdirSync3,
  openSync,
  readFileSync as readFileSync3,
  readdirSync,
  rmSync as rmSync2,
  statSync as statSync3,
  unlinkSync
} from "node:fs";
import { homedir as homedir2 } from "node:os";
import { dirname as dirname3, isAbsolute as isAbsolute2, join as join6, relative as relative2, resolve as resolve2 } from "node:path";

// src/index/summary.ts
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// src/util/atomic.ts
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  }
}
function writeFileAtomicSync(filePath, content, attempts = 5) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch (error) {
      const code = error.code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= attempts) {
        try {
          rmSync(tmp, { force: true });
        } catch {
        }
        throw error;
      }
      sleepSync(10 * attempt);
    }
  }
}

// src/index/summary.ts
function indexDbPath(projectDir) {
  return join(projectDir, "index.sqlite");
}
function summaryCachePath(projectDir) {
  return join(projectDir, "summary.json");
}
function emptySummary(exists) {
  return {
    exists,
    filesTotal: 0,
    filesIndexed: 0,
    filesPending: 0,
    filesFailed: 0,
    symbols: 0,
    refs: 0,
    docSections: 0,
    indexedAt: null,
    indexVersion: null,
    projectRoot: null,
    projectRoots: [],
    bytes: 0
  };
}
function statEntry(path) {
  try {
    const stat = statSync(path);
    if (stat.size === 0) return { size: 0, mtimeMs: 0 };
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}
function captureIndexStamp(projectDir) {
  const dbPath = indexDbPath(projectDir);
  const db = statEntry(dbPath);
  const wal = statEntry(`${dbPath}-wal`);
  return { dbSize: db.size, dbMtimeMs: db.mtimeMs, walSize: wal.size, walMtimeMs: wal.mtimeMs };
}
var indexStamp = captureIndexStamp;
function sameStamp(a, b) {
  return a.dbSize === b.dbSize && a.dbMtimeMs === b.dbMtimeMs && a.walSize === b.walSize && a.walMtimeMs === b.walMtimeMs;
}
function isIndexSummary(value) {
  if (typeof value !== "object" || value === null) return false;
  const record2 = value;
  return typeof record2.exists === "boolean" && typeof record2.filesTotal === "number" && typeof record2.filesIndexed === "number" && typeof record2.symbols === "number" && typeof record2.refs === "number" && typeof record2.docSections === "number";
}
function readSummaryCache(projectDir) {
  const dbPath = indexDbPath(projectDir);
  if (!existsSync(dbPath)) return void 0;
  let raw;
  try {
    raw = readFileSync(summaryCachePath(projectDir), "utf8");
  } catch {
    return void 0;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !parsed.stamp || !isIndexSummary(parsed.summary)) return void 0;
    if (!sameStamp(parsed.stamp, indexStamp(projectDir))) return void 0;
    return { ...emptySummary(true), ...parsed.summary, statsPending: false };
  } catch {
    return void 0;
  }
}
var SUMMARY_SYNC_MAX_BYTES = 64 * 1024 * 1024;

// src/config/project-settings.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { join as join3 } from "node:path";

// src/util/paths.ts
import { createHash } from "node:crypto";
import { dirname as dirname2, isAbsolute, join as join2, relative, resolve, sep } from "node:path";
function normalizeRoot(root) {
  return resolve(root);
}
function toPosix(path) {
  return sep === "\\" ? path.split(sep).join("/") : path;
}
function projectKey(root) {
  const canonical = toPosix(normalizeRoot(root));
  return createHash("sha256").update(process.platform === "win32" ? canonical.toLowerCase() : canonical).digest("hex").slice(0, 16);
}
function projectLabel(root) {
  const name = toPosix(normalizeRoot(root)).split("/").filter(Boolean).at(-1) ?? "project";
  return `${name}-${projectKey(root).slice(0, 6)}`;
}

// src/config/project-settings.ts
var SETTINGS_FILE = "settings.json";
function settingsPath(dataDir) {
  return join3(dataDir, SETTINGS_FILE);
}
function emptySettings() {
  return { version: 1, projects: {}, zcodeProjects: {} };
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readToggleMap(value) {
  const result = {};
  if (!isRecord(value)) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.enabled !== "boolean") continue;
    result[key] = {
      enabled: entry.enabled,
      ...typeof entry.updatedAt === "string" ? { updatedAt: entry.updatedAt } : {}
    };
  }
  return result;
}
function readSettings(dataDir) {
  try {
    const raw = JSON.parse(readFileSync2(settingsPath(dataDir), "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(raw)) return emptySettings();
    return {
      version: 1,
      projects: readToggleMap(raw.projects),
      zcodeProjects: readToggleMap(raw.zcodeProjects)
    };
  } catch {
    return emptySettings();
  }
}
function projectEnabledFromSettings(settings2, projectId, rootKeys) {
  if (projectId) {
    const direct = settings2.zcodeProjects[projectId];
    if (direct) return direct.enabled !== false;
  }
  const entries = rootKeys.map((key) => settings2.projects[key]).filter((entry) => Boolean(entry));
  if (entries.length > 0) return entries.every((entry) => entry.enabled !== false);
  return true;
}
function isProjectEnabledFor(dataDir, projectId, rootKeys) {
  if (!dataDir) return true;
  return projectEnabledFromSettings(readSettings(dataDir), projectId, rootKeys);
}

// src/projects/zcode-projects.ts
import { statSync as statSync2 } from "node:fs";
import { homedir } from "node:os";
import { join as join4 } from "node:path";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";
function zcodeProjectDbPath() {
  const override = process.env.ZCODE_CODE_INDEX_PROJECT_DB?.trim();
  if (override) return override;
  return join4(homedir(), ".zcode", "v2", "tasks-index.sqlite");
}
var cache;
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readZcodeProjects(dbPath = zcodeProjectDbPath()) {
  let stamp;
  try {
    const stat = statSync2(dbPath);
    const wal = statSync2(`${dbPath}-wal`, { throwIfNoEntry: false });
    stamp = `${stat.mtimeMs}:${stat.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`;
  } catch {
    return [];
  }
  if (cache && cache.path === dbPath && cache.stamp === stamp) {
    return cache.projects;
  }
  let db;
  try {
    try {
      db = new DatabaseSync2(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync2(dbPath);
    }
    db.exec("PRAGMA busy_timeout = 500");
    const rows = db.prepare(
      `SELECT p.project_id, p.name, p.pinned, p.updated_at, p.deleted, r.root_path, r.is_primary, r.position
         FROM projects p
         LEFT JOIN project_roots r ON r.project_id = p.project_id
         WHERE p.deleted = 0 AND p.host_id = 'local'
         ORDER BY p.position, p.project_id, r.position, r.root_path`
    ).all();
    const byId = /* @__PURE__ */ new Map();
    for (const row of rows) {
      if (!isRecord2(row)) continue;
      const id = String(row.project_id ?? "");
      if (!id) continue;
      let project = byId.get(id);
      if (!project) {
        project = {
          id,
          name: typeof row.name === "string" && row.name ? row.name : id,
          roots: [],
          updatedAt: Number(row.updated_at ?? 0) || 0,
          pinned: Number(row.pinned ?? 0) === 1
        };
        byId.set(id, project);
      }
      const rootPath = typeof row.root_path === "string" ? row.root_path : "";
      if (rootPath) {
        project.roots.push({
          rootPath: normalizeRoot(rootPath),
          isPrimary: Number(row.is_primary ?? 0) === 1,
          position: Number(row.position ?? 0) || 0
        });
      }
    }
    const projects = [...byId.values()];
    cache = { path: dbPath, stamp, projects };
    return projects;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function rootCompareKey(root) {
  const normalized = toPosix(normalizeRoot(root)).replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function findZcodeProjectByRoot(root, dbPath = zcodeProjectDbPath()) {
  const target = rootCompareKey(root);
  let best;
  for (const project of readZcodeProjects(dbPath)) {
    let score = 0;
    for (const entry of project.roots) {
      if (rootCompareKey(entry.rootPath) !== target) continue;
      score = Math.max(score, entry.isPrimary ? 2 : 1);
    }
    if (score === 0) continue;
    if (!best || score > best.score || score === best.score && project.updatedAt > best.project.updatedAt) {
      best = { project, score };
    }
  }
  return best?.project;
}
function orderedProjectRoots(project) {
  const seen = /* @__PURE__ */ new Set();
  return project.roots.slice().sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.position - b.position || a.rootPath.localeCompare(b.rootPath)).filter((entry) => {
    const key = rootCompareKey(entry.rootPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((entry) => ({ root: normalizeRoot(entry.rootPath), isPrimary: entry.isPrimary }));
}

// src/projects/context.ts
function resolveProjectForRoot(root, dataDir, options = {}) {
  const normalized = normalizeRoot(root);
  const project = findZcodeProjectByRoot(normalized, options.projectDbPath);
  if (project) {
    const ordered = orderedProjectRoots(project);
    if (ordered.length > 0) {
      const primary = ordered.find((entry) => entry.isPrimary)?.root ?? ordered[0].root;
      const roots = [primary, ...ordered.map((entry) => entry.root).filter((entry) => entry !== primary)];
      const rootKeys = roots.map((entry) => projectKey(entry));
      return {
        root: normalized,
        rootKey: projectKey(normalized),
        projectId: project.id,
        name: project.name,
        primaryRoot: primary,
        roots,
        // Index directories stay keyed by the primary source folder (matching the
        // session working directory and existing 0.1/0.2 data); additional roots live
        // in the same database as absolute paths.
        indexKey: projectKey(primary),
        enabled: isProjectEnabledFor(dataDir, project.id, rootKeys)
      };
    }
  }
  const rootKey = projectKey(normalized);
  return {
    root: normalized,
    rootKey,
    projectId: null,
    name: projectLabel(normalized),
    primaryRoot: null,
    roots: [normalized],
    indexKey: rootKey,
    enabled: isProjectEnabledFor(dataDir, null, [rootKey])
  };
}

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

// src/usage/store.ts
import { existsSync as existsSync2, mkdirSync as mkdirSync2 } from "node:fs";
import { join as join5 } from "node:path";
import { DatabaseSync as DatabaseSync3 } from "node:sqlite";
var RETENTION = 7 * DAY;
var usagePath = (dir) => join5(dir, "usage.sqlite");
function settings(db) {
  const row = db.prepare("SELECT * FROM usage_settings WHERE id=1").get();
  if (!row || typeof row.salt !== "string" || typeof row.generation !== "string") throw new Error("usage settings unavailable");
  return row;
}
function prune(db) {
  db.prepare("DELETE FROM events WHERE at < ?").run(Date.now() - RETENTION);
}
function write(dir, append) {
  let db;
  try {
    const path = usagePath(dir);
    if (!existsSync2(path)) return;
    db = new DatabaseSync3(path, { timeout: 15 });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    const config = settings(db);
    if (config.enabled !== 1) return;
    prune(db);
    append(db, config);
    db.exec("COMMIT");
  } catch {
  } finally {
    db?.close();
  }
}
function recordHook(dir, payload, event, enabled = true, guided = false, question) {
  write(dir, (db, config) => {
    const turn = turnKey(config.salt, payload.sessionId ?? payload.session_id, payload.turnId ?? payload.turn_id);
    db.prepare("INSERT INTO events(at,turn,name,outcome,enabled,guided) VALUES (?,?,?,?,?,?)").run(Date.now(), turn, event, question ?? null, Number(enabled), Number(guided));
  });
}

// src/mcp/hooks.ts
var SYMBOL_PROMPT_TRIGGERS = /(定义|在哪(声明|定义|实现|用到)|谁(调用|使用|引用|实现|继承)|调用(链|关系|者|树|图|栈)|被谁调用|引用|实现类|子类|父类|继承|符号|跳转|大纲|函数结构|类结构|依赖关系|\b(definition|defined|declare[ds]?|where is|who calls?|callers?|callee|call[- ]?(chain|graph|hierarch|tree|stack)|references?|usages?|us(es|ed by)|implements|extends|subclass|inherit|symbol|outline|go to)\b)/i;
var DOC_PROMPT_TRIGGERS = /(文档|需求|prd|readme|规范|设计稿|设计文档|说明文档|方案文档|需求文档|研发文档|接口文档|wiki|\b(docs?|documentation|requirements?|specs?|design[- ]docs?|readme)\b)/i;
var FLOW_PROMPT_TRIGGERS = /(?:执行|处理|业务|调用|审核|审批|运行)(?:的)?(?:流程|链路)|(?:梳理|分析|追踪|解释|看看|了解)[^。！？\n]{1,60}(?:链路|流程)|[\p{L}\d]{2}(?:如何|怎么|怎样)(?:执行|处理|流转|运行)(?:的|起来|[?？。！]|$)|\b(?:execution flow|trace the flow|call path)\b/iu;
var IMPACT_PROMPT_TRIGGERS = /(?:去掉|移除|删除|删掉|下线|砍掉|废弃|停用)[^。！？\n]{0,40}(?:收益|影响面|影响范围|代价|影响|改动范围)|(?:收益|影响面|影响范围|代价|改动范围)[^。！？\n]{0,40}(?:去掉|移除|删除|删掉|下线|砍掉|废弃|停用)/;
var TOOL_POINTER = "Reuse evidence. Try search_symbol, search_file, search_text or search_docs before shell searches. On an empty index result follow its hint once (check paths/pathMiss) before switching to shell grep. Use read_symbol with includeCalls for a method and its callees. If delegating, pass concrete paths and line ranges and one gap. Avoid repeating the child's investigation. code-index-explorer is optional. Explore child sessions cannot call code-index tools.";
var INDEX_EXPLORER_AGENT_NAME = "code-index-explorer";
var INDEX_EXPLORER_AGENT_CANONICAL_NAME = "zcode-code-index:code-index-explorer";
var INDEX_TOOL_NAMES = /* @__PURE__ */ new Set([...TOOLS, "index_status"]);
var REFERENCE_PROMPT = /调用|引用|继承|使用|实现类|子类|父类|依赖关系|\b(call\w*|references?|usages?|uses|used by|implements|extends|subclass|inherit)\b/i;
var REMIND_AFTER_MISSES = 2;
var LARGE_SEARCH_FILES = 10;
var UNINDEXED_DIRS = /* @__PURE__ */ new Set(["node_modules", ".git", "dist", "build", "out", "coverage", "target", "vendor"]);
var STATE_DIR = "hook-state";
var STATE_TTL_MS = 7 * 24 * 60 * 6e4;
var LOCK_STALE_MS = 5e3;
var LOCK_WAIT_MS = 400;
var MAX_HOOK_INPUT_BYTES = 4 * 1024 * 1024;
var SUBAGENT_GUIDANCE_MARKER = "[code-index subagent guidance]";
var SUBAGENT_INDEX_GUIDANCE = [
  SUBAGENT_GUIDANCE_MARKER,
  "Reuse supplied evidence. Fill the assigned gap with search_symbol, search_file, search_text or search_docs if available. Map unfamiliar files with get_file_structure, verify via read_symbol with includeCalls or a bounded Read. Skip disabled tools. Stop when answered. Return a brief conclusion, file:line and material gaps."
].join(" ");
var EXPLORE_GUIDANCE_MARKER = "[code-index explore guidance]";
var EXPLORE_GUIDANCE = [
  EXPLORE_GUIDANCE_MARKER,
  "Reuse supplied evidence. Read only the line ranges needed for the assigned gap (offset/limit). Avoid repeating the parent's investigation or reading in consecutive slices. Stop when answered. Return a brief conclusion, file:line and material gaps."
].join(" ");
async function runHook(kind2, streams, env = process.env) {
  try {
    const payload = await readJson(streams.stdin);
    const cwd = typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : env.ZCODE_PROJECT_DIR ?? env.CLAUDE_PROJECT_DIR ?? process.cwd();
    const dataDir = env.ZCODE_PLUGIN_DATA ?? env.CLAUDE_PLUGIN_DATA ?? join6(homedir2(), ".zcode-code-index");
    if (kind2 === "pre-tool" || kind2 === "post-tool") {
      const output = toolHookOutput(kind2, payload, cwd, dataDir, env);
      if (output) streams.stdout.write(`${JSON.stringify({ hookSpecificOutput: output })}
`);
      return;
    }
    const project = resolveProjectForRoot(cwd, dataDir);
    const disabled = !project.enabled;
    let context;
    if (kind2 === "session-start") {
      context = disabled ? disabledContext() : sessionContext(project, dataDir);
      if (payload) recordHook(dataDir, payload, "session", !disabled, !disabled);
    } else if (payload) {
      const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
      if (prompt) {
        const compact = prompt.replace(new RegExp("(?<=\\p{Script=Han})[ \\t]+(?=\\p{Script=Han})", "gu"), "");
        const flow = FLOW_PROMPT_TRIGGERS.test(compact);
        const impact = IMPACT_PROMPT_TRIGGERS.test(compact);
        const symbols = SYMBOL_PROMPT_TRIGGERS.test(prompt) || flow;
        const docs = DOC_PROMPT_TRIGGERS.test(prompt);
        if (!disabled && (symbols || docs || impact)) context = promptContext(project, dataDir, symbols, docs, flow, impact);
        const question = flow ? "flow" : docs ? "docs" : impact ? "reference" : !symbols ? "other" : REFERENCE_PROMPT.test(prompt) ? "reference" : "definition";
        recordHook(dataDir, payload, "prompt", !disabled, !!context, question);
      }
    }
    if (!context) return;
    const hookEventName = kind2 === "session-start" ? "SessionStart" : "UserPromptSubmit";
    streams.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: context } })}
`);
  } catch {
  }
}
function toolHookOutput(kind2, payload, cwd, dataDir, env) {
  if (!payload) return void 0;
  const toolName = payload.toolName ?? payload.tool_name;
  if (typeof toolName !== "string" || !toolName) return void 0;
  const project = resolveProjectForRoot(cwd, dataDir);
  const sessionId = readSessionId(payload, env);
  const toolInput = payload.toolInput ?? payload.tool_input;
  if (isShellTool(toolName) && !looksLikeShellSearch(toolInput)) return void 0;
  const dispatch = isIndexExplorerDispatch(toolName, toolInput);
  const known = HOST_TOOLS.get(toolName) ?? (INDEX_TOOL_NAMES.has(toolName) ? toolName : void 0);
  if (kind2 === "pre-tool" && (known || dispatch)) {
    recordHook(dataDir, payload, dispatch ? "dispatch" : known === "index_status" ? "statusAttempt" : "attempt", project.enabled);
  }
  if (!project.enabled) {
    clearWatchCounters(dataDir, sessionId);
    return void 0;
  }
  const now = Date.now();
  const id = payload.toolCallId ?? payload.tool_use_id;
  const toolUseId = typeof id === "string" && id ? createHash2("sha256").update(id).digest("hex") : "";
  if (kind2 === "pre-tool") {
    if (known || dispatch) {
      updateWatchState(dataDir, sessionId, (state) => {
        if (!toolUseId || state.lastIndexToolUseId !== toolUseId) state.indexCalls += 1;
        state.lastIndexToolUseId = toolUseId || void 0;
        state.lastIndexAt = now;
        state.consecutiveSearchCalls = 0;
        state.reminderShown = false;
      });
      return void 0;
    }
    const updatedInput = isAgentTool(toolName) ? withSubagentGuidance(toolInput) : void 0;
    const broad2 = detectBroadTool(toolName, toolInput, cwd);
    let reminder2;
    if (broad2) {
      reminder2 = updateWatchState(dataDir, sessionId, (state) => {
        if (broad2.kind === "explore" && state.indexCalls > 0) return void 0;
        if (!toolUseId || state.lastBroadToolUseId !== toolUseId) {
          state.consecutiveSearchCalls += 1;
          state.lastBroadToolUseId = toolUseId || void 0;
        }
        state.lastBroadAt = now;
        if (!state.reminderShown && state.consecutiveSearchCalls >= REMIND_AFTER_MISSES) {
          state.reminderShown = true;
          state.reminderAt = now;
          return broadReminder(broad2, "pre", false, state.indexCalls);
        }
        return void 0;
      });
    }
    if (updatedInput === void 0 && reminder2 === void 0) return void 0;
    if (updatedInput) recordHook(dataDir, payload, "agentGuide");
    if (reminder2) recordHook(dataDir, payload, "repeat");
    const output = { hookEventName: "PreToolUse" };
    if (updatedInput !== void 0) output.updatedInput = updatedInput;
    if (reminder2 !== void 0) output.additionalContext = reminder2;
    return output;
  }
  if (known) return void 0;
  const response = payload.toolResponse ?? payload.tool_response;
  const shellLarge = isShellTool(toolName) && isLargeSearchResult(toolName, response);
  const broad = detectBroadTool(toolName, toolInput, cwd) ?? (shellLarge ? { kind: "grep", label: "Shell text" } : void 0);
  if (!broad) return void 0;
  const largeResult = shellLarge || isLargeSearchResult(toolName, response);
  const reminder = updateWatchState(dataDir, sessionId, (state) => {
    if (!state.reminderShown && (state.consecutiveSearchCalls >= REMIND_AFTER_MISSES || largeResult)) {
      state.reminderShown = true;
      state.reminderAt = now;
      return broadReminder(broad, "post", largeResult, state.indexCalls);
    }
    return void 0;
  });
  if (reminder) recordHook(dataDir, payload, largeResult ? "large" : "repeat");
  return reminder ? { hookEventName: "PostToolUse", additionalContext: reminder } : void 0;
}
function disabledContext() {
  return "[code-index] The code index is disabled for this workspace by the user (Index Manager in ZCode). Do not use code-index tools here; use normal grep, file search, Read or Explore instead.";
}
function indexHint(project, dataDir) {
  const dir = dataDir && join6(dataDir, "projects", project.indexKey);
  if (!dir || !existsSync3(join6(dir, "index.sqlite"))) return "No index yet. Check index.partial on results.";
  const summary = readSummaryCache(dir);
  if (!summary || !summary.filesIndexed || summary.filesPending) return "Index may be partial. Check index.partial on results.";
  return void 0;
}
function sessionContext(project, dataDir) {
  const state = indexHint(project, dataDir) ?? "Workspace index is available.";
  return `[code-index] ${state} ${TOOL_POINTER}`;
}
function promptContext(project, dataDir, symbols, docs, flow, impact = false) {
  const parts = ["[code-index]"];
  const hint = indexHint(project, dataDir);
  if (hint) parts.push(hint);
  if (flow) {
    parts.push("Reuse evidence. Find entry via search_symbol/search_text. Outline via get_file_structure. Trace via analyze_calls depth 1. Verify via read_symbol + includeCalls or Read offset/limit. Stop once the main path is clear. Cite file:line.");
  } else if (impact) {
    parts.push("Impact/removal analysis: map consumers and writers with find_references, entries with search_symbol, design contracts with search_docs; verify sites with read_symbol or bounded Read offset/limit before estimating scope. Cite file:line.");
  } else if (symbols) {
    parts.push("Try search_symbol for definitions, find_references for usages, shallow analyze_calls for calls or read_symbol with includeCalls for source + callees. Stop when answered.");
  }
  if (docs && !impact) parts.push("Use search_docs for sections and lines.");
  parts.push("If delegating, share evidence and a distinct gap.");
  return parts.join(" ");
}
function isAgentTool(toolName) {
  return toolName === "Agent" || toolName === "Task";
}
function withSubagentGuidance(toolInput) {
  const input = asRecord(toolInput);
  if (!input) return void 0;
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (!prompt) return void 0;
  const explore = isExploreSubagentInput(input);
  const guidance = explore ? EXPLORE_GUIDANCE : SUBAGENT_INDEX_GUIDANCE;
  const marker = explore ? EXPLORE_GUIDANCE_MARKER : SUBAGENT_GUIDANCE_MARKER;
  if (prompt.includes(marker)) return void 0;
  return { ...input, prompt: `${prompt.replace(/\s+$/, "")}

${guidance}` };
}
function isExploreSubagentInput(input) {
  const subtype = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return subtype === "explore";
}
function isIndexExplorerDispatch(toolName, toolInput) {
  if (!isAgentTool(toolName)) return false;
  const input = asRecord(toolInput);
  return input !== void 0 && isIndexExplorerSubagentInput(input);
}
function isIndexExplorerSubagentInput(input) {
  const subtype = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return subtype === INDEX_EXPLORER_AGENT_NAME || subtype === INDEX_EXPLORER_AGENT_CANONICAL_NAME;
}
function isShellTool(toolName) {
  return toolName === "Bash" || toolName === "Shell";
}
function looksLikeShellSearch(toolInput) {
  const input = asRecord(toolInput);
  const command = typeof input?.command === "string" ? input.command : "";
  return /\b(?:grep|rg|find)\b/.test(command);
}
function detectBroadTool(toolName, toolInput, cwd) {
  if (toolName === "Grep" || toolName === "Glob") {
    if (!isBroadSearchScope(toolInput, cwd)) return void 0;
    return { kind: toolName === "Grep" ? "grep" : "glob", label: toolName };
  }
  if (isShellTool(toolName)) return detectShellSearch(toolInput, cwd);
  if (toolName === "Explore") return { kind: "explore", label: "Explore" };
  if (isAgentTool(toolName)) {
    const input = asRecord(toolInput);
    const subtype = typeof input?.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
    if (subtype === "explore") return { kind: "explore", label: "Explore" };
  }
  return void 0;
}
function tokenizeShell(command) {
  const segments = [];
  let current = [];
  let token = "";
  let started = false;
  let quote = null;
  let piped = false;
  let skipNext = false;
  const pushToken = () => {
    if (!started) return;
    if (skipNext) skipNext = false;
    else current.push(token);
    token = "";
    started = false;
  };
  const pushSegment = (nextPiped) => {
    pushToken();
    if (current.length) segments.push({ argv: current, piped });
    current = [];
    piped = nextPiped;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else token += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      token += command[++i];
      started = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else token += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === " " || ch === "	" || ch === "\r") {
      pushToken();
      continue;
    }
    if (ch === "\n" || ch === ";") {
      pushSegment(false);
      continue;
    }
    if (ch === "|" || ch === "&") {
      const double = command[i + 1] === ch;
      if (double) i++;
      pushSegment(ch === "|" && !double);
      continue;
    }
    if (ch === ">") {
      pushToken();
      if (command[i + 1] === ">") i++;
      skipNext = true;
      continue;
    }
    token += ch;
    started = true;
  }
  pushSegment(false);
  return segments;
}
var GREP_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--regexp",
  "--file",
  "--max-count",
  "--after-context",
  "--before-context",
  "--context",
  "--include",
  "--exclude",
  "--exclude-dir",
  "--glob",
  "--type",
  "--type-not",
  "--label"
]);
var GREP_VALUE_CHARS = /* @__PURE__ */ new Set(["e", "f", "m", "A", "B", "C"]);
var RG_VALUE_FLAGS = /* @__PURE__ */ new Set([
  ...GREP_VALUE_FLAGS,
  "--glob",
  "--threads",
  "--colors",
  "--max-columns",
  "--max-filesize"
]);
var RG_VALUE_CHARS = /* @__PURE__ */ new Set(["e", "f", "m", "A", "B", "C", "g", "t", "T"]);
function detectShellSearch(toolInput, cwd) {
  const input = asRecord(toolInput);
  const command = typeof input?.command === "string" ? input.command : "";
  if (!/\b(?:grep|rg|find)\b/.test(command)) return void 0;
  let dir = cwd;
  for (const { argv, piped } of tokenizeShell(command)) {
    let index = 0;
    while (index < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[index])) index++;
    const rawCmd = argv[index];
    if (!rawCmd) continue;
    const cmd = (rawCmd.replace(/\\/g, "/").split("/").pop() || rawCmd).replace(/\.exe$/i, "");
    if (cmd === "cd") {
      const target = argv[index + 1];
      if (target && !target.startsWith("-") && !target.startsWith("$") && !/[~*?]/.test(target)) {
        const posix = windowsPosixPath(target);
        dir = isAbsolutePath(posix) ? resolve2(posix) : resolve2(dir, posix);
      }
      continue;
    }
    if (cmd === "grep" || cmd === "rg") {
      const isRg = cmd === "rg";
      const valueFlags = isRg ? RG_VALUE_FLAGS : GREP_VALUE_FLAGS;
      const valueChars = isRg ? RG_VALUE_CHARS : GREP_VALUE_CHARS;
      let recursive = isRg;
      let patternFromFlag = false;
      let patternFromFile = false;
      const positional = [];
      for (let i = index + 1; i < argv.length; i++) {
        const arg2 = argv[i];
        if (arg2 === "--") {
          positional.push(...argv.slice(i + 1));
          break;
        }
        if (arg2.startsWith("--")) {
          const eq = arg2.indexOf("=");
          const flag = eq >= 0 ? arg2.slice(0, eq) : arg2;
          const inline = eq >= 0;
          if (flag === "--recursive" || flag === "--dereference-recursive") recursive = true;
          if (flag === "--regexp") patternFromFlag = true;
          if (flag === "--file") patternFromFile = true;
          if (!inline && valueFlags.has(flag)) i++;
          continue;
        }
        if (arg2.startsWith("-") && arg2.length > 1) {
          for (let j = 1; j < arg2.length; j++) {
            const c = arg2[j];
            if (!isRg && (c === "r" || c === "R")) recursive = true;
            if (c === "e") patternFromFlag = true;
            if (c === "f") patternFromFile = true;
            if (valueChars.has(c)) {
              if (j + 1 >= arg2.length) i++;
              break;
            }
          }
          continue;
        }
        positional.push(arg2);
      }
      const targets = patternFromFlag || patternFromFile ? positional : positional.slice(1);
      if (piped && targets.length === 0) continue;
      if (!recursive && targets.length === 0) continue;
      const scope = targets.length ? targets : ["."];
      if (hasBroadTarget(scope, dir)) {
        return { kind: "grep", label: isRg ? "Shell rg" : "Shell grep" };
      }
      continue;
    }
    if (cmd === "find") {
      const starts = [];
      for (let i = index + 1; i < argv.length; i++) {
        const arg2 = argv[i];
        if (i === index + 1 && (arg2 === "-H" || arg2 === "-L" || arg2 === "-P")) continue;
        if (arg2.startsWith("-") || arg2 === "!" || arg2 === "(" || arg2 === "\\(") break;
        starts.push(arg2);
      }
      if (hasBroadTarget(starts.length ? starts : ["."], dir)) {
        return { kind: "glob", label: "Shell find" };
      }
    }
  }
  return void 0;
}
function windowsPosixPath(path) {
  if (process.platform === "win32" && /^\/[A-Za-z]\//.test(path)) {
    return `${path[1].toUpperCase()}:/${path.slice(3)}`;
  }
  return path;
}
function hasBroadTarget(targets, dir) {
  for (const raw of targets) {
    if (!raw || raw === "-") continue;
    const target = windowsPosixPath(raw);
    if (isUnindexedDir(target)) continue;
    const abs = isAbsolutePath(target) ? resolve2(target) : resolve2(dir, target);
    if (isUnindexedDir(abs)) continue;
    const st = statSync3(abs, { throwIfNoEntry: false });
    if (st?.isFile()) continue;
    if (st?.isDirectory()) return true;
    if (target.includes("*") || target.includes("?")) return true;
  }
  return false;
}
function isBroadSearchScope(toolInput, cwd) {
  const input = asRecord(toolInput);
  if (!input) return true;
  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  if (!rawPath) return true;
  const absolute = isAbsolutePath(rawPath) ? rawPath : resolve2(cwd, rawPath);
  try {
    const info = statSync3(absolute);
    if (info.isFile()) return false;
    if (!info.isDirectory()) return true;
    const rel = relative2(cwd, absolute).split("\\").join("/");
    if (rel === ".." || rel.startsWith("../")) return false;
    return !isUnindexedDir(rel);
  } catch {
    return !isUnindexedDir(rawPath);
  }
}
function isUnindexedDir(pathText) {
  return pathText.split(/[\\/]+/).filter(Boolean).some((segment) => UNINDEXED_DIRS.has(segment.toLowerCase()));
}
function isLargeSearchResult(toolName, response) {
  if (isShellTool(toolName)) {
    const record3 = asRecord(response);
    const text = typeof response === "string" ? response : typeof record3?.output === "string" ? record3.output : typeof record3?.stdout === "string" ? record3.stdout : "";
    return text.includes("<persisted-output>") || text.includes("Output too large");
  }
  if (toolName !== "Grep" && toolName !== "Glob") return false;
  const record2 = findResponseRecord(response);
  if (!record2) return false;
  if (record2.truncated === true) return true;
  const numFiles = typeof record2.numFiles === "number" ? record2.numFiles : typeof record2.fileCount === "number" ? record2.fileCount : 0;
  return numFiles >= LARGE_SEARCH_FILES;
}
function findResponseRecord(value) {
  const record2 = asRecord(value);
  if (!record2) return void 0;
  if ("numFiles" in record2 || "truncated" in record2 || "fileCount" in record2) return record2;
  for (const key of ["output", "result", "response"]) {
    const nested = asRecord(record2[key]);
    if (nested) return findResponseRecord(nested);
  }
  return void 0;
}
function broadReminder(broad, phase, largeResult, indexCalls) {
  const what = broad.kind === "explore" ? "Explore dispatch" : `${broad.label} search`;
  const when = indexCalls ? "since your last index query" : "before an index query";
  const note = broad.kind === "explore" ? " Explore child sessions cannot call code-index tools. Pass known ranges." : "";
  const action = phase === "post" && largeResult ? broad.label.startsWith("Shell") ? " produced oversized output" : " touched many files" : "";
  return `[code-index] A broad ${what}${action} ${when}. Reuse results. Fill gaps with search_symbol, find_references, read_symbol, search_file, search_text or search_docs.${note}`;
}
function readSessionId(payload, env) {
  const raw = payload.sessionId ?? payload.session_id;
  const fromPayload = typeof raw === "string" ? raw.trim() : "";
  const fromEnv = (env.ZCODE_SESSION_ID ?? env.CLAUDE_SESSION_ID ?? "").trim();
  return fromPayload || fromEnv;
}
function stateFilePath(dataDir, sessionId) {
  const hash = createHash2("sha256").update(sessionId).digest("hex");
  return join6(dataDir, STATE_DIR, `${hash}.json`);
}
function defaultWatchState() {
  return {
    version: 1,
    updatedAt: Date.now(),
    indexCalls: 0,
    lastIndexAt: null,
    consecutiveSearchCalls: 0,
    reminderShown: false,
    reminderAt: null
  };
}
function readWatchState(path) {
  const base = defaultWatchState();
  try {
    const record2 = asRecord(JSON.parse(readFileSync3(path, "utf8")));
    if (!record2) return base;
    return {
      ...base,
      indexCalls: isFiniteNumber(record2.indexCalls) ? record2.indexCalls : 0,
      lastIndexAt: isFiniteNumber(record2.lastIndexAt) ? record2.lastIndexAt : null,
      ...typeof record2.lastIndexToolUseId === "string" ? { lastIndexToolUseId: record2.lastIndexToolUseId } : {},
      consecutiveSearchCalls: isFiniteNumber(record2.consecutiveSearchCalls) ? record2.consecutiveSearchCalls : 0,
      reminderShown: record2.reminderShown === true,
      reminderAt: isFiniteNumber(record2.reminderAt) ? record2.reminderAt : null,
      ...typeof record2.lastBroadToolUseId === "string" ? { lastBroadToolUseId: record2.lastBroadToolUseId } : {},
      ...isFiniteNumber(record2.lastBroadAt) ? { lastBroadAt: record2.lastBroadAt } : {}
    };
  } catch {
    return base;
  }
}
function updateWatchState(dataDir, sessionId, mutate) {
  if (!sessionId) return mutate(defaultWatchState());
  const path = stateFilePath(dataDir, sessionId);
  try {
    mkdirSync3(dirname3(path), { recursive: true });
  } catch {
    return void 0;
  }
  const release = acquireLock(`${path}.lock`);
  if (!release) return void 0;
  try {
    const created = !existsSync3(path);
    const state = readWatchState(path);
    const result = mutate(state);
    state.updatedAt = Date.now();
    try {
      writeFileAtomicSync(path, `${JSON.stringify(state)}
`);
    } catch {
    }
    if (created) pruneOldStates(dirname3(path));
    return result;
  } finally {
    release();
  }
}
function clearWatchCounters(dataDir, sessionId) {
  if (!sessionId) return;
  const path = stateFilePath(dataDir, sessionId);
  if (!existsSync3(path)) return;
  updateWatchState(dataDir, sessionId, (state) => {
    state.consecutiveSearchCalls = 0;
    state.reminderShown = false;
    state.lastBroadToolUseId = void 0;
  });
}
function acquireLock(lockPath) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (; ; ) {
    try {
      const fd = openSync(lockPath, "wx");
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") return void 0;
      try {
        if (Date.now() - statSync3(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
      }
      if (Date.now() >= deadline) return void 0;
      sleepSync2(10);
    }
  }
}
function pruneOldStates(dir) {
  try {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".json")) continue;
      const full = join6(dir, entry);
      try {
        if (statSync3(full).mtimeMs < cutoff) rmSync2(full, { force: true });
      } catch {
      }
    }
  } catch {
  }
}
function sleepSync2(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
    }
  }
}
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function isAbsolutePath(path) {
  return isAbsolute2(path) || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}
function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
async function readJson(stdin) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    chunks.push(buffer);
    total += buffer.length;
    if (total > MAX_HOOK_INPUT_BYTES) break;
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return void 0;
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? parsed : void 0;
  } catch {
    return void 0;
  }
}

// src/mcp/hook-main.ts
var arg = process.argv[2];
var kind = arg === "prompt" || arg === "pre-tool" || arg === "post-tool" ? arg : "session-start";
try {
  await runHook(kind, process);
} catch {
}
