import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Language, Parser, type Tree } from "web-tree-sitter";
import { docLangFor } from "./documents.js";
import { EXTRACTORS } from "./languages/index.js";
import type { FileIndexData, LanguageExtractor } from "./types.js";

interface WasmLocation {
  /** The tree-sitter core module. */
  coreWasm: string;
  /** Directory holding `tree-sitter-<grammar>.wasm` files. */
  grammarDir: string;
}

/**
 * Finds the WASM assets for the current layout:
 * bundle (`<plugin>/mcp-server.mjs` + `<plugin>/grammars/`), built plugin
 * directory, or plain `node_modules` while running from source.
 */
export function resolveWasmLocation(override?: string): WasmLocation {
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = resolve(here, "..", "..");
  const pluginGrammars = join(repo, "plugins", "zcode-code-index", "grammars");
  const candidates: WasmLocation[] = [];
  if (override) candidates.push({ coreWasm: join(override, "tree-sitter.wasm"), grammarDir: override });
  candidates.push({ coreWasm: join(here, "grammars", "tree-sitter.wasm"), grammarDir: join(here, "grammars") });
  candidates.push({ coreWasm: join(pluginGrammars, "tree-sitter.wasm"), grammarDir: pluginGrammars });
  candidates.push({
    coreWasm: join(repo, "node_modules", "web-tree-sitter", "tree-sitter.wasm"),
    grammarDir: join(repo, "node_modules", "tree-sitter-wasms", "out"),
  });
  const usable = candidates.find(
    (candidate) => existsSync(candidate.coreWasm) && existsSync(join(candidate.grammarDir, "tree-sitter-typescript.wasm")),
  );
  if (!usable) {
    throw new Error(
      `tree-sitter WASM assets not found (looked in: ${candidates.map((candidate) => candidate.grammarDir).join(", ")}). Run \`npm run build\` or \`npm install\`.`,
    );
  }
  return usable;
}

let parserInit: Promise<void> | undefined;

async function initParserModule(location: WasmLocation): Promise<void> {
  // Parser.init() is per thread/module instance; the promise is shared so several
  // runtimes in one thread (tests) reuse the same module.
  parserInit ??= Parser.init({
    locateFile: (file: string, directory: string) => (/\.wasm$/.test(file) ? location.coreWasm : join(directory, file)),
  });
  await parserInit;
}

/** Per-thread parser plus the lazily loaded grammars. Not shared across threads. */
export class ExtractRuntime {
  private readonly parser = new Parser();
  private readonly languages = new Map<string, Language>();

  private constructor(private readonly location: WasmLocation) {}

  static async create(options: { wasmDir?: string } = {}): Promise<ExtractRuntime> {
    const location = resolveWasmLocation(options.wasmDir);
    await initParserModule(location);
    return new ExtractRuntime(location);
  }

  async language(grammarFile: string): Promise<Language> {
    let language = this.languages.get(grammarFile);
    if (!language) {
      language = await Language.load(join(this.location.grammarDir, grammarFile));
      this.languages.set(grammarFile, language);
    }
    return language;
  }

  async parse(extractor: LanguageExtractor, source: string, grammarFile = extractor.grammarFile): Promise<Tree> {
    this.parser.setLanguage(await this.language(grammarFile));
    const tree = this.parser.parse(source);
    if (!tree) throw new Error(`tree-sitter could not parse ${extractor.lang} source`);
    return tree;
  }

  /**
   * Never throws on malformed sources: tree-sitter always produces a tree, with ERROR nodes where needed.
   * The tree lives in WASM memory and must be freed explicitly: trees that are never deleted grow the
   * heap by roughly 30x the source size until the module aborts (every later parse then fails).
   */
  async indexSource(extractor: LanguageExtractor, source: string, path?: string): Promise<FileIndexData> {
    const prepared = extractor.prepare?.(source);
    const tree = await this.parse(extractor, prepared?.source ?? source, prepared?.grammarFile);
    try {
      // The extractor gets the original source: prepared text keeps the same offsets, so node indices still slice it.
      return extractor.extract(tree, source, path);
    } finally {
      tree.delete();
    }
  }
}

/** The extractor responsible for a file path, by extension. */
export function extractorFor(filePath: string): LanguageExtractor | undefined {
  const dot = filePath.lastIndexOf(".");
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (dot <= slash || dot === filePath.length - 1) return undefined;
  const extension = filePath.slice(dot + 1).toLowerCase();
  return EXTRACTORS.find((extractor) => extractor.extensions.includes(extension));
}

/** Language id for every indexable file: source languages first, then documentation formats. */
export function indexableLangFor(filePath: string): string | undefined {
  return extractorFor(filePath)?.lang ?? docLangFor(filePath);
}
