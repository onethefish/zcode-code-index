import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveProjectForRoot, type ResolvedProject } from "../projects/context.js";

export type HookKind = "session-start" | "prompt";

/** Words that mark a question about symbols or their relationships. */
const PROMPT_TRIGGERS =
  /(定义|在哪(声明|定义|实现|用到)|谁(调用|使用|引用|实现|继承)|调用(链|关系|者|树|图|栈)|被谁调用|引用|实现类|子类|父类|继承|符号|跳转|大纲|函数结构|类结构|依赖关系|\b(definition|defined|declare[ds]?|where is|who calls?|callers?|callee|call[- ]?(chain|graph|hierarch|tree|stack)|references?|usages?|us(es|ed by)|implements|extends|subclass|inherit|symbol|outline|go to)\b)/i;

const TOOL_POINTER =
  "Use the code-index tools (search_symbol, get_file_structure, get_symbol_at, find_references, analyze_calls, search_file) " +
  "before grep or broad Explore sweeps whenever the question is about where a symbol is declared, what a file declares, " +
  "or who calls/uses/extends what. Verify with Read before citing.";

/**
 * `mcp-server.mjs hook <kind>`: prints a hook JSON on stdout for the plugin's
 * SessionStart / UserPromptSubmit hooks. Never fails: any problem prints nothing.
 */
export async function runHook(
  kind: HookKind,
  streams: { stdin: NodeJS.ReadableStream; stdout: NodeJS.WritableStream },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    const payload = await readJson(streams.stdin);
    const cwd = typeof payload?.cwd === "string" && payload.cwd ? payload.cwd : (env.ZCODE_PROJECT_DIR ?? env.CLAUDE_PROJECT_DIR ?? process.cwd());
    const dataDir = env.ZCODE_PLUGIN_DATA ?? env.CLAUDE_PLUGIN_DATA;
    const project = resolveProjectForRoot(cwd, dataDir);
    const disabled = !project.enabled;
    let context: string | undefined;
    if (kind === "session-start") {
      context = disabled ? disabledContext() : sessionContext(project, dataDir);
    } else if (!disabled) {
      const prompt = typeof payload?.prompt === "string" ? payload.prompt : "";
      context = prompt && PROMPT_TRIGGERS.test(prompt) ? promptContext(project, dataDir) : undefined;
    }
    if (!context) return;
    const hookEventName = kind === "session-start" ? "SessionStart" : "UserPromptSubmit";
    streams.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: context } })}\n`);
  } catch {
    // Hooks must never block a session; silence is the failure mode.
  }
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

function promptContext(project: ResolvedProject, dataDir: string | undefined): string {
  const ready = indexReady(project, dataDir);
  const how = ready
    ? "Start with analyze_calls for call chains (incoming = who calls it, outgoing = what it calls), find_references for usages, search_symbol / get_symbol_at for definitions."
    : "The index for this workspace is still being built; query index_status first, then use analyze_calls / find_references / search_symbol once filesPending is low.";
  return `[code-index] This question is about symbols or call relationships. ${how} Fall back to grep only when the index has no answer.`;
}

async function readJson(stdin: NodeJS.ReadableStream): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    if (chunks.reduce((sum, buffer) => sum + buffer.length, 0) > 1_048_576) break;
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
