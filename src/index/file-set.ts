import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { indexableLangFor } from "../extract/runtime.js";
import { toPosix } from "../util/paths.js";

export interface ScannedFile {
  /** Project-relative posix path. */
  path: string;
  absPath: string;
  lang: string;
  size: number;
  mtimeMs: number;
}

export interface ScanResult {
  /** Files with a known language and within the size limit. */
  files: ScannedFile[];
  /** Paths of every other listed file (configs, docs, unknown extensions), for file search. */
  others: string[];
  tooLarge: number;
  via: "git" | "walk";
  durationMs: number;
}

export interface ScanOptions {
  root: string;
  maxFileSizeBytes: number;
  /** Extra directory names to skip when walking (never needed for git listings). */
  exclude?: string[];
}

/** Directories never worth walking when git cannot enumerate the tree for us. */
const DEFAULT_WALK_IGNORES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "out",
  "target",
  "bin",
  "obj",
  ".idea",
  ".vs",
  ".gradle",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "coverage",
  ".pytest_cache",
  ".dart_tool",
  "DerivedData",
]);

const STAT_CONCURRENCY = 128;

/**
 * Enumerates the indexable files of a project. Git repositories are listed through
 * `git ls-files` so `.gitignore` rules apply exactly as the agent's other git-aware
 * tools see them; everything else falls back to a directory walk with a fixed
 * ignore list.
 */
export async function scanFileSet(options: ScanOptions): Promise<ScanResult> {
  const started = Date.now();
  const listed = await listThroughGit(options.root);
  const via = listed ? "git" : "walk";
  const paths = listed ?? (await walk(options.root, new Set([...DEFAULT_WALK_IGNORES, ...(options.exclude ?? [])]), []));
  const candidates: string[] = [];
  const others: string[] = [];
  for (const path of paths) {
    if (indexableLangFor(path)) candidates.push(path);
    else others.push(path);
  }
  const files: ScannedFile[] = [];
  let tooLarge = 0;
  let cursor = 0;
  const statOne = async (): Promise<void> => {
    while (cursor < candidates.length) {
      const path = candidates[cursor++]!;
      const absPath = join(options.root, path);
      try {
        const info = await lstat(absPath);
        if (!info.isFile()) continue;
        if (info.size > options.maxFileSizeBytes) {
          tooLarge++;
          continue;
        }
        files.push({ path, absPath, lang: indexableLangFor(path)!, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) });
      } catch {
        // Vanished between listing and stat (build output, deleted file): skip.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, statOne));
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, others, tooLarge, via, durationMs: Date.now() - started };
}

async function listThroughGit(root: string): Promise<string[] | undefined> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        "git",
        // tracked files + untracked-but-not-ignored files, NUL separated so odd names survive
        ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
        { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
        (error, out) => (error ? reject(error) : resolve(out)),
      );
    });
    return stdout.split("\0").filter(Boolean).map(toPosix);
  } catch {
    return undefined;
  }
}

async function walk(root: string, ignores: Set<string>, prefix: string[]): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, ...prefix), { withFileTypes: true });
  } catch {
    return [];
  }
  const result: string[] = [];
  for (const entry of entries) {
    if (ignores.has(entry.name)) continue;
    const relative = [...prefix, entry.name].join("/");
    if (entry.isDirectory()) {
      // Dot directories are configuration or tooling state, with the one exception of CI workflows.
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      result.push(...(await walk(root, ignores, [...prefix, entry.name])));
    } else if (entry.isFile()) {
      result.push(toPosix(relative));
    }
  }
  return result;
}
