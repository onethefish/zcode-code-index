import { createHmac } from "node:crypto";

export const DAY = 86_400_000;
export const TOOLS = [
  "search_text", "search_file", "search_docs", "search_symbol", "read_symbol",
  "find_references", "analyze_calls", "get_symbol_at", "get_file_structure",
] as const;
export type QueryTool = typeof TOOLS[number];
export type Tool = QueryTool | "index_status";
export const PREFIXES = ["mcp__plugin_zcode-code-index_code-index__", "mcp__code-index__"];
export const HOST_TOOLS = new Map<string, Tool>();
for (const prefix of PREFIXES) {
  for (const tool of [...TOOLS, "index_status"] as const) HOST_TOOLS.set(prefix + tool, tool);
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function turnKey(salt: string, session: unknown, turn: unknown): string | null {
  if (typeof session !== "string" || !session.trim() || typeof turn !== "string" || !turn.trim()) return null;
  return createHmac("sha256", salt).update(JSON.stringify([session, turn])).digest("hex");
}

export function latency(samples: number[]) {
  samples.sort((a, b) => a - b);
  const n = samples.length;
  return {
    timed: n,
    median: n ? (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2 : null,
    p95: n ? samples[Math.ceil(n * 0.95) - 1] : null,
    max: samples.at(-1) ?? null,
  };
}
