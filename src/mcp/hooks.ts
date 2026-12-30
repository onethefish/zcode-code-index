import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { resolveProjectForRoot, type ResolvedProject } from "../projects/context.js";
import { writeFileAtomicSync } from "../util/atomic.js";
import { projectKey } from "../util/paths.js";

export type HookKind = "session-start" | "prompt" | "pre-tool" | "post-tool";

/** Words that mark a question about symbols or their relationships. */
const SYMBOL_PROMPT_TRIGGERS =
  /(定义|在哪(声明|定义|实现|用到)|谁(调用|使用|引用|实现|继承)|调用(链|关系|者|树|图|栈)|被谁调用|引用|实现类|子类|父类|继承|符号|跳转|大纲|函数结构|类结构|依赖关系|\b(definition|defined|declare[ds]?|where is|who calls?|callers?|callee|call[- ]?(chain|graph|hierarch|tree|stack)|references?|usages?|us(es|ed by)|implements|extends|subclass|inherit|symbol|outline|go to)\b)/i;

/** Words that mark a question about documentation content (requirements, design docs, PRDs, READMEs...). */
const DOC_PROMPT_TRIGGERS =
  /(文档|需求|prd|readme|规范|设计稿|设计文档|说明文档|方案文档|需求文档|研发文档|接口文档|wiki|\b(docs?|documentation|requirements?|specs?|design[- ]docs?|readme)\b)/i;

const TOOL_POINTER =
  "Query the index before grep, Read or Explore: search_symbol finds declarations (then analyze_calls / find_references for calls and usages), search_docs searches Markdown and plain-text docs, get_file_structure gives a file's line ranges so you Read only those. " +
  "For exploration, prefer the code-index-explorer subagent (it can call code-index tools itself) over Explore; if you dispatch Explore, locate the relevant files with the index first and pass concrete paths and line ranges in the prompt (Explore child sessions cannot call code-index tools).";

/** The plugin's own read-only exploration subagent: bare alias and canonical plugin-qualified name. */
export const INDEX_EXPLORER_AGENT_NAME = "code-index-explorer";
export const INDEX_EXPLORER_AGENT_CANONICAL_NAME = "zcode-code-index:code-index-explorer";

const INDEX_TOOL_NAMES = new Set([
  "search_symbol",
  "get_file_structure",
  "get_symbol_at",
  "find_references",
  "analyze_calls",
  "search_docs",
  "search_file",
  "index_status",
]);

/** Broad searches allowed without using the index before a reminder is injected. */
const REMIND_AFTER_MISSES = 2;
/** A PostToolUse search touching this many files is broad even on the first miss. */
const LARGE_SEARCH_FILES = 10;
/** Directories the index does not cover; Grep/Glob scoped inside them gets no reminder. */
const UNINDEXED_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", "target", "vendor"]);
const STATE_DIR = "hook-state";
const STATE_TTL_MS = 7 * 24 * 60 * 60_000;
const LOCK_STALE_MS = 5_000;
const LOCK_WAIT_MS = 400;
const MAX_HOOK_INPUT_BYTES = 4 * 1024 * 1024;

export const SUBAGENT_GUIDANCE_MARKER = "[code-index subagent guidance]";
export const SUBAGENT_INDEX_GUIDANCE = [
  SUBAGENT_GUIDANCE_MARKER,
  "This workspace has a code-index MCP server. Before broad grep/Explore, use it for symbol, reference, call-chain and documentation questions:",
  "- search_symbol / get_symbol_at: find definitions and resolve names",
  "- get_file_structure: outline a file (or document headings) before reading",
  "- find_references / analyze_calls: usages and call hierarchy",
  "- search_docs: keyword/section search in Markdown/plain-text docs",
  "- search_file: git-aware filename search",
  "- index_status: check progress; every result has an `index` block (partial/stale)",
  'Fall back to grep/Read only when the index cannot answer (locals, string literals, unsupported files) or a tool returns state "disabled". Verify key conclusions with Read.',
].join("\n");

export const EXPLORE_GUIDANCE_MARKER = "[code-index explore guidance]";
/**
 * Appended to Explore dispatches. Explore has no code-index tools, so instead of
 * tool guidance it gets reading discipline: in measured sessions whole-file reads
 * and context-dump greps inside Explore dominated the session's token use.
 */
