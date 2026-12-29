import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "../util/atomic.js";
import { normalizeRoot, projectKey } from "../util/paths.js";

/** Per-project user choices, shared by the MCP server, hooks and the extension console. */
export interface ProjectToggle {
  enabled: boolean;
  updatedAt?: string;
}

export interface PluginSettings {
  version: 1;
  /** Per source-folder switches (legacy 0.2.x entries and mirrors written with project switches). */
  projects: Record<string, ProjectToggle>;
  /** Per ZCode project switches, keyed by the project id from ZCode's project database. */
  zcodeProjects: Record<string, ProjectToggle>;
}

export const SETTINGS_FILE = "settings.json";

export function settingsPath(dataDir: string): string {
  return join(dataDir, SETTINGS_FILE);
}

function emptySettings(): PluginSettings {
  return { version: 1, projects: {}, zcodeProjects: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readToggleMap(value: unknown): Record<string, ProjectToggle> {
  const result: Record<string, ProjectToggle> = {};
  if (!isRecord(value)) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.enabled !== "boolean") continue;
    result[key] = {
      enabled: entry.enabled,
      ...(typeof entry.updatedAt === "string" ? { updatedAt: entry.updatedAt } : {}),
    };
  }
  return result;
}

/** Missing, corrupt or partially invalid files fall back to defaults (indexing enabled). */
export function readSettings(dataDir: string): PluginSettings {
  try {
    const raw: unknown = JSON.parse(readFileSync(settingsPath(dataDir), "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(raw)) return emptySettings();
    return {
      version: 1,
      projects: readToggleMap(raw.projects),
      zcodeProjects: readToggleMap(raw.zcodeProjects),
    };
  } catch {
    return emptySettings();
  }
}

export function writeSettings(dataDir: string, settings: PluginSettings): void {
  writeFileAtomicSync(settingsPath(dataDir), `${JSON.stringify(settings, null, 2)}\n`);
}

/** Enabled unless the user explicitly turned this source folder off. */
export function isProjectEnabledByKey(dataDir: string | undefined, key: string): boolean {
  if (!dataDir) return true;
  const entry = readSettings(dataDir).projects[key];
  return entry ? entry.enabled !== false : true;
}

/**
 * Effective switch for a ZCode project (or a single folder when projectId is null):
 * an explicit project-level entry wins; otherwise folder-level entries are combined
 * (a project is off if any of its folders was explicitly turned off in older versions).
 */
export function projectEnabledFromSettings(
  settings: PluginSettings,
  projectId: string | null | undefined,
  rootKeys: string[],
): boolean {
  if (projectId) {
    const direct = settings.zcodeProjects[projectId];
    if (direct) return direct.enabled !== false;
  }
  const entries = rootKeys.map((key) => settings.projects[key]).filter((entry): entry is ProjectToggle => Boolean(entry));
  if (entries.length > 0) return entries.every((entry) => entry.enabled !== false);
  return true;
}

export function isProjectEnabledFor(
  dataDir: string | undefined,
  projectId: string | null | undefined,
  rootKeys: string[],
): boolean {
  if (!dataDir) return true;
  return projectEnabledFromSettings(readSettings(dataDir), projectId, rootKeys);
}

export function isProjectEnabled(dataDir: string | undefined, root: string): boolean {
  return isProjectEnabledFor(dataDir, null, [projectKey(root)]);
}

/**
 * Sets the switch for a ZCode project (project-level entry plus a mirror on every
 * source folder so folder-only readers and shared folders stay consistent). With
 * projectId=null it only updates the given folder(s).
 */
export function setProjectEnabledFor(
  dataDir: string,
  target: { projectId?: string | null; roots: string[] },
  enabled: boolean,
): PluginSettings {
  const settings = readSettings(dataDir);
  const updatedAt = new Date().toISOString();
  if (target.projectId) {
    settings.zcodeProjects[target.projectId] = { enabled, updatedAt };
  }
  for (const root of target.roots) {
    if (!root) continue;
    settings.projects[projectKey(normalizeRoot(root))] = { enabled, updatedAt };
  }
  writeSettings(dataDir, settings);
  return settings;
}

/** Updates one folder-level switch. */
export function setProjectEnabledByKey(dataDir: string, key: string, enabled: boolean): PluginSettings {
  const settings = readSettings(dataDir);
  settings.projects[key] = { enabled, updatedAt: new Date().toISOString() };
  writeSettings(dataDir, settings);
  return settings;
}
