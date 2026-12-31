import { createHash } from "node:crypto";
import { record, type Tool } from "./common.js";

export const OUTCOMES = [
  "hit", "source", "outline", "empty", "pathMiss", "ambiguous", "partialMatch", "disabled", "invalid", "error", "unknown",
] as const;
export type Outcome = typeof OUTCOMES[number];

function matches(items: unknown): Outcome {
  return Array.isArray(items) ? items.length ? "hit" : "empty" : "unknown";
}

/** Interpret only the returned payload. Suggested alternatives on a miss are not matches. */
export function classify(tool: Tool, value: unknown, failed = false): Outcome {
  if (failed) return "error";
  const result = record(value);
  if (!result) return "unknown";
  if (result.disabled === true) return "disabled";
  if (typeof result.error === "string") {
    if (result.error.startsWith("Ambiguous ")) return "ambiguous";
    if (/^(No (matching |callable )?declaration|File is not in the index)/.test(result.error)) return "empty";
    if (/^(Provide |Invalid project |A position requires |context must |analyze_calls needs )/.test(result.error)) return "invalid";
    return "error";
  }
  switch (tool) {
    case "read_symbol":
      if (typeof result.source === "string" && result.source.trim()) return "source";
      return result.mode === "outline" ? "outline" : "unknown";
    case "search_file": return matches(result.folders);
    case "search_symbol": return matches(result.symbols);
    case "search_text": return result.pathMiss === true ? "pathMiss" : matches(result.matches);
    case "search_docs":
      return matches(result.matches) === "empty" && matches(result.partialMatches) === "hit"
        ? "partialMatch" : matches(result.matches);
    case "get_file_structure": return matches(result.outline);
    case "get_symbol_at":
      if (result.symbol || matches(record(result.resolved)?.resolutions) === "hit") return "hit";
      return result.position ? "empty" : "unknown";
    case "find_references": return matches(result.references);
    case "analyze_calls": return result.tree ? matches(record(result.tree)?.children ?? []) : "unknown";
    case "index_status": return "unknown"; // counted separately
  }
}

function identity(value: unknown, file?: unknown): string | undefined {
  const item = record(value);
  const path = file ?? item?.file;
  if (!item || typeof path !== "string" || !path || !Number.isInteger(item.line) || !Number.isInteger(item.column)
      || typeof item.name !== "string" || typeof item.kind !== "string") return undefined;
  return createHash("sha256").update(JSON.stringify([path, item.line, item.column, item.name, item.kind])).digest("hex");
}

type Pending = { at: number; finished: number };
type Targets = { candidates: Map<string, Pending>; members: Map<string, Pending> };

/** Bounded process memory only. Neither declaration identities nor their hashes go into the database. */
export class FollowThrough {
  private readonly pending = new Map<string, Targets>();

  clear() {
    this.pending.clear();
  }

  observe(key: string | null, outcome: Outcome, result: Record<string, unknown>, started: number, at: number) {
    const evidence = { trackable: false, recovered: 0, member: 0 };
    if (!key) return evidence;
    let targets = this.pending.get(key);
    if (outcome === "source" && targets) {
      const id = identity(result.symbol);
      if (!id) return evidence;
      const before = (item?: Pending) => item && item.finished <= started ? item.at : 0;
      evidence.recovered = before(targets.candidates.get(id));
      evidence.member = before(targets.members.get(id));
    }
    const outline = outcome === "outline";
    if (!outline && outcome !== "ambiguous") return evidence;
    const list = outline ? result.outline : result.candidates;
    if (!Array.isArray(list)) return evidence;
    const file = outline ? record(result.symbol)?.file : undefined;
    if (outline && !file) return evidence;
    const finished = performance.now();
    for (const item of list) {
      const id = identity(item, file);
      if (!id) continue;
      if (!targets) {
        if (this.pending.size >= 256) this.pending.delete(this.pending.keys().next().value!);
        targets = { candidates: new Map(), members: new Map() };
        this.pending.set(key, targets);
      }
      const collection = outline ? targets.members : targets.candidates;
      if (collection.size >= 256) collection.delete(collection.keys().next().value!);
      collection.set(id, { at, finished });
      evidence.trackable = true;
    }
    return evidence;
  }
}
