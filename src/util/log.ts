import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

const MAX_LOG_BYTES = 2 * 1024 * 1024;

/**
 * Append-only JSON-lines logger. stdout belongs to MCP, so diagnostics go to a
 * file and (only in debug mode) to stderr. Never throws.
 */
export function createLogger(logPath: string | undefined, scope = "index"): Logger {
  const debug = Boolean(process.env.ZCODE_CODE_INDEX_DEBUG);
  let queue: Promise<void> = Promise.resolve();
  const write = (level: string, message: string, fields?: Record<string, unknown>) => {
    const line = `${JSON.stringify({ time: new Date().toISOString(), level, scope, message, ...fields })}\n`;
    if (debug) process.stderr.write(`[code-index:${level}] ${message}${fields ? ` ${JSON.stringify(fields)}` : ""}\n`);
    if (!logPath) return;
    queue = queue.then(async () => {
      try {
        const info = await stat(logPath).catch(() => undefined);
        if (info && info.size > MAX_LOG_BYTES) {
          await rm(`${logPath}.1`, { force: true });
          await rename(logPath, `${logPath}.1`);
        }
        await mkdir(dirname(logPath), { recursive: true });
        await appendFile(logPath, line, "utf8");
      } catch {
        // Logging must never break indexing.
      }
    });
  };
  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}

export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
