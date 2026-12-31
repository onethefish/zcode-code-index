import { ExtractRuntime, extractorFor } from "../../src/extract/runtime.js";
import type { FileIndexData } from "../../src/extract/types.js";

let runtime: Promise<ExtractRuntime> | undefined;

/** Shared per-process runtime so tests do not reload WASM for every case. */
export async function indexSource(path: string, source: string): Promise<FileIndexData> {
  const extractor = extractorFor(path);
  if (!extractor) throw new Error(`no extractor for ${path}`);
  runtime ??= ExtractRuntime.create();
  return (await runtime).indexSource(extractor, source, path);
}

export function names(data: FileIndexData, kind?: string): string[] {
  return data.symbols.filter((symbol) => kind === undefined || symbol.kind === kind).map((symbol) => symbol.qualifiedName);
}
