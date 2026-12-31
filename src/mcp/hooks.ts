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
import { readSummaryCache } from "../index/summary.js";
import { resolveProjectForRoot, type ResolvedProject } from "../projects/context.js";
import { writeFileAtomicSync } from "../util/atomic.js";
import { HOST_TOOLS, TOOLS } from "../usage/common.js";
import { recordHook, type Question } from "../usage/store.js";

export type HookKind = "session-start" | "prompt" | "pre-tool" | "post-tool";

/** Words that mark a question about symbols or their relationships. */
const SYMBOL_PROMPT_TRIGGERS =
  /(定义|在哪(声明|定义|实现|用到)|谁(调用|使用|引用|实现|继承)|调用(链|关系|者|树|图|栈)|被谁调用|引用|实现类|子类|父类|继承|符号|跳转|大纲|函数结构|类结构|依赖关系|\b(definition|defined|declare[ds]?|where is|who calls?|callers?|callee|call[- ]?(chain|graph|hierarch|tree|stack)|references?|usages?|us(es|ed by)|implements|extends|subclass|inherit|symbol|outline|go to)\b)/i;

/** Words that mark a question about documentation content (requirements, design docs, PRDs, READMEs...). */
const DOC_PROMPT_TRIGGERS =
  /(文档|需求|prd|readme|规范|设计稿|设计文档|说明文档|方案文档|需求文档|研发文档|接口文档|wiki|\b(docs?|documentation|requirements?|specs?|design[- ]docs?|readme)\b)/i;

// Require a workflow noun or a question about how a subject runs. "执行 npm test" is an instruction.
const FLOW_PROMPT_TRIGGERS =
  /(?:执行|处理|业务|调用|审核|审批|运行)(?:的)?(?:流程|链路)|(?:梳理|分析|追踪|解释|看看|了解)[^。！？\n]{1,60}(?:链路|流程)|[\p{L}\d]{2}(?:如何|怎么|怎样)(?:执行|处理|流转|运行)(?:的|起来|[?？。！]|$)|\b(?:execution flow|trace the flow|call path)\b/iu;

/** Benefit/impact analysis of removing or retiring something ("去掉底部页签的动态分析下收益"). */
const IMPACT_PROMPT_TRIGGERS =
  /(?:去掉|移除|删除|删掉|下线|砍掉|废弃|停用)[^。！？\n]{0,40}(?:收益|影响面|影响范围|代价|影响|改动范围)|(?:收益|影响面|影响范围|代价|改动范围)[^。！？\n]{0,40}(?:去掉|移除|删除|删掉|下线|砍掉|废弃|停用)/;

const TOOL_POINTER =
  "Reuse evidence. Try search_symbol, search_file, search_text or search_docs before shell searches. " +
  "On an empty index result follow its hint once (check paths/pathMiss) before switching to shell grep. " +
  "Use read_symbol with includeCalls for a method and its callees. " +
  "If delegating, pass concrete paths and line ranges and one gap. Avoid repeating the child's investigation. code-index-explorer is optional. Explore child sessions cannot call code-index tools.";

/** The plugin's own read-only exploration subagent: bare alias and canonical plugin-qualified name. */
export const INDEX_EXPLORER_AGENT_NAME = "code-index-explorer";
export const INDEX_EXPLORER_AGENT_CANONICAL_NAME = "zcode-code-index:code-index-explorer";

const INDEX_TOOL_NAMES = new Set<string>([...TOOLS, "index_status"]);
const REFERENCE_PROMPT = /调用|引用|继承|使用|实现类|子类|父类|依赖关系|\b(call\w*|references?|usages?|uses|used by|implements|extends|subclass|inherit)\b/i;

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
  "Reuse supplied evidence. Fill the assigned gap with search_symbol, search_file, search_text or search_docs if available. Map unfamiliar files with get_file_structure, verify via read_symbol with includeCalls or a bounded Read. Skip disabled tools. Stop when answered. Return a brief conclusion, file:line and material gaps.",
].join(" ");

export const EXPLORE_GUIDANCE_MARKER = "[code-index explore guidance]";
/**
 * Appended to Explore dispatches. Explore has no code-index tools, so instead of
 * tool guidance it gets reading discipline: in measured sessions whole-file reads
 * and context-dump greps inside Explore dominated the session's token use.
 */
export const EXPLORE_GUIDANCE = [
  EXPLORE_GUIDANCE_MARKER,
  "Reuse supplied evidence. Read only the line ranges needed for the assigned gap (offset/limit). Avoid repeating the parent's investigation or reading in consecutive slices. Stop when answered. Return a brief conclusion, file:line and material gaps.",
].join(" ");

