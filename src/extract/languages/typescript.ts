import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Ref, RefKind, SymbolKind } from "../types.js";
import {
  SymbolSink,
  childrenByType,
  descendantsByType,
  docCommentAbove,
  firstLine,
  isFieldOfParent,
  nameText,
  rangeOf,
  textOf,
  unquote,
} from "../util.js";

const TYPE_DECLARATIONS = new Map<string, SymbolKind>([
  ["class_declaration", "class"],
  ["abstract_class_declaration", "class"],
  ["interface_declaration", "interface"],
  ["enum_declaration", "enum"],
  ["type_alias_declaration", "type_alias"],
  ["internal_module", "namespace"],
  ["module", "namespace"],
]);

const FUNCTION_VALUES = new Set(["arrow_function", "function_expression", "function"]);

const IDENTIFIER = /^(?:[a-z_]*_)?identifier$/;

// Members are reached through their object (`x.method()`), so a bare identifier that
// happens to share a member's name is not treated as a reference to it.
const NON_VALUE_KINDS = new Set<SymbolKind>(["method", "constructor", "property", "field", "variable"]);

const MODIFIER_WORDS = [
  "export",
  "abstract",
  "static",
  "async",
  "public",
  "protected",
  "private",
  "readonly",
  "declare",
  "override",
  "get",
  "set",
] as const;

/**
 * tree-sitter-typescript parses plain JavaScript too. TSX (and JSX) needs its
 * own grammar build because type assertions and JSX tags compete for `<`.
 */
export function createTypescriptExtractor(
  lang: string,
  extensions: readonly string[],
  grammarFile: string,
): LanguageExtractor {
  return {
    lang,
    extensions,
    grammarFile,
    extract: (tree: Tree, source: string) => new TsExtractor(source, lang).run(tree),
  };
}

class TsExtractor {
  private readonly sink = new SymbolSink();
  private readonly refs: Ref[] = [];
  private readonly imports: FileIndexData["imports"] = [];
  private readonly pendingValueRefs: Ref[] = [];
  private readonly importedLocals = new Set<string>();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  private readonly localNames = new Set<string>();
  /** > 0 inside a function body, where bindings are not navigable across files. */
  private functionDepth = 0;
  /** qualifiedNames of the functions whose bodies are being visited; refs inside belong to the innermost one. */
  private readonly refContainers: string[] = [];

  constructor(
    private readonly source: string,
    private readonly lang: string,
  ) {}

  run(tree: Tree): FileIndexData {
    this.visit(tree.rootNode);
    // A bare identifier is only worth a `value` ref when this file declares or
    // imports that name; everything else is a local or a global.
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) {
      if (!NON_VALUE_KINDS.has(symbol.kind)) candidates.add(symbol.name);
    }
    for (const ref of this.pendingValueRefs) {
      // A name that some function binds locally would match its own local, not the declaration.
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: this.lang, package: "", symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }

