import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setProjectEnabledByKey } from "../../src/config/project-settings.js";
import {
  EXPLORE_GUIDANCE_MARKER,
  INDEX_EXPLORER_AGENT_CANONICAL_NAME,
  INDEX_EXPLORER_AGENT_NAME,
  runHook,
  SUBAGENT_GUIDANCE_MARKER,
} from "../../src/mcp/hooks.js";
import { clearZcodeProjectsCache } from "../../src/projects/zcode-projects.js";
import { usageReport } from "../../src/usage/report.js";
import { changeUsage } from "../../src/usage/store.js";
import { normalizeRoot, projectKey } from "../../src/util/paths.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

function parseHookOutput(output: string): Record<string, unknown> | undefined {
  const text = output.trim();
  if (!text) return undefined;
  return JSON.parse(text) as Record<string, unknown>;
}

describe("PreToolUse / PostToolUse hooks", () => {
  let project: string;
  let dataDir: string;

  async function hook(kind: "pre-tool" | "post-tool" | "session-start" | "prompt", payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const input = Readable.from([JSON.stringify({ cwd: project, ...payload })]);
    let output = "";
    const stdout = {
      write(chunk: string | Uint8Array) {
        output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    };
    const env: NodeJS.ProcessEnv = { ...process.env, ZCODE_PLUGIN_DATA: dataDir };
    // Keep tests deterministic when the suite itself runs inside a ZCode session.
    delete env.ZCODE_SESSION_ID;
    delete env.CLAUDE_SESSION_ID;
    delete env.CLAUDE_CODE_SESSION_ID;
    await runHook(kind, { stdin: input as unknown as NodeJS.ReadableStream, stdout: stdout as unknown as NodeJS.WritableStream }, env);
    return parseHookOutput(output);
  }

  function hookSpecific(output: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    return output?.hookSpecificOutput as Record<string, unknown> | undefined;
  }

  beforeEach(async () => {
    project = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-hooks-")));
    dataDir = await mkdtemp(join(tmpdir(), "zcode-code-index-hooks-data-"));
    await write(project, "src/a.ts", "export function alpha() { return 1; }\n");
  });

  afterEach(async () => {
    clearZcodeProjectsCache();
    await rm(project, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  });

  it("appends fixed index guidance to subagent dispatch prompts exactly once", async () => {
    const session = "sess-agent-guidance";
    const output = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "call-1",
      tool_input: { description: "find alpha", prompt: "Find where alpha is defined.", subagent_type: "general-purpose" },
    });
    const specific = hookSpecific(output);
    expect(specific?.hookEventName).toBe("PreToolUse");
    const updated = specific?.updatedInput as Record<string, unknown>;
    expect(updated.description).toBe("find alpha");
    expect(updated.subagent_type).toBe("general-purpose");
    expect(updated.prompt).toMatch(/^Find where alpha is defined\./);
    expect(updated.prompt).toContain(SUBAGENT_GUIDANCE_MARKER);
    expect(updated.prompt).toContain("search_symbol");
    expect(updated.prompt).toContain("search_docs");
    expect(updated.prompt).toContain("includeCalls");
    expect(updated.prompt).toContain("Stop when answered");
    expect(updated.prompt).toContain("brief conclusion");

    // A prompt that already carries the marker is left alone.
    const again = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "call-2",
      tool_input: { description: "again", prompt: updated.prompt, subagent_type: "general-purpose" },
    });
    expect(hookSpecific(again)).toBeUndefined();
  });

  it("leaves code-index-explorer dispatch prompts alone and counts the dispatch as index use", async () => {
    const session = "sess-index-explorer";
    for (const subtype of [INDEX_EXPLORER_AGENT_NAME, INDEX_EXPLORER_AGENT_CANONICAL_NAME]) {
      const output = await hook("pre-tool", {
        session_id: session,
        tool_name: "Agent",
        tool_use_id: `x-${subtype}`,
        tool_input: { description: "explore with index", prompt: "Where is alpha defined?", subagent_type: subtype },
      });
      // Its system prompt already carries the index instructions: no prompt rewriting, no reminder.
      expect(hookSpecific(output)).toBeUndefined();
    }

    // The dispatch counts as index use: later broad Grep reminders say "since your last index query".
    await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g1", tool_input: { pattern: "alpha" } });
    const reminded = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g2", tool_input: { pattern: "alpha" } });
    const text = hookSpecific(reminded)?.additionalContext as string | undefined;
    expect(text).toContain("since your last index query");
    expect(text).not.toContain("without using the workspace index in this session");

    // An Explore dispatch after the explorer is not counted as a broad miss.
    const explore = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "e1",
      tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
    });
    expect(hookSpecific(explore)?.additionalContext).toBeUndefined();
  });

  it("reminds once after consecutive broad Grep calls without index use, then resets on index use", async () => {
    const session = "sess-broad-grep";
    const first = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g1", tool_input: { pattern: "alpha" } });
    expect(hookSpecific(first)).toBeUndefined();

    const second = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g2", tool_input: { pattern: "alpha" } });
    const reminded = hookSpecific(second);
    expect(reminded?.hookEventName).toBe("PreToolUse");
    expect(reminded?.additionalContext).toMatch(/broad Grep search/);
    expect(reminded?.additionalContext).toContain("search_symbol");

    // Still the same streak: no repeated reminder.
    const third = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g3", tool_input: { pattern: "alpha" } });
    expect(hookSpecific(third)).toBeUndefined();

    // Using any code-index tool resets the streak.
    const indexCall = await hook("pre-tool", {
      session_id: session,
      tool_name: "mcp__code-index__search_symbol",
      tool_use_id: "i1",
      tool_input: { query: "alpha" },
    });
    expect(hookSpecific(indexCall)).toBeUndefined();
    const afterReset = await hook("pre-tool", { session_id: session, tool_name: "Glob", tool_use_id: "b1", tool_input: { pattern: "**/*.ts" } });
    expect(hookSpecific(afterReset)).toBeUndefined();
    const remindedAgain = await hook("pre-tool", { session_id: session, tool_name: "Glob", tool_use_id: "b2", tool_input: { pattern: "**/*.ts" } });
    expect(hookSpecific(remindedAgain)?.additionalContext).toMatch(/broad Glob search/);
  });

  it("reminds from PostToolUse when a broad search returns many files", async () => {
    const session = "sess-post-large";
    const pre = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g1", tool_input: { pattern: "alpha" } });
    expect(hookSpecific(pre)).toBeUndefined();
    const post = await hook("post-tool", {
      session_id: session,
      tool_name: "Grep",
      tool_use_id: "g1",
      tool_input: { pattern: "alpha" },
      tool_response: { numFiles: 12, truncated: false, filenames: [] },
    });
    const specific = hookSpecific(post);
    expect(specific?.hookEventName).toBe("PostToolUse");
    expect(specific?.additionalContext).toMatch(/touched many files/);
    expect(specific?.additionalContext).toContain("find_references");

    // The reminder was already shown for this streak.
    const next = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g2", tool_input: { pattern: "alpha" } });
    expect(hookSpecific(next)).toBeUndefined();
  });

  it("keeps narrow single-file searches out of the broad-search stats", async () => {
    const session = "sess-narrow";
    const file = join(project, "src/a.ts");
    for (const id of ["g1", "g2", "g3"]) {
      const output = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: id, tool_input: { pattern: "alpha", path: file } });
      expect(hookSpecific(output)).toBeUndefined();
    }
    const post = await hook("post-tool", {
      session_id: session,
      tool_name: "Grep",
      tool_use_id: "g3",
      tool_input: { pattern: "alpha", path: file },
      tool_response: { numFiles: 1, truncated: false, filenames: [file] },
    });
    expect(hookSpecific(post)).toBeUndefined();
  });

  it("appends reading guidance, never tool guidance, to Explore dispatch prompts", async () => {
    const session = "sess-explore-guidance";
    const first = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "e1",
      tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
    });
    // First Explore dispatch: reading guidance only, no broad-search reminder.
    const firstSpecific = hookSpecific(first);
    expect(firstSpecific?.additionalContext).toBeUndefined();
    const prompt = (firstSpecific?.updatedInput as { prompt: string } | undefined)?.prompt as string;
    expect(prompt).toMatch(/^Find alpha\./);
    expect(prompt).toContain(EXPLORE_GUIDANCE_MARKER);
    expect(prompt).toContain("Read only the line ranges");
    expect(prompt).toContain("Stop when answered");
    // Explore has no code-index tools, so it must not be told to use them.
    expect(prompt).not.toContain(SUBAGENT_GUIDANCE_MARKER);
    expect(prompt).not.toContain("search_symbol");

    // A prompt that already carries the marker is left alone.
    const marked = await hook("pre-tool", {
      session_id: "sess-explore-marked",
      tool_name: "Agent",
      tool_use_id: "m1",
      tool_input: { description: "again", prompt, subagent_type: "Explore" },
    });
    expect(hookSpecific(marked)).toBeUndefined();

    // Lowercase subtype is treated the same; the second dispatch still gets the broad reminder.
    const second = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "e1b",
      tool_input: { description: "explore again", prompt: "Find beta.", subagent_type: "explore" },
    });
    const secondSpecific = hookSpecific(second);
    expect((secondSpecific?.updatedInput as { prompt: string } | undefined)?.prompt).toContain(EXPLORE_GUIDANCE_MARKER);
    expect(secondSpecific?.additionalContext).toMatch(/broad Explore dispatch/);
  });

  it("covers Explore subagent dispatches and stays silent while the project is disabled", async () => {
    const session = "sess-explore";
    const first = await hook("pre-tool", {
      session_id: session,
      tool_name: "Agent",
      tool_use_id: "e1",
      tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
    });
    // First dispatch: reading guidance, no reminder yet.
    expect(hookSpecific(first)?.additionalContext).toBeUndefined();
    expect((hookSpecific(first)?.updatedInput as { prompt: string } | undefined)?.prompt).toContain(EXPLORE_GUIDANCE_MARKER);

    const second = await hook("pre-tool", {
      session_id: session,
      tool_name: "Task",
      tool_use_id: "e2",
      tool_input: { description: "explore more", prompt: "Find beta.", subagent_type: "Explore" },
    });
    const reminded = hookSpecific(second)?.additionalContext as string | undefined;
    expect(reminded).toMatch(/broad Explore dispatch/);
    expect(reminded).toContain("Explore child sessions cannot call code-index tools");

    setProjectEnabledByKey(dataDir, projectKey(project), false);
    const disabledAgent = await hook("pre-tool", {
      session_id: "sess-disabled",
      tool_name: "Agent",
      tool_use_id: "e3",
      tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
    });
    expect(hookSpecific(disabledAgent)).toBeUndefined();
    const disabledGrep = await hook("pre-tool", { session_id: "sess-disabled", tool_name: "Grep", tool_use_id: "g1", tool_input: { pattern: "alpha" } });
    expect(hookSpecific(disabledGrep)).toBeUndefined();
  });

  it("does not remind on Explore dispatches after the session has used the index", async () => {
    const session = "sess-explore-after-index";
    const indexCall = await hook("pre-tool", {
      session_id: session,
      tool_name: "mcp__code-index__search_symbol",
      tool_use_id: "i1",
      tool_input: { query: "alpha" },
    });
    expect(hookSpecific(indexCall)).toBeUndefined();

    for (const id of ["e1", "e2", "e3"]) {
      const output = await hook("pre-tool", {
        session_id: session,
        tool_name: "Agent",
        tool_use_id: id,
        tool_input: { description: "explore", prompt: "Find alpha.", subagent_type: "Explore" },
      });
      // No reminder on the recommended flow; every dispatch still carries the reading guidance.
      expect(hookSpecific(output)?.additionalContext).toBeUndefined();
      expect((hookSpecific(output)?.updatedInput as { prompt: string } | undefined)?.prompt).toContain(EXPLORE_GUIDANCE_MARKER);
    }

    // Broad Grep/Glob reminders after index use must not claim the index was never used.
    await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g1", tool_input: { pattern: "alpha" } });
    const reminded = await hook("pre-tool", { session_id: session, tool_name: "Grep", tool_use_id: "g2", tool_input: { pattern: "alpha" } });
    const text = hookSpecific(reminded)?.additionalContext as string | undefined;
    expect(text).toMatch(/broad Grep search/);
    expect(text).toContain("since your last index query");
    expect(text).not.toContain("without using the workspace index in this session");
  });

  it("points the main session at the index before dispatch and mentions the Explore limitation", async () => {
    const output = await hook("session-start", { cwd: project });
    const context = hookSpecific(output)?.additionalContext as string | undefined;
    expect(context).toContain("Explore child sessions cannot call code-index tools");
    expect(context).toContain("pass concrete paths and line ranges");
    expect(context).toContain("code-index-explorer is optional");
    expect(context).toContain("search_file");
    expect(context).toContain("search_text");
  });

  it.each(["请帮我看看 直播 审核是如何执行的。", "直播审核执行流程", "帮我梳理直播审核的链路", "订单是怎么处理的？", "订单的完整执行流程是什么"])(
    "suggests a shallow main path for %s without picking an agent",
    async (prompt) => {
      const context = hookSpecific(await hook("prompt", { prompt }))?.additionalContext as string;
      expect(context).toContain("analyze_calls");
      expect(context).toContain("depth 1");
      expect(context).toContain("read_symbol");
      expect(context).toContain("get_file_structure");
      expect(context).toContain("Read offset/limit");
      expect(context).toContain("distinct gap");
      expect(context).toContain("includeCalls");
      expect(context).toContain("Stop once the main path");
      expect(context).not.toMatch(/prefer|explorer/i);
      expect(context.length).toBeLessThan(370);
      setProjectEnabledByKey(dataDir, projectKey(project), false);
      expect(await hook("prompt", { prompt })).toBeUndefined();
    },
  );

  it.each(["执行 npm test", "请帮我执行这个命令", "如何执行 npm run build？", "执行脚本并打印结果", "修改按钮颜色"])(
    "ignores %s", async (prompt) => expect(await hook("prompt", { prompt })).toBeUndefined(),
  );

  it.each(["read_symbol", "search_text"])("resets broad search reminders on %s", async (name) => {
    const sessionId = "reset-session";
    const grep = { sessionId, tool_name: "Grep", tool_input: { pattern: "x" } };
    await hook("pre-tool", grep);
    await hook("pre-tool", { sessionId, tool_name: `mcp__plugin_zcode-code-index_code-index__${name}` });
    expect(await hook("pre-tool", grep)).toBeUndefined();
    expect(hookSpecific(await hook("pre-tool", grep))?.additionalContext).toContain("since your last index query");
  });

  it("never infers sessions from a shared working directory", async () => {
    changeUsage(dataDir, true);
    await hook("prompt", { prompt: "谁调用它", turnId: "t1" });
    for (let n = 0; n < 3; n++) expect(await hook("pre-tool", { tool_name: "Grep" })).toBeUndefined();
    const r = usageReport(dataDir, 7, Date.now(), join(dataDir, "absent")).local!;
    expect(r.missingPrompts).toBe(1);
    expect(r.applicable.eligible).toBe(0);
  });

  it("counts unadopted questions, actual guidance, attempts and dispatches separately", async () => {
    changeUsage(dataDir, true);
    const ids = { sessionId: "s1", turnId: "t1" };
    await hook("session-start", ids);
    await hook("prompt", { ...ids, prompt: "谁调用它" });
    await hook("prompt", { ...ids, prompt: "谁调用它" });
    await hook("prompt", { ...ids, turnId: "t2", prompt: "直播审核执行流程" });
    await hook("prompt", { ...ids, turnId: "t3", prompt: "查一下文档" });
    await hook("prompt", { ...ids, turnId: "t4", prompt: "执行 npm test" });
    await hook("pre-tool", { ...ids, toolName: "Agent", toolInput: { subagent_type: INDEX_EXPLORER_AGENT_NAME } });
    await hook("pre-tool", { ...ids, toolName: "mcp__other__search_symbol" });
    await hook("pre-tool", { ...ids, toolName: "mcp__code-index__index_status" });
    await hook("pre-tool", { ...ids, toolName: "mcp__code-index__read_symbol" });
    await hook("pre-tool", { ...ids, toolName: "Grep" });
    await hook("pre-tool", { ...ids, toolName: "Grep" });
    await hook("post-tool", { session_id: "s2", turn_id: "t1", tool_name: "Glob", tool_response: { truncated: true } });
    setProjectEnabledByKey(dataDir, projectKey(project), false);
    await hook("prompt", { ...ids, turnId: "t5", prompt: "查找定义" });
    const r = usageReport(dataDir, 7, Date.now(), join(dataDir, "absent")).local!;
    expect(r.applicable).toMatchObject({ eligible: 3, used: 0, hit: 0, guided: 3, dispatched: 1, attempted: 1, reminded: 1 });
    expect(r.questions.map(q => q.eligible)).toEqual([0, 1, 1, 1, 1]);
    expect(r.hooks).toMatchObject({ session: 1, prompt: 6, statusAttempt: 1, attempt: 1, dispatch: 1, repeat: 1, large: 1 });
    expect(r.disabledPrompts).toBe(1);
    expect(r.promptGuides).toBe(4);
  });

  it("guides benefit/impact removal questions and counts them as reference adoption candidates", async () => {
    changeUsage(dataDir, true);
    for (const prompt of ["我想要去掉底部页签的动态你分析下收益", "下线会员等级体系会有什么影响", "分析去掉底部导航的代价"]) {
      const context = hookSpecific(await hook("prompt", { prompt, sessionId: "s-impact", turnId: prompt }))?.additionalContext as string;
      expect(context).toContain("find_references");
      expect(context).toContain("search_docs");
      expect(context).toContain("distinct gap");
    }
    for (const prompt of ["删除临时文件", "去掉按钮圆角", "帮我删掉 src/a.ts"]) {
      expect(await hook("prompt", { prompt, sessionId: "s-impact-no", turnId: prompt })).toBeUndefined();
    }
    const r = usageReport(dataDir, 7, Date.now(), join(dataDir, "absent")).local!;
    expect(r.applicable).toMatchObject({ eligible: 3, guided: 3 });
    expect(r.questions.find(q => q.name === "reference")).toMatchObject({ eligible: 3, guided: 3 });
    expect(r.questions.find(q => q.name === "other")).toMatchObject({ eligible: 3, guided: 0 });

    const sessionContext = hookSpecific(await hook("session-start", {}))?.additionalContext as string;
    expect(sessionContext).toContain("pathMiss");
    expect(sessionContext).toContain("follow its hint once");
  });

  it("reminds on broad shell grep/rg/find while ignoring narrow, piped, redirect and unindexed searches", async () => {
    const bash = (session: string, command: string, id: string) =>
      hook("pre-tool", { session_id: session, tool_name: "Bash", tool_use_id: id, tool_input: { command } });

    // Ordinary shell commands never count or remind.
    const plainSession = "sess-shell-plain";
    for (const [i, cmd] of ["git status", "npm test", "ls -la src", "grep -n alpha src/a.ts", "grep -n alpha src/a.ts > out.txt",
      "cat src/a.ts | grep alpha", "grep -rn alpha node_modules", "find node_modules -name '*.ts'",
      "find nonexistent-dir -name '*.ts'", "grep -rn alpha node_modules/target"].entries()) {
      expect(hookSpecific(await bash(plainSession, cmd, `plain-${i}`))).toBeUndefined();
    }

    const session = "sess-shell-broad-seq";
    // 1st broad shell grep inside a cd; single-file grep afterwards does not increment.
    expect(hookSpecific(await bash(session, 'cd src && grep -rn "alpha" .', "b1"))).toBeUndefined();
    expect(hookSpecific(await bash(session, "git status", "b1-plain"))).toBeUndefined();
    expect(hookSpecific(await bash(session, "grep -n alpha src/a.ts", "b1-file"))).toBeUndefined();
    // 2nd consecutive broad search (Shell find) triggers the reminder.
    const second = hookSpecific(await bash(session, "find src -name '*.ts'", "b2"))?.additionalContext as string | undefined;
    expect(second).toMatch(/broad Shell find search/);
    expect(second).toContain("before an index query");
    expect(second).toContain("search_symbol");
    // Streak already reminded.
    expect(hookSpecific(await bash(session, "rg alpha src", "b3"))).toBeUndefined();

    // After an empty index call, two more broad shell greps are reminded with "since your last index query".
    const afterIndex = "sess-shell-after-index";
    await bash(afterIndex, "echo warmup", "warm");
    await hook("pre-tool", { session_id: afterIndex, tool_name: "mcp__code-index__search_text", tool_use_id: "idx-1", tool_input: { query: "alpha" } });
    expect(hookSpecific(await bash(afterIndex, "grep -rn alpha src", "a1"))).toBeUndefined();
    const reminded = hookSpecific(await bash(afterIndex, "grep -rn alpha src", "a2"))?.additionalContext as string | undefined;
    expect(reminded).toContain("Shell grep");
    expect(reminded).toContain("since your last index query");

    // Single-file rg is not broad.
    const rgFileSession = "sess-rg-file";
    for (let i = 0; i < 3; i++) {
      expect(hookSpecific(await bash(rgFileSession, "rg alpha src/a.ts", `rg-${i}`))).toBeUndefined();
    }
  });

  it("reminds once from PostToolUse when broad or oversized shell output is persisted due to size", async () => {
    await write(project, "docs/guide.md", "群动态\n");
    const session = "sess-shell-post-large";
    const post = await hook("post-tool", {
      session_id: session,
      tool_name: "Bash",
      tool_use_id: "p1",
      tool_input: { command: "grep -n 群动态 docs/a.md docs/b.md docs/c.md | head -100" },
      tool_response: "<persisted-output>\nOutput too large (43.9KB). Full output saved to: ...",
    });
    const specific = hookSpecific(post);
    expect(specific?.hookEventName).toBe("PostToolUse");
    expect(specific?.additionalContext).toMatch(/Shell text search produced oversized output/);

    // Same-session follow-up broad search is not nagged again after the reminder.
    const again = await hook("pre-tool", {
      session_id: session, tool_name: "Bash", tool_use_id: "p1b", tool_input: { command: "grep -rn alpha src" },
    });
    expect(hookSpecific(again)?.additionalContext).toBeUndefined();

    // A non-search Bash post payload never produces reminders even if its output was large.
    const plain = await hook("post-tool", {
      session_id: "sess-shell-post-plain",
      tool_name: "Bash",
      tool_use_id: "p2",
      tool_input: { command: "cat package.json" },
      tool_response: "<persisted-output>\nOutput too large (50KB).",
    });
    expect(hookSpecific(plain)).toBeUndefined();
  });
});
