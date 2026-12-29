import { EXTRACTORS } from "./languages/index.js";

/** Grammar files the build must ship next to the server (`grammars/` directory). */
export const GRAMMAR_FILES: readonly string[] = [...new Set(EXTRACTORS.map((extractor) => extractor.grammarFile))];
