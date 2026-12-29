import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "../util/atomic.js";
import { normalizeRoot, projectKey, projectLabel } from "../util/paths.js";

export interface ProjectRegistryEntry {
  key: string;
  root: string;
  label: string;
  lastOpened?: string;
}

export const REGISTRY_FILE = "projects.jsonl";

export function registryPath(dataDir: string): string {
  return join(dataDir, REGISTRY_FILE);
}

function parseEntry(line: string): ProjectRegistryEntry | undefined {
  try {
    const raw: unknown = JSON.parse(line);
    if (typeof raw !== "object" || raw === null) return undefined;
    const value = raw as Record<string, unknown>;
    if (typeof value.key !== "string" || typeof value.root !== "string" || !value.key || !value.root) return undefined;
    return {
      key: value.key,
      root: value.root,
      label: typeof value.label === "string" && value.label ? value.label : projectLabel(value.root),
      ...(typeof value.lastOpened === "string" ? { lastOpened: value.lastOpened } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Registry is a human-facing convenience; unreadable lines are ignored. */
export function readRegistry(dataDir: string): ProjectRegistryEntry[] {
  let text = "";
  try {
    text = readFileSync(registryPath(dataDir), "utf8");
  } catch {
    return [];
  }
  const byKey = new Map<string, ProjectRegistryEntry>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseEntry(line);
    if (entry) byKey.set(entry.key, entry);
  }
  return [...byKey.values()];
}

/** Records (or refreshes) the project entry; keeps the last-opened ordering. */
export function registerProjectSync(dataDir: string, root: string): ProjectRegistryEntry {
  const normalized = normalizeRoot(root);
  const key = projectKey(normalized);
  const entry: ProjectRegistryEntry = {
    key,
    root: normalized,
    label: projectLabel(normalized),
    lastOpened: new Date().toISOString(),
  };
  try {
    const kept = readRegistry(dataDir).filter((item) => item.key !== key);
    const lines = [...kept.map((item) => JSON.stringify(item)), JSON.stringify(entry)];
    writeFileAtomicSync(registryPath(dataDir), `${lines.join("\n")}\n`);
  } catch {
    // The registry is optional; indexing does not depend on it.
  }
  return entry;
}
