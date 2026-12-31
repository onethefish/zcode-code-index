import { createHash } from "node:crypto";
import { readSourceFile } from "./source-file.js";
import { ExtractRuntime } from "../extract/runtime.js";
import { extractDocument, isDocLang } from "../extract/documents.js";
import { EXTRACTORS } from "../extract/languages/index.js";
import type { FileResult, IndexTaskFile } from "./protocol.js";

/** Files larger than this are not read at all (same order of magnitude as IDE limits). */
export const MAX_PARSE_BYTES = 20 * 1024 * 1024;

const extractors = new Map(EXTRACTORS.map((extractor) => [extractor.lang, extractor]));

let runtime: ExtractRuntime | undefined;

async function engine(): Promise<ExtractRuntime> {
  runtime ??= await ExtractRuntime.create();
  return runtime;
}

/**
 * Reads, parses and extracts a batch of files. Used by worker threads and, when
 * no worker bundle is available (tests, odd deployments), inline in the main thread.
 * Never throws: every file yields a result.
 */
export async function indexFiles(files: IndexTaskFile[], engineFactory: () => Promise<ExtractRuntime> = engine): Promise<FileResult[]> {
  const results: FileResult[] = [];
  let treeSitter: ExtractRuntime | undefined;
  let engineError: string | undefined;
  for (const file of files) {
    const started = performance.now();
    try {
      const read = await readSourceFile(file.absPath, file.expectedPath ?? file.absPath, Math.min(file.maxBytes ?? MAX_PARSE_BYTES, MAX_PARSE_BYTES));
      if ("skipped" in read) {
        if (read.skipped === "unavailable") throw new Error("File unavailable during indexing");
        results.push({ fileId: file.fileId, path: file.absPath, outcome: "skipped", bytes: 0, elapsedMs: 0 });
        continue;
      }
      const { raw } = read;
      const bytes = raw.byteLength;
      if (bytes > MAX_PARSE_BYTES || looksBinary(raw)) {
        results.push({ fileId: file.fileId, path: file.absPath, outcome: "skipped", bytes, elapsedMs: 0 });
        continue;
      }
      const source = raw.toString("utf8");
      // A BOM would shift every column by one; drop it before parsing.
      const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
      let data;
      if (isDocLang(file.lang)) {
        // Documentation extraction is plain text processing; tree-sitter is not needed.
        data = extractDocument(file.lang, text);
      } else {
        const extractor = extractors.get(file.lang);
        if (!extractor) throw new Error(`no extractor for language ${file.lang}`);
        if (!treeSitter) {
          if (engineError) throw new Error(engineError);
          try {
            treeSitter = await engineFactory();
          } catch (error) {
            engineError = describe(error);
            throw error;
          }
        }
        data = await treeSitter.indexSource(extractor, text, file.absPath);
      }
      results.push({
        fileId: file.fileId,
        path: file.absPath,
        outcome: "indexed",
        data,
        contentHash: createHash("sha1").update(raw).digest("hex"),
        bytes,
        elapsedMs: performance.now() - started,
      });
    } catch (error) {
      results.push({
        fileId: file.fileId,
        path: file.absPath,
        outcome: "error",
        error: describe(error),
        bytes: 0,
        elapsedMs: performance.now() - started,
      });
    }
  }
  return results;
}

function looksBinary(raw: Buffer): boolean {
  return raw.subarray(0, 8192).includes(0);
}

/** Errors that mean the parser's WASM instance is unusable (an abort leaves its state undefined). */
export function isParserFatal(message: string | undefined): boolean {
  return Boolean(message && /Aborted\(\)|Program terminated|memory access out of bounds|unreachable/.test(message));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
