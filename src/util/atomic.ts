import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Synchronous sleep for bounded rename retries (Windows transiently locks files being read). */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      /* busy wait */
    }
  }
}

/**
 * Writes a small JSON/config file atomically: temp file in the same directory, then rename.
 * Overwriting rename can transiently fail on Windows (EPERM/EBUSY/EACCES); retry briefly.
 */
export function writeFileAtomicSync(filePath: string, content: string, attempts = 5): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= attempts) {
        try {
          rmSync(tmp, { force: true });
        } catch {
          // ignore cleanup failure
        }
        throw error;
      }
      sleepSync(10 * attempt);
    }
  }
}
