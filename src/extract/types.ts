import type { Tree } from "web-tree-sitter";

/** 1-based line and column, matching what editors and ZCode's Read tool show. */
export interface Position {
  line: number;
  column: number;
}

/** End-exclusive range. */
export interface Range {
  start: Position;
  end: Position;
}

export type SymbolKind =
  | "class"
  | "interface"
  | "object"
  | "enum"
  | "annotation"
  | "record"
  | "struct"
  | "trait"
  | "type"
  | "type_alias"
  | "namespace"
  | "function"
  | "method"
  | "constructor"
  | "property"
  | "field"
  | "variable"
  | "constant";

/**
 * One declaration. Only declaration-level items are recorded: parameters and
 * function-local variables are not (they are not navigable across files).
 */
export interface SymbolDef {
  name: string;
  kind: SymbolKind;
  /** Dot-qualified enclosing containers (`com.foo.Bar`, `Foo`, `Foo.Inner`). '' at top level. */
  container: string;
  /** `container ? container + '.' + name : name`. */
  qualifiedName: string;
  range: Range;
  /** Single-line declaration signature (modifiers + name + parameters / type), <= 200 chars. */
  signature: string;
  /** Syntactic callable body. Omitted for unsupported or uncertain declarations. */
  hasBody?: boolean;
  /** Erased declared field type from the syntax tree, independent of signature truncation. */
  declaredType?: string;
  /** First sentence of the leading doc comment when present. */
  doc?: string;
  /** Subset of: static abstract final async export public protected private override readonly declare. */
  modifiers: string[];
}

/**
 * `call`: a call site (name = callee identifier, receiver = textual object for `obj.m()`).
 * `new`: constructor call. `type`: a type reference. `extends` / `implements`: inheritance clauses.
 * `annotation`: Java/Kotlin annotations, TS decorators. `import`: re-export / star imports.
 * `value`: identifier used as a value (only when the name is declared or imported by the same file).
 */
export type RefKind = "call" | "type" | "value" | "import" | "extends" | "implements" | "new" | "annotation";

export interface Ref {
  name: string;
  kind: RefKind;
  /** Range of the identifier only. */
  range: Range;
  /** Textual receiver for member access (`obj` in `obj.foo()`), '' otherwise. */
  receiver: string;
  /** A local binding shadows fields, even if its type cannot be inferred (""). */
  localReceiverType?: string;
  /** qualifiedName of the innermost enclosing declaration, '' at top level. */
  container: string;
}

export interface ImportDecl {
  /** Module specifier exactly as written: `./x`, `java.util`, `lodash`. */
  module: string;
  /** Imported item names ('*' for star imports). */
  items: string[];
  range: Range;
}

/** One heading-delimited section of a documentation file (or the preamble before the first heading). */
export interface DocSectionDef {
  /** Heading level 1-6; 0 for the preamble before the first heading (also plain-text files). */
  level: number;
  /** Heading text without `#` marks; '' for preamble. */
  title: string;
  /** Breadcrumb of enclosing headings including this one (`A > B`); '' for preamble. */
  path: string;
  /** 1-based line of the heading (preamble: 1). */
  line: number;
  /** Last line of this section's own body (inclusive, before the next heading). */
  endLine: number;
  /** 1-based line where `content` starts. */
  contentStartLine: number;
  /** Raw body text between this heading and the next heading. */
  content: string;
}

/** Everything one indexed file contributes. */
export interface FileIndexData {
  /** Grammar name, see LanguageExtractor.lang, or a document language (`markdown`, `text`). */
  lang: string;
  /** package / namespace / module declared by the file, '' if none. */
  package: string;
  symbols: SymbolDef[];
  refs: Ref[];
  imports: ImportDecl[];
  /** Document sections for indexed documentation files; absent for source files. */
  sections?: DocSectionDef[];
}

/** Optional text handed to tree-sitter instead of the raw file (e.g. a Vue SFC with non-script regions masked). */
export interface PreparedSource {
  /** Text to parse. Positions must stay aligned with the original source (same length and newlines). */
  source: string;
  /** Grammar file overriding `grammarFile` for this file. */
  grammarFile?: string;
}

export interface LanguageExtractor {
  readonly lang: string;
  /** Lower-case extensions without the dot. */
  readonly extensions: readonly string[];
  /** File name inside the grammars directory. */
  readonly grammarFile: string;
  /** Optional pre-parse transform of the file text. */
  prepare?(source: string): PreparedSource;
  /** `path` is the indexed file's path; extractors that derive names from it (Vue components) use the basename. */
  extract(tree: Tree, source: string, path?: string): FileIndexData;
}

export function emptyIndex(lang: string): FileIndexData {
  return { lang, package: "", symbols: [], refs: [], imports: [] };
}