interface ToolWatchState {
  version: 1;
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
      if (payload) recordHook(dataDir, payload, "session", !disabled, !disabled);
    } else if (payload) {
      const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
      if (prompt) {
        const compact = prompt.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "");
        const flow = FLOW_PROMPT_TRIGGERS.test(compact);
        const impact = IMPACT_PROMPT_TRIGGERS.test(compact);
        const symbols = SYMBOL_PROMPT_TRIGGERS.test(prompt) || flow;
        const docs = DOC_PROMPT_TRIGGERS.test(prompt);
        if (!disabled && (symbols || docs || impact)) context = promptContext(project, dataDir, symbols, docs, flow, impact);
        const question: Question = flow ? "flow" : docs ? "docs" : impact ? "reference" : !symbols ? "other"
          : REFERENCE_PROMPT.test(prompt) ? "reference" : "definition";
        recordHook(dataDir, payload, "prompt", !disabled, !!context, question);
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
  const toolName = payload.toolName ?? payload.tool_name;
  if (typeof toolName !== "string" || !toolName) return undefined;
  const project = resolveProjectForRoot(cwd, dataDir);
  const sessionId = readSessionId(payload, env);
  const toolInput = payload.toolInput ?? payload.tool_input;
  // Cheap early exit for ordinary shell commands before touching project/SQLite state.
  if (isShellTool(toolName) && !looksLikeShellSearch(toolInput)) return undefined;
  const dispatch = isIndexExplorerDispatch(toolName, toolInput);
  const known = HOST_TOOLS.get(toolName) ?? (INDEX_TOOL_NAMES.has(toolName) ? toolName : undefined);
  if (kind === "pre-tool" && (known || dispatch)) {
    recordHook(dataDir, payload, dispatch ? "dispatch" : known === "index_status" ? "statusAttempt" : "attempt", project.enabled);
  }
  if (!project.enabled) {
    clearWatchCounters(dataDir, sessionId);
    return undefined;
  }
  const now = Date.now();
  const id = payload.toolCallId ?? payload.tool_use_id;
  const toolUseId = typeof id === "string" && id ? createHash("sha256").update(id).digest("hex") : "";

  if (kind === "pre-tool") {
    // The dedicated code-index-explorer subagent queries the index on the session's behalf,
    // so dispatching it counts as index use; its own system prompt already carries the full
    // index instructions, so no prompt guidance is appended to it.
    if (known || dispatch) {
      updateWatchState(dataDir, sessionId, (state) => {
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
      reminder = updateWatchState(dataDir, sessionId, (state) => {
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
    if (updatedInput) recordHook(dataDir, payload, "agentGuide");
    if (reminder) recordHook(dataDir, payload, "repeat");
    const output: Record<string, unknown> = { hookEventName: "PreToolUse" };
    if (updatedInput !== undefined) output.updatedInput = updatedInput;
    if (reminder !== undefined) output.additionalContext = reminder;
    return output;
  }

  if (known) return undefined;
  const response = payload.toolResponse ?? payload.tool_response;
  const shellLarge = isShellTool(toolName) && isLargeSearchResult(toolName, response);
  // Oversized persisted shell output is evidence of breadth even on explicit multi-file targets.
  const broad = detectBroadTool(toolName, toolInput, cwd) ?? (shellLarge ? { kind: "grep" as const, label: "Shell text" } : undefined);
  if (!broad) return undefined;
  const largeResult = shellLarge || isLargeSearchResult(toolName, response);
  const reminder = updateWatchState(dataDir, sessionId, (state) => {
    if (!state.reminderShown && (state.consecutiveSearchCalls >= REMIND_AFTER_MISSES || largeResult)) {
      state.reminderShown = true;
      state.reminderAt = now;
      return broadReminder(broad, "post", largeResult, state.indexCalls);
    }
    return undefined;
  });
  if (reminder) recordHook(dataDir, payload, largeResult ? "large" : "repeat");
  return reminder ? { hookEventName: "PostToolUse", additionalContext: reminder } : undefined;
}

function disabledContext(): string {
  return "[code-index] The code index is disabled for this workspace by the user (Index Manager in ZCode). Do not use code-index tools here; use normal grep, file search, Read or Explore instead.";
}

function indexHint(project: ResolvedProject, dataDir: string | undefined): string | undefined {
  const dir = dataDir && join(dataDir, "projects", project.indexKey);
  if (!dir || !existsSync(join(dir, "index.sqlite"))) return "No index yet. Check index.partial on results.";
  // Opening SQLite creates the file before the first scan has discovered any sources.
  const summary = readSummaryCache(dir);
  if (!summary || !summary.filesIndexed || summary.filesPending) return "Index may be partial. Check index.partial on results.";
  return undefined;
}

function sessionContext(project: ResolvedProject, dataDir: string | undefined): string {
  const state = indexHint(project, dataDir) ?? "Workspace index is available.";
  return `[code-index] ${state} ${TOOL_POINTER}`;
}

function promptContext(project: ResolvedProject, dataDir: string, symbols: boolean, docs: boolean, flow: boolean, impact = false): string {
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

function isShellTool(toolName: string): boolean {
  return toolName === "Bash" || toolName === "Shell";
}

/** Cheap pre-filter run before project resolution so ordinary Bash commands cost almost nothing. */
function looksLikeShellSearch(toolInput: unknown): boolean {
  const input = asRecord(toolInput);
  const command = typeof input?.command === "string" ? input.command : "";
  return /\b(?:grep|rg|find)\b/.test(command);
}

function detectBroadTool(toolName: string, toolInput: unknown, cwd: string): BroadTool | undefined {
  if (toolName === "Grep" || toolName === "Glob") {
    if (!isBroadSearchScope(toolInput, cwd)) return undefined;
    return { kind: toolName === "Grep" ? "grep" : "glob", label: toolName };
  }
  if (isShellTool(toolName)) return detectShellSearch(toolInput, cwd);
  if (toolName === "Explore") return { kind: "explore", label: "Explore" };
  if (isAgentTool(toolName)) {
    const input = asRecord(toolInput);
    const subtype = typeof input?.subagent_type === "string" ? input.subagent_type.trim().toLowerCase() : "";
    if (subtype === "explore") return { kind: "explore", label: "Explore" };
  }
  return undefined;
}

type ShellSegment = { argv: string[]; piped: boolean };

/** Quote-aware tokenization of command segments split by ;, &&, ||, | and newlines. Never executes anything. */
function tokenizeShell(command: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let current: string[] = [];
  let token = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  let piped = false;
  let skipNext = false; // redirection target after > / >>

  const pushToken = () => {
    if (!started) return;
    if (skipNext) skipNext = false;
    else current.push(token);
    token = "";
    started = false;
  };
  const pushSegment = (nextPiped: boolean) => {
    pushToken();
    if (current.length) segments.push({ argv: current, piped });
    current = [];
    piped = nextPiped;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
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
    if (ch === " " || ch === "\t" || ch === "\r") {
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

const GREP_VALUE_FLAGS = new Set([
  "--regexp", "--file", "--max-count", "--after-context", "--before-context", "--context",
  "--include", "--exclude", "--exclude-dir", "--glob", "--type", "--type-not", "--label",
]);
const GREP_VALUE_CHARS = new Set(["e", "f", "m", "A", "B", "C"]);
const RG_VALUE_FLAGS = new Set([
  ...GREP_VALUE_FLAGS, "--glob", "--threads", "--colors", "--max-columns", "--max-filesize",
]);
const RG_VALUE_CHARS = new Set(["e", "f", "m", "A", "B", "C", "g", "t", "T"]);

/** Recognizes broad filesystem grep/rg/find inside shell commands, ignoring single files and unindexed dirs. */
function detectShellSearch(toolInput: unknown, cwd: string): BroadTool | undefined {
  const input = asRecord(toolInput);
  const command = typeof input?.command === "string" ? input.command : "";
  if (!/\b(?:grep|rg|find)\b/.test(command)) return undefined;
  let dir = cwd;
  for (const { argv, piped } of tokenizeShell(command)) {
    let index = 0;
    while (index < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[index]!)) index++;
    const rawCmd = argv[index];
    if (!rawCmd) continue;
    const cmd = (rawCmd.replace(/\\/g, "/").split("/").pop() || rawCmd).replace(/\.exe$/i, "");

    if (cmd === "cd") {
      const target = argv[index + 1];
      if (target && !target.startsWith("-") && !target.startsWith("$") && !/[~*?]/.test(target)) {
        const posix = windowsPosixPath(target);
        dir = isAbsolutePath(posix) ? resolve(posix) : resolve(dir, posix);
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
      const positional: string[] = [];
      for (let i = index + 1; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "--") { positional.push(...argv.slice(i + 1)); break; }
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("=");
          const flag = eq >= 0 ? arg.slice(0, eq) : arg;
          const inline = eq >= 0;
          if (flag === "--recursive" || flag === "--dereference-recursive") recursive = true;
          if (flag === "--regexp") patternFromFlag = true;
          if (flag === "--file") patternFromFile = true;
          if (!inline && valueFlags.has(flag)) i++;
          continue;
        }
        if (arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const c = arg[j]!;
            if (!isRg && (c === "r" || c === "R")) recursive = true;
            if (c === "e") patternFromFlag = true;
            if (c === "f") patternFromFile = true;
            if (valueChars.has(c)) {
              if (j + 1 >= arg.length) i++;
              break;
            }
          }
          continue;
        }
        positional.push(arg);
      }
      const targets = patternFromFlag || patternFromFile ? positional : positional.slice(1);
      // A piped grep/rg with no explicit file target filters stdin, not the workspace.
      if (piped && targets.length === 0) continue;
      if (!recursive && targets.length === 0) continue;
      const scope = targets.length ? targets : ["."];
      if (hasBroadTarget(scope, dir)) {
        return { kind: "grep", label: isRg ? "Shell rg" : "Shell grep" };
      }
      continue;
    }

    if (cmd === "find") {
      const starts: string[] = [];
      for (let i = index + 1; i < argv.length; i++) {
        const arg = argv[i]!;
        if (i === index + 1 && (arg === "-H" || arg === "-L" || arg === "-P")) continue;
        if (arg.startsWith("-") || arg === "!" || arg === "(" || arg === "\\(") break;
        starts.push(arg);
      }
      if (hasBroadTarget(starts.length ? starts : ["."], dir)) {
        return { kind: "glob", label: "Shell find" };
      }
    }
  }
  return undefined;
}

function windowsPosixPath(path: string): string {
  if (process.platform === "win32" && /^\/[A-Za-z]\//.test(path)) {
    return `${path[1]!.toUpperCase()}:/${path.slice(3)}`;
  }
  return path;
}

function hasBroadTarget(targets: string[], dir: string): boolean {
  for (const raw of targets) {
    if (!raw || raw === "-") continue;
    const target = windowsPosixPath(raw);
    if (isUnindexedDir(target)) continue;
    const abs = isAbsolutePath(target) ? resolve(target) : resolve(dir, target);
    if (isUnindexedDir(abs)) continue;
    const st = statSync(abs, { throwIfNoEntry: false });
    if (st?.isFile()) continue;
    if (st?.isDirectory()) return true;
    if (target.includes("*") || target.includes("?")) return true;
  }
  return false;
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
  if (isShellTool(toolName)) {
    const record = asRecord(response);
    const text = typeof response === "string" ? response
      : typeof record?.output === "string" ? record.output
      : typeof record?.stdout === "string" ? record.stdout : "";
    return text.includes("<persisted-output>") || text.includes("Output too large");
  }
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
  const when = indexCalls ? "since your last index query" : "before an index query";
  const note = broad.kind === "explore" ? " Explore child sessions cannot call code-index tools. Pass known ranges." : "";
  const action = phase === "post" && largeResult
    ? (broad.label.startsWith("Shell") ? " produced oversized output" : " touched many files")
    : "";
  return `[code-index] A broad ${what}${action} ${when}. Reuse results. Fill gaps with search_symbol, find_references, read_symbol, search_file, search_text or search_docs.${note}`;
}

function readSessionId(payload: Record<string, unknown>, env: NodeJS.ProcessEnv): string {
  const raw = payload.sessionId ?? payload.session_id;
  const fromPayload = typeof raw === "string" ? raw.trim() : "";
  const fromEnv = (env.ZCODE_SESSION_ID ?? env.CLAUDE_SESSION_ID ?? "").trim();
  return fromPayload || fromEnv;
}

function stateFilePath(dataDir: string, sessionId: string): string {
  const hash = createHash("sha256").update(sessionId).digest("hex");
  return join(dataDir, STATE_DIR, `${hash}.json`);
}

function defaultWatchState(): ToolWatchState {
  return {
    version: 1,
    updatedAt: Date.now(),
    indexCalls: 0,
    lastIndexAt: null,
    consecutiveSearchCalls: 0,
    reminderShown: false,
    reminderAt: null,
  };
}

function readWatchState(path: string): ToolWatchState {
  const base = defaultWatchState();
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
  mutate: (state: ToolWatchState) => T,
): T | undefined {
  if (!sessionId) return mutate(defaultWatchState());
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
    const state = readWatchState(path);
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

function clearWatchCounters(dataDir: string, sessionId: string): void {
  if (!sessionId) return;
  const path = stateFilePath(dataDir, sessionId);
  if (!existsSync(path)) return;
  updateWatchState(dataDir, sessionId, (state) => {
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
