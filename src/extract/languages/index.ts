import type { LanguageExtractor } from "../types.js";
import { goExtractor } from "./go.js";
import { javaExtractor } from "./java.js";
import { kotlinExtractor } from "./kotlin.js";
import { pythonExtractor } from "./python.js";
import { tsxExtractor, typescriptExtractor } from "./typescript.js";
import { vueExtractor } from "./vue.js";

/** Every extractor with a grammar shipped in the plugin's `grammars/` directory. */
export const EXTRACTORS: readonly LanguageExtractor[] = [typescriptExtractor, tsxExtractor, vueExtractor, javaExtractor, kotlinExtractor, pythonExtractor, goExtractor];
