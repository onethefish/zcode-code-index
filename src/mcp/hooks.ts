import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveProjectForRoot, type ResolvedProject } from "../projects/context.js";

export type HookKind = "session-start" | "prompt";

/** Words that mark a question about symbols or their relationships. */
const SYMBOL_PROMPT_TRIGGERS =
  /(定义|在哪(声明|定义|实现|用到)|谁(调用|使用|引用|实现|继承)|调用(链|关系|者|树|图|栈)|被谁调用|引用|实现类|子类|父类|继承|符号|跳转|大纲|函数结构|类结构|依赖关系|\b(definition|defined|declare[ds]?|where is|who calls?|callers?|callee|call[- ]?(chain|graph|hierarch|tree|stack)|references?|usages?|us(es|ed by)|implements|extends|subclass|inherit|symbol|outline|go to)\b)/i;

/** Words that mark a question about documentation content (requirements, design docs, PRDs, READMEs...). */
const DOC_PROMPT_TRIGGERS =
  /(文档|需求|prd|readme|规范|设计稿|设计文档|说明文档|方案文档|需求文档|研发文档|接口文档|wiki|\b(docs?|documentation|requirements?|specs?|design[- ]docs?|readme)\b)/i;

const TOOL_POINTER =
  "Use the code-index tools before grep or broad Explore sweeps: search_symbol, get_file_structure, get_symbol_at, find_references, analyze_calls and search_file for code symbols, outlines, calls and files, " +
  "and search_docs for keyword search across indexed documentation (Markdown/plain text: PRDs, design docs, READMEs, specs). Verify with Read before citing.";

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
  return `[code-index] ${parts.join(" ")} Fall back to grep only when the index has no answer.`;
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
