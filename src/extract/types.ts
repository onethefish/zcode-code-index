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

/** Everything one indexed file contributes. */
export interface FileIndexData {
  /** Grammar name, see LanguageExtractor.lang. */
  lang: string;
  /** package / namespace / module declared by the file, '' if none. */
  package: string;
  symbols: SymbolDef[];
  refs: Ref[];
  imports: ImportDecl[];
}

export interface LanguageExtractor {
  readonly lang: string;
  /** Lower-case extensions without the dot. */
  readonly extensions: readonly string[];
  /** File name inside the grammars directory. */
  readonly grammarFile: string;
  extract(tree: Tree, source: string): FileIndexData;
}

export function emptyIndex(lang: string): FileIndexData {
  return { lang, package: "", symbols: [], refs: [], imports: [] };
}