  private visit(node: Node): void {
    switch (node.type) {
      case "class_declaration":
      case "abstract_class_declaration":
      case "interface_declaration":
      case "enum_declaration":
      case "type_alias_declaration":
      case "internal_module":
      case "module":
        return this.visitTypeDeclaration(node);
      case "function_declaration":
      case "generator_function_declaration":
        return this.visitFunction(node);
      case "method_definition":
      case "abstract_method_signature":
      case "method_signature":
        return this.visitMethod(node);
      case "function_signature":
        return this.visitFunction(node);
      case "public_field_definition":
        return this.visitField(node);
      case "lexical_declaration":
      case "variable_declaration":
        return this.visitLexicalDeclaration(node);
      case "import_statement":
        this.visitImport(node);
        return;
      case "export_statement":
        if (!this.visitImport(node)) this.visitChildren(node);
        return;
      case "call_expression":
        return this.visitCall(node);
      case "new_expression": {
        const constructor = node.childForFieldName("constructor");
        if (constructor) this.visitCallee(constructor, "new");
        const argumentsNode = node.childForFieldName("arguments");
        if (argumentsNode) this.visit(argumentsNode);
        return;
      }
      case "extends_clause":
      case "implements_clause":
        return this.visitHeritage(node);
      case "decorator": {
        for (const identifier of childrenByType(node, "identifier")) {
          this.addRef(this.text(identifier), "annotation", identifier);
        }
        return this.visitChildren(node);
      }
      case "type_identifier": {
        // The `name` slot of a declaration or type parameter is the declaration itself, not a use.
        const parent = node.parent;
        if (parent && isFieldOfParent(node, "name") && (TYPE_DECLARATIONS.has(parent.type) || parent.type === "type_parameter")) {
          return;
        }
        this.addRef(this.text(node), "type", node);
        return;
      }
      case "nested_type_identifier": {
        const name = node.childForFieldName("name");
        const module = node.childForFieldName("module");
        if (name) this.addRef(this.text(name), "type", name, module ? firstLine(this.text(module), 80) : "");
        return;
      }
      case "identifier":
      case "shorthand_property_identifier":
        return this.visitIdentifier(node);
      case "arrow_function":
      case "function_expression":
      case "function":
        return this.visitFunctionRest(node, undefined);
      default:
        break;
    }
    this.visitChildren(node);
  }

  private visitTypeDeclaration(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    const kind = TYPE_DECLARATIONS.get(node.type);
    if (!name || !kind) return this.visitChildren(node);
    this.sink.open({
      name,
      kind,
      range: rangeOf(node),
      signature: this.signatureBeforeBody(node),
      doc: this.doc(node),
      modifiers: this.modifiers(node),
    });
    // Type parameters and heritage clauses sit outside the body but belong to the type.
    const body = node.childForFieldName("body");
    this.visitChildren(node, body);
    if (body) {
      if (kind === "enum") this.visitEnumBody(body);
      this.visit(body);
    }
    this.sink.leave();
  }

  private visitEnumBody(body: Node): void {
    for (let i = 0; i < body.namedChildCount; i++) {
      const member = body.namedChild(i);
      const name = nameText(member?.childForFieldName("name") ?? member, this.source);
      if (member && name) this.sink.add({ name, kind: "field", range: rangeOf(member), signature: name, modifiers: ["static", "final"] });
    }
  }

