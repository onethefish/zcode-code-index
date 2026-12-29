import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute, symlink-free-enough canonical form of a project root. */
export function normalizeRoot(root: string): string {
  return resolve(root);
}

/** Directory separator agnostic, always `/`. */
export function toPosix(path: string): string {
  return sep === "\\" ? path.split(sep).join("/") : path;
}

/** Project-relative posix path of an absolute path, or the input when it is already relative. */
export function toProjectPath(root: string, target: string): string {
  const absolute = isAbsolute(target) ? target : join(root, target);
  const relativePath = relative(root, absolute);
  return toPosix(relativePath);
}

/** Stable, file-system-safe id of a project root (case-insensitive on Windows). */
export function projectKey(root: string): string {
  const canonical = toPosix(normalizeRoot(root));
  return createHash("sha256").update(process.platform === "win32" ? canonical.toLowerCase() : canonical).digest("hex").slice(0, 16);
}

/** Simple name for humans: last path segment plus a short hash to keep projects apart. */
export function projectLabel(root: string): string {
  const name = toPosix(normalizeRoot(root)).split("/").filter(Boolean).at(-1) ?? "project";
  return `${name}-${projectKey(root).slice(0, 6)}`;
}

/** Directory of the current module; works in bundles (`import.meta.url` is preserved by esbuild). */
export function moduleDir(metaUrl: string): string {
  return dirname(fileURLToPath(metaUrl));
}
