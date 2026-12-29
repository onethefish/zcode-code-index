import { isProjectEnabledFor } from "../config/project-settings.js";
import { normalizeRoot, projectKey, projectLabel } from "../util/paths.js";
import { findZcodeProjectByRoot, orderedProjectRoots } from "./zcode-projects.js";

/** Everything the runtime, hooks and console need to know about the project behind one working folder. */
export interface ResolvedProject {
  /** Input working folder (session cwd / primary root). */
  root: string;
  rootKey: string;
  projectId: string | null;
  name: string;
  /** Primary source folder when the root belongs to a ZCode project. */
  primaryRoot: string | null;
  /** All source folders the index covers (primary first). */
  roots: string[];
  /** Directory name under `<dataDir>/projects/` that holds this project's index. */
  indexKey: string;
  enabled: boolean;
}

export interface ResolveOptions {
  /** Override for the ZCode project database path (tests / non-standard installs). */
  projectDbPath?: string;
}

/**
 * Resolves a session working folder to its ZCode project (when the folder belongs
 * to one) and the effective per-project switch. Falls back to a single-folder
 * "project" for folders not present in ZCode's project database (CLI/draft dirs).
 */
export function resolveProjectForRoot(root: string, dataDir: string | undefined, options: ResolveOptions = {}): ResolvedProject {
  const normalized = normalizeRoot(root);
  const project = findZcodeProjectByRoot(normalized, options.projectDbPath);
  if (project) {
    const ordered = orderedProjectRoots(project);
    if (ordered.length > 0) {
      const primary = ordered.find((entry) => entry.isPrimary)?.root ?? ordered[0]!.root;
      const roots = [primary, ...ordered.map((entry) => entry.root).filter((entry) => entry !== primary)];
      const rootKeys = roots.map((entry) => projectKey(entry));
      return {
        root: normalized,
        rootKey: projectKey(normalized),
        projectId: project.id,
        name: project.name,
        primaryRoot: primary,
        roots,
        // Index directories stay keyed by the primary source folder (matching the
        // session working directory and existing 0.1/0.2 data); additional roots live
        // in the same database as absolute paths.
        indexKey: projectKey(primary),
        enabled: isProjectEnabledFor(dataDir, project.id, rootKeys),
      };
    }
  }
  const rootKey = projectKey(normalized);
  return {
    root: normalized,
    rootKey,
    projectId: null,
    name: projectLabel(normalized),
    primaryRoot: null,
    roots: [normalized],
    indexKey: rootKey,
    enabled: isProjectEnabledFor(dataDir, null, [rootKey]),
  };
}

/** Stable signature of the index layout; a change means an open pipeline must be reopened. */
export function projectIndexSignature(resolved: ResolvedProject): string {
  return `${resolved.indexKey}\n${resolved.primaryRoot ?? ""}\n${resolved.roots.join("\n")}`;
}