  private visitFunction(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) {
      this.sink.add({
        name,
        kind: "function",
        hasBody: node.hasError ? undefined : !!node.childForFieldName("body"),
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    this.visitFunctionRest(node, name ? this.childQualifiedName(name) : undefined);
  }

  private visitMethod(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    const modifiers = this.modifiers(node);
    const isAccessor = modifiers.includes("get") || modifiers.includes("set");
    // Methods of an object literal (`{ m() {} }`) are not declarations of their own.
    if (name && node.parent?.type !== "object") {
      this.sink.add({
        name,
        kind: name === "constructor" ? "constructor" : isAccessor ? "property" : "method",
        hasBody: node.hasError || isAccessor ? undefined : !!node.childForFieldName("body"),
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: modifiers.filter((modifier) => modifier !== "get" && modifier !== "set"),
      });
    }
    this.visitFunctionRest(node, name ? this.childQualifiedName(name) : undefined);
  }

  private visitField(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) {
      this.sink.add({
        name,
        kind: "property",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    this.visitChildren(node, node.childForFieldName("value"));
    const value = node.childForFieldName("value");
    if (value) this.visitFunctionValue(value, name ? this.childQualifiedName(name) : undefined);
  }

  /** Visits an initializer; arrow functions and function expressions take the declarer's name as their ref container. */
  private visitFunctionValue(value: Node, container: string | undefined): void {
    if (container && (value.type === "arrow_function" || value.type === "function_expression" || value.type === "function")) {
      this.visitFunctionRest(value, container);
      return;
    }
    this.visit(value);
  }

  private visitLexicalDeclaration(node: Node): void {
    const keyword = node.childForFieldName("kind")?.text ?? "";
    for (const declarator of childrenByType(node, "variable_declarator")) {
      const value = declarator.childForFieldName("value");
      const kind: SymbolKind =
        value && FUNCTION_VALUES.has(value.type) ? "function" : keyword === "const" ? "constant" : "variable";
      const bound = this.boundNames(declarator).map((nameNode) => nameText(nameNode, this.source)).filter((name): name is string => Boolean(name));
      if (this.functionDepth === 0) {
        for (const name of bound) {
          this.sink.add({
            name,
            kind,
            range: rangeOf(declarator),
            signature: firstLine(this.text(declarator)),
            doc: this.doc(node),
            modifiers: keyword === "const" ? ["final"] : [],
          });
        }
      } else {
        for (const name of bound) this.localNames.add(name);
      }
      // The annotation (`let store: Store`) is a type mention in the enclosing scope, like a parameter's.
      const type = declarator.childForFieldName("type");
      if (type) this.visit(type);
      if (value) this.visitFunctionValue(value, bound.length === 1 ? this.childQualifiedName(bound[0]!) : undefined);
    }
  }

  private boundNames(declarator: Node): Node[] {
    const nameNode = declarator.childForFieldName("name");
    if (!nameNode) return [];
    if (IDENTIFIER.test(nameNode.type)) return [nameNode];
    return descendantsByType(nameNode, "identifier", "shorthand_property_identifier");
  }

  /** Visits parameters and return type in the enclosing scope, then the body as a function scope named by `container`. */
  private visitFunctionRest(node: Node, container?: string): void {
    const body = node.childForFieldName("body");
    const parameters = node.childForFieldName("parameters");
    if (parameters) {
      for (const parameter of descendantsByType(parameters, "required_parameter", "optional_parameter", "rest_pattern")) {
        const pattern = parameter.childForFieldName("pattern");
        if (!pattern) continue;
        const names = IDENTIFIER.test(pattern.type)
          ? [pattern]
          : descendantsByType(pattern, "identifier", "shorthand_property_identifier");
        for (const nameNode of names) this.localNames.add(this.text(nameNode));
      }
    }
    this.visitChildren(node, body);
    if (!body) return;
    this.functionDepth++;
    if (container) this.refContainers.push(container);
    this.visit(body);
    if (container) this.refContainers.pop();
    this.functionDepth--;
  }

  private visitCall(node: Node): void {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee, "call");
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }

  private visitCallee(callee: Node, kind: RefKind): void {
    if (callee.type === "member_expression") {
      const object = callee.childForFieldName("object");
      const property = callee.childForFieldName("property");
      const name = this.refName(property);
      if (name && property) {
        const receiver = object?.type === "super" ? "super" : object ? firstLine(this.text(object), 80) : "";
        this.addRef(name, kind, property, receiver);
      } else if (property) {
        this.visit(property);
      }
      if (object && object.type === "identifier") this.visitIdentifier(object);
      else if (object && object.type !== "super" && object.type !== "this") this.visit(object);
      return;
    }
    const name = this.refName(callee);
    if (name) {
      this.addRef(name, kind, callee);
      return;
    }
    this.visit(callee);
  }

  /** Handles `import ... from`, `export ... from` and side-effect imports. Returns false for plain exports. */
  private visitImport(node: Node): boolean {
    const sourceNode = node.childForFieldName("source");
    if (!sourceNode) return false;
    const items: string[] = [];
    if (node.type === "import_statement") {
      const clause = childrenByType(node, "import_clause")[0];
      if (clause) {
        for (const identifier of childrenByType(clause, "identifier")) {
          items.push(this.text(identifier));
          this.importedLocals.add(this.text(identifier));
        }
        for (const specifier of descendantsByType(clause, "import_specifier")) {
          const imported = nameText(specifier.childForFieldName("name"), this.source);
          const alias = specifier.childForFieldName("alias");
          if (!imported) continue;
          items.push(imported);
          this.importedLocals.add(alias ? this.text(alias) : imported);
        }
        for (const namespaceImport of descendantsByType(clause, "namespace_import")) {
          const alias = namespaceImport.childForFieldName("alias") ?? childrenByType(namespaceImport, "identifier")[0];
          items.push("*");
          if (alias) this.importedLocals.add(this.text(alias));
        }
      } else {
        items.push("*");
      }
    } else {
      for (const specifier of descendantsByType(node, "export_specifier")) {
        const name = nameText(specifier.childForFieldName("name"), this.source);
        if (name) items.push(name);
      }
      if (items.length === 0) items.push("*");
    }
    this.imports.push({
      module: unquote(this.text(sourceNode)),
      items: [...new Set(items)],
      range: rangeOf(node),
    });
    return true;
  }

  private visitHeritage(node: Node): void {
    const kind: RefKind = node.type === "extends_clause" ? "extends" : "implements";
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      const nameNode =
        child.type === "generic_type"
          ? child.childForFieldName("name")
          : child.type === "nested_type_identifier"
            ? child.childForFieldName("name")
            : child;
      const module = child.type === "nested_type_identifier" ? child.childForFieldName("module") : undefined;
      if (nameNode && this.refName(nameNode)) {
        this.addRef(this.text(nameNode), kind, nameNode, module ? firstLine(this.text(module), 80) : "");
      }
    }
  }

  private visitIdentifier(node: Node): void {
    if (
      isFieldOfParent(node, "name") ||
      isFieldOfParent(node, "alias") ||
      isFieldOfParent(node, "property") ||
      isFieldOfParent(node, "label")
    ) {
      return;
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.refContainer(),
    });
  }

  private visitChildren(node: Node, except?: Node | null): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }

  private text(node: Node): string {
    return textOf(this.source, node);
  }

  private refName(node: Node | null | undefined): string | undefined {
    return node && IDENTIFIER.test(node.type) ? this.text(node).replace(/^#/, "") : undefined;
  }

  private addRef(name: string, kind: RefKind, node: Node, receiver = ""): void {
    this.refs.push({ name, kind, range: rangeOf(node), receiver, container: this.refContainer() });
  }

  /** The innermost declaration a reference sits in: a function body when inside one, else the enclosing type. */
  private refContainer(): string {
    return this.refContainers.at(-1) ?? this.sink.container;
  }

  /** Qualified name a function would have at the current position (`Foo.run`, or `run`). */
  private childQualifiedName(name: string): string {
    const container = this.sink.container;
    return container ? `${container}.${name}` : name;
  }

  /** Doc comment above `node`, looking above the wrapping `export` statement when there is one. */
  private doc(node: Node): string | undefined {
    const parent = node.parent;
    const wrapped = parent?.type === "export_statement" && parent.childForFieldName("declaration")?.id === node.id;
    return docCommentAbove(wrapped ? parent : node, this.source);
  }

  private modifiers(node: Node): string[] {
    const name = node.childForFieldName("name");
    const head = this.source.slice(node.startIndex, name?.startIndex ?? node.endIndex);
    const found = new Set<string>();
    for (const modifier of MODIFIER_WORDS) {
      if (new RegExp(`(^|[^\\w$])${modifier}(?![\\w$])`).test(head)) found.add(modifier);
    }
    const parent = node.parent;
    if (parent?.type === "export_statement" && parent.childForFieldName("declaration")?.id === node.id) {
      found.add("export");
    }
    return [...found];
  }

  /** Declaration text up to the body, i.e. modifiers + name + parameters / type. */
  private signatureBeforeBody(node: Node): string {
    const body = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body ? body.startIndex : node.endIndex));
  }
}

export const typescriptExtractor = createTypescriptExtractor(
  "typescript",
  ["ts", "mts", "cts", "js", "mjs", "cjs"],
  "tree-sitter-typescript.wasm",
);

export const tsxExtractor = createTypescriptExtractor("tsx", ["tsx", "jsx"], "tree-sitter-tsx.wasm");