export const EXPLORE_GUIDANCE = [
  EXPLORE_GUIDANCE_MARKER,
  "Paths in this prompt are repo-root relative: start from them instead of surveying the repo, and don't look for code-index tools (this session has none).",
  "Read only the line ranges you need (offset/limit) and locate in long files with `grep -n` first; keep command output short (`| head`, `grep -n`, no `-A/-C` dumps).",
  "Report compactly: bullet findings with file:line, no code dumps.",
].join(" ");

interface ToolWatchState {
  version: 1;
  sessionId: string;
  cwd: string;
  updatedAt: number;
  indexCalls: number;
  lastIndexAt: number | null;
  lastIndexToolUseId?: string;
  consecutiveSearchCalls: number;
  reminderShown: boolean;
  reminderAt: number | null;
  lastBroadToolUseId?: string;
  lastBroadAt?: number;
}

interface BroadTool {
  kind: "grep" | "glob" | "explore";
  label: string;
}

/**
 * `mcp-server.mjs hook <kind>`: prints a hook JSON on stdout for the plugin's
 * SessionStart / UserPromptSubmit / PreToolUse / PostToolUse hooks. Never fails:
 * any problem prints nothing.
 */
export async function runHook(
  kind: HookKind,
  streams: { stdin: NodeJS.ReadableStream; stdout: NodeJS.WritableStream },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    const payload = await readJson(streams.stdin);
    const cwd = typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : (env.ZCODE_PROJECT_DIR ?? env.CLAUDE_PROJECT_DIR ?? process.cwd());
    const dataDir = env.ZCODE_PLUGIN_DATA ?? env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".zcode-code-index");
    if (kind === "pre-tool" || kind === "post-tool") {
      const output = toolHookOutput(kind, payload, cwd, dataDir, env);
      if (output) streams.stdout.write(`${JSON.stringify({ hookSpecificOutput: output })}\n`);
      return;
    }
    const project = resolveProjectForRoot(cwd, dataDir);
    const disabled = !project.enabled;
    let context: string | undefined;
    if (kind === "session-start") {
      context = disabled ? disabledContext() : sessionContext(project, dataDir);
    } else if (!disabled) {
      const prompt = typeof payload?.prompt === "string" ? payload.prompt : "";
      if (prompt) {
        const symbols = SYMBOL_PROMPT_TRIGGERS.test(prompt);
        const docs = DOC_PROMPT_TRIGGERS.test(prompt);
        context = symbols || docs ? promptContext(project, dataDir, symbols, docs) : undefined;
      }
    }
    if (!context) return;
    const hookEventName = kind === "session-start" ? "SessionStart" : "UserPromptSubmit";
    streams.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: context } })}\n`);
  } catch {
    // Hooks must never block a session; silence is the failure mode.
  }
}

/** PreToolUse / PostToolUse: subagent prompt guidance, broad-search reminders and per-session usage stats. */
function toolHookOutput(
  kind: "pre-tool" | "post-tool",
  payload: Record<string, unknown> | undefined,
  cwd: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
): Record<string, unknown> | undefined {
  if (!payload) return undefined;
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  if (!toolName) return undefined;
  const project = resolveProjectForRoot(cwd, dataDir);
  const sessionId = readSessionId(payload, env, cwd);
  if (!project.enabled) {
    clearWatchCounters(dataDir, sessionId, cwd);
    return undefined;
  }
  const now = Date.now();
  const toolInput = payload.tool_input;
  const toolUseId = typeof payload.tool_use_id === "string" ? payload.tool_use_id : "";

  if (kind === "pre-tool") {
    // The dedicated code-index-explorer subagent queries the index on the session's behalf,
    // so dispatching it counts as index use; its own system prompt already carries the full
    // index instructions, so no prompt guidance is appended to it.
    if (isIndexTool(toolName) || isIndexExplorerDispatch(toolName, toolInput)) {
      updateWatchState(dataDir, sessionId, cwd, (state) => {
        if (!toolUseId || state.lastIndexToolUseId !== toolUseId) state.indexCalls += 1;
        state.lastIndexToolUseId = toolUseId || undefined;
        state.lastIndexAt = now;
        state.consecutiveSearchCalls = 0;
        state.reminderShown = false;
      });
      return undefined;
    }

    // Subagent dispatch prompts get fixed guidance appended: index-tool guidance for
    // agents that inherit the MCP tools, reading guidance for Explore (it runs without
    // code-index tools). The hook runs for the main session and, where the host applies
    // hooks to child sessions, for subagent tool calls too, so either way it stays effective.
    const updatedInput = isAgentTool(toolName) ? withSubagentGuidance(toolInput) : undefined;
    const broad = detectBroadTool(toolName, toolInput, cwd);
    let reminder: string | undefined;
    if (broad) {
      reminder = updateWatchState(dataDir, sessionId, cwd, (state) => {
        // Dispatching Explore after the session has used the index is the recommended flow:
        // Explore cannot call code-index tools, and its child session reads what the parent
        // located. Do not count/nag on that path.
        if (broad.kind === "explore" && state.indexCalls > 0) return undefined;
        if (!toolUseId || state.lastBroadToolUseId !== toolUseId) {
          state.consecutiveSearchCalls += 1;
          state.lastBroadToolUseId = toolUseId || undefined;
        }
        state.lastBroadAt = now;
        if (!state.reminderShown && state.consecutiveSearchCalls >= REMIND_AFTER_MISSES) {
          state.reminderShown = true;
          state.reminderAt = now;
          return broadReminder(broad, "pre", false, state.indexCalls);
        }
        return undefined;
      });
    }
    if (updatedInput === undefined && reminder === undefined) return undefined;
    const output: Record<string, unknown> = { hookEventName: "PreToolUse" };
    if (updatedInput !== undefined) output.updatedInput = updatedInput;
    if (reminder !== undefined) output.additionalContext = reminder;
    return output;
  }

  if (isIndexTool(toolName)) return undefined;
  const broad = detectBroadTool(toolName, toolInput, cwd);
  if (!broad) return undefined;
  const largeResult = isLargeSearchResult(toolName, payload.tool_response);
  const reminder = updateWatchState(dataDir, sessionId, cwd, (state) => {
    if (!state.reminderShown && (state.consecutiveSearchCalls >= REMIND_AFTER_MISSES || largeResult)) {
      state.reminderShown = true;
      state.reminderAt = now;
      return broadReminder(broad, "post", largeResult, state.indexCalls);
    }
    return undefined;
  });
  return reminder ? { hookEventName: "PostToolUse", additionalContext: reminder } : undefined;
}

function disabledContext(): string {
  return "[code-index] The code index is disabled for this workspace by the user (Index Manager in ZCode). Do not use code-index tools here; use normal grep, file search, Read or Explore instead.";
}

function indexReady(project: ResolvedProject, dataDir: string | undefined): boolean {
  return Boolean(dataDir && existsSync(join(dataDir, "projects", project.indexKey, "index.sqlite")));
}

function sessionContext(project: ResolvedProject, dataDir: string | undefined): string {
  const ready = indexReady(project, dataDir);
  const state = ready
    ? "The workspace code index is available (refreshing incrementally in the background; call index_status if unsure)."
    : "The workspace is being indexed in the background right now (first run on this project); index tools answer with partial results until filesPending reaches 0.";
  return `[code-index] ${state} ${TOOL_POINTER}`;
}

function promptContext(project: ResolvedProject, dataDir: string | undefined, symbols: boolean, docs: boolean): string {
  const ready = indexReady(project, dataDir);
  const parts: string[] = [];
  if (symbols) {
    const how = ready
      ? "Start with analyze_calls for call chains (incoming = who calls it, outgoing = what it calls), find_references for usages, search_symbol / get_symbol_at for definitions."
      : "The index for this workspace is still being built; query index_status first, then use analyze_calls / find_references / search_symbol once filesPending is low.";
    parts.push(`This question is about symbols or call relationships. ${how}`);
  }
  if (docs) {
    const how = ready
      ? "Start with search_docs to find matching documentation sections (heading paths, line numbers, snippets); use get_file_structure for a document's heading outline."
      : "The index for this workspace is still being built; query index_status first, then use search_docs once filesPending is low (call it now if you cannot wait: results are marked partial).";
    parts.push(`This question is about documentation content (requirements, design docs, PRDs, READMEs). ${how}`);
  }
  return `[code-index] ${parts.join(" ")} Fall back to grep only when the index has no answer. To delegate exploration, prefer the code-index-explorer subagent (it has code-index tools); when delegating to Explore (no code-index tools), locate the files with the index first and pass concrete paths/line ranges (Explore child sessions cannot call code-index tools).`;
}

function isIndexTool(toolName: string): boolean {
  const base = toolName.startsWith("mcp__") ? toolName.slice(toolName.lastIndexOf("__") + 2) : toolName;
  return INDEX_TOOL_NAMES.has(base);
}

function isAgentTool(toolName: string): boolean {
  return toolName === "Agent" || toolName === "Task";
}

function withSubagentGuidance(toolInput: unknown): Record<string, unknown> | undefined {
  const input = asRecord(toolInput);
  if (!input) return undefined;
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (!prompt) return undefined;
  const explore = isExploreSubagentInput(input);
  const guidance = explore ? EXPLORE_GUIDANCE : SUBAGENT_INDEX_GUIDANCE;
  const marker = explore ? EXPLORE_GUIDANCE_MARKER : SUBAGENT_GUIDANCE_MARKER;
  if (prompt.includes(marker)) return undefined;
  return { ...input, prompt: `${prompt.replace(/\s+$/, "")}\n\n${guidance}` };
}

function isExploreSubagentInput(input: Record<string, unknown>): boolean {
  const subtype = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return subtype === "explore";
}

function isIndexExplorerDispatch(toolName: string, toolInput: unknown): boolean {
  if (!isAgentTool(toolName)) return false;
  const input = asRecord(toolInput);
  return input !== undefined && isIndexExplorerSubagentInput(input);
}

function isIndexExplorerSubagentInput(input: Record<string, unknown>): boolean {
  const subtype = typeof input.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
  return subtype === INDEX_EXPLORER_AGENT_NAME || subtype === INDEX_EXPLORER_AGENT_CANONICAL_NAME;
}

function detectBroadTool(toolName: string, toolInput: unknown, cwd: string): BroadTool | undefined {
  if (toolName === "Grep" || toolName === "Glob") {
    if (!isBroadSearchScope(toolInput, cwd)) return undefined;
    return { kind: toolName === "Grep" ? "grep" : "glob", label: toolName };
  }
  if (toolName === "Explore") return { kind: "explore", label: "Explore" };
  if (isAgentTool(toolName)) {
    const input = asRecord(toolInput);
    const subtype = typeof input?.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
    if (subtype === "explore") return { kind: "explore", label: "Explore" };
  }
  return undefined;
}

/** A single-file search is narrow; workspace-wide or directory-wide searches are broad. */
function isBroadSearchScope(toolInput: unknown, cwd: string): boolean {
  const input = asRecord(toolInput);
  if (!input) return true;
  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  if (!rawPath) return true;
  const absolute = isAbsolutePath(rawPath) ? rawPath : resolve(cwd, rawPath);
  try {
    const info = statSync(absolute);
    if (info.isFile()) return false;
    if (!info.isDirectory()) return true;
    const rel = relative(cwd, absolute).split("\\").join("/");
    if (rel === ".." || rel.startsWith("../")) return false;
    return !isUnindexedDir(rel);
  } catch {
    return !isUnindexedDir(rawPath);
  }
}

function isUnindexedDir(pathText: string): boolean {
  return pathText
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => UNINDEXED_DIRS.has(segment.toLowerCase()));
}

function isLargeSearchResult(toolName: string, response: unknown): boolean {
  if (toolName !== "Grep" && toolName !== "Glob") return false;
  const record = findResponseRecord(response);
  if (!record) return false;
  if (record.truncated === true) return true;
  const numFiles =
    typeof record.numFiles === "number" ? record.numFiles : typeof record.fileCount === "number" ? record.fileCount : 0;
  return numFiles >= LARGE_SEARCH_FILES;
}

function findResponseRecord(value: unknown): Record<string, unknown> | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  if ("numFiles" in record || "truncated" in record || "fileCount" in record) return record;
  for (const key of ["output", "result", "response"]) {
    const nested = asRecord(record[key]);
    if (nested) return findResponseRecord(nested);
  }
  return undefined;
}

function broadReminder(broad: BroadTool, phase: "pre" | "post", largeResult: boolean, indexCalls: number): string {
  const what = broad.kind === "explore" ? "Explore dispatch" : `${broad.label} search`;
  const withoutIndex =
    indexCalls === 0
      ? "without using the workspace index in this session"
      : "without querying the code index since your last index query";
  const intro =
    phase === "post"
      ? `[code-index] That broad ${what}${largeResult ? " touched many files" : ""} ran ${withoutIndex}.`
      : `[code-index] You are about to run a broad ${what} ${withoutIndex}.`;
  const exploreNote =
    broad.kind === "explore"
      ? " Prefer the code-index-explorer subagent over Explore (it can call code-index tools itself). If you dispatch Explore, locate the relevant files and line ranges with the code index first, then pass them in the prompt (Explore child sessions cannot call code-index tools)."
      : "";
  return (
    `${intro}${exploreNote} Prefer the code-index tools first: search_symbol / get_symbol_at for definitions, find_references for usages, ` +
    "analyze_calls for call chains, search_docs for Markdown/plain-text documentation, search_file for git-aware filename globs. " +
    'Results carry an `index` block (partial/stale). Fall back to grep/Read only when the index cannot answer (locals, string literals, unsupported files) or tools return state "disabled".'
  );
}

function readSessionId(payload: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): string {
  const fromPayload = typeof payload.session_id === "string" ? payload.session_id.trim() : "";
  const fromEnv = (env.ZCODE_SESSION_ID ?? env.CLAUDE_SESSION_ID ?? "").trim();
  return fromPayload || fromEnv || `cwd:${projectKey(cwd)}`;
}

function stateFilePath(dataDir: string, sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48);
  const hash = createHash("sha256").update(sessionId).digest("hex").slice(0, 12);
  return join(dataDir, STATE_DIR, `${safe || "session"}-${hash}.json`);
}

function defaultWatchState(sessionId: string, cwd: string): ToolWatchState {
  return {
    version: 1,
    sessionId,
    cwd,
    updatedAt: Date.now(),
    indexCalls: 0,
    lastIndexAt: null,
    consecutiveSearchCalls: 0,
    reminderShown: false,
    reminderAt: null,
  };
}

function readWatchState(path: string, sessionId: string, cwd: string): ToolWatchState {
  const base = defaultWatchState(sessionId, cwd);
  try {
    const record = asRecord(JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (!record) return base;
    return {
      ...base,
      indexCalls: isFiniteNumber(record.indexCalls) ? record.indexCalls : 0,
      lastIndexAt: isFiniteNumber(record.lastIndexAt) ? record.lastIndexAt : null,
      ...(typeof record.lastIndexToolUseId === "string" ? { lastIndexToolUseId: record.lastIndexToolUseId } : {}),
      consecutiveSearchCalls: isFiniteNumber(record.consecutiveSearchCalls) ? record.consecutiveSearchCalls : 0,
      reminderShown: record.reminderShown === true,
      reminderAt: isFiniteNumber(record.reminderAt) ? record.reminderAt : null,
      ...(typeof record.lastBroadToolUseId === "string" ? { lastBroadToolUseId: record.lastBroadToolUseId } : {}),
      ...(isFiniteNumber(record.lastBroadAt) ? { lastBroadAt: record.lastBroadAt } : {}),
    };
  } catch {
    return base;
  }
}

function updateWatchState<T>(
  dataDir: string,
  sessionId: string,
  cwd: string,
  mutate: (state: ToolWatchState) => T,
): T | undefined {
  const path = stateFilePath(dataDir, sessionId);
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return undefined;
  }
  const release = acquireLock(`${path}.lock`);
  if (!release) return undefined;
  try {
    const created = !existsSync(path);
    const state = readWatchState(path, sessionId, cwd);
    state.sessionId = sessionId;
    state.cwd = cwd;
    const result = mutate(state);
    state.updatedAt = Date.now();
    try {
      writeFileAtomicSync(path, `${JSON.stringify(state)}\n`);
    } catch {
      // State persistence is best-effort; do not lose a reminder because the cache could not be written.
    }
    if (created) pruneOldStates(dirname(path));
    return result;
  } finally {
    release();
  }
}

function clearWatchCounters(dataDir: string, sessionId: string, cwd: string): void {
  const path = stateFilePath(dataDir, sessionId);
  if (!existsSync(path)) return;
  updateWatchState(dataDir, sessionId, cwd, (state) => {
    state.consecutiveSearchCalls = 0;
    state.reminderShown = false;
    state.lastBroadToolUseId = undefined;
  });
}

function acquireLock(lockPath: string): (() => void) | undefined {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // Another process may have cleaned up a stale lock.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock vanished or cannot be inspected; retry until the deadline.
      }
      if (Date.now() >= deadline) return undefined;
      sleepSync(10);
    }
  }
}

function pruneOldStates(dir: string): void {
  try {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".json")) continue;
      const full = join(dir, entry);
      try {
        if (statSync(full).mtimeMs < cutoff) rmSync(full, { force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  } catch {
    // Best-effort cleanup.
  }
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // busy wait fallback
    }
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isAbsolutePath(path: string): boolean {
  return isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

async function readJson(stdin: NodeJS.ReadableStream): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    chunks.push(buffer);
    total += buffer.length;
    if (total > MAX_HOOK_INPUT_BYTES) break;
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
