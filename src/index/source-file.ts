import { constants, realpathSync } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

/** Pin roots at pipeline startup. A configured root may itself be a link. */
export function canonicalRoots(roots: string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const root of roots) {
    try {
      result.set(root, realpathSync.native(root));
    } catch {
      // An unavailable source folder grants no read access.
    }
  }
  return result;
}

export function expectedPath(roots: Map<string, string>, absolute: string): string | undefined {
  for (const [root, canonical] of roots) {
    const path = relative(root, absolute);
    if (path && !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)) return join(canonical, path);
  }
  return undefined;
}

export type SourceRead = { raw: Buffer } | { skipped: "unsafe" | "unavailable" | "tooLarge" | "changed" };

/** Verify the listed path again at open time. Never follow a replaced directory or a file link. */
export async function readSourceFile(path: string, expected: string | undefined, maxBytes: number): Promise<SourceRead> {
  if (!expected) return { skipped: "unsafe" };
  try {
    const before = await lstat(path);
    if (!before.isFile() || relative(expected, await realpath(path)) !== "") return { skipped: "unsafe" };
    if (before.size > maxBytes) return { skipped: "tooLarge" };
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) return { skipped: "changed" };
      // readFile() can grow without bound if another process keeps appending.
      const raw = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < raw.length) {
        const { bytesRead } = await handle.read(raw, offset, raw.length - offset, offset);
        if (!bytesRead) return { skipped: "changed" };
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) return { skipped: "changed" };
      return { raw };
    } finally {
      await handle.close();
    }
  } catch {
    return { skipped: "unavailable" };
  }
}
