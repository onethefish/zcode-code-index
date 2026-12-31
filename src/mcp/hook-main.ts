#!/usr/bin/env node
import { runHook, type HookKind } from "./hooks.js";

/**
 * Standalone, MCP-SDK-free entry for tool hooks so per-tool invocations stay cheap
 * (~60 ms Node startup instead of parsing the full MCP server bundle).
 * Usage: node hook.mjs <session-start|prompt|pre-tool|post-tool>
 * Always exits 0 so a hook failure never blocks the host tool call.
 */
const arg = process.argv[2];
const kind: HookKind = arg === "prompt" || arg === "pre-tool" || arg === "post-tool" ? arg : "session-start";
try {
  await runHook(kind, process);
} catch {
  // Hooks must never block a session; silence is the failure mode.
}
