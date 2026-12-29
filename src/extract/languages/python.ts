import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Ref, RefKind, SymbolKind } from "../types.js";
import { SymbolSink, firstLine, isFieldOfParent, rangeOf, textOf } from "../util.js";

type ScopeKind = "module" | "class" | "function";

const CLASS_CONSTANT = /^[A-Z][A-Z0-9_]*$/;
// ALL_CAPS or Pascal_Snake names are the Python convention for module constants.
const MODULE_CONSTANT = /^[A-Z][A-Z0-9_]*$|^[A-Z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/;

export const pythonExtractor: LanguageExtractor = {
  lang: "python",
  extensions: ["py", "pyi"],
  grammarFile: "tree-sitter-python.wasm",
  extract: (tree: Tree, source: string) => new PyExtractor(source).run(tree),
};

class PyExtractor {
  private readonly sink = new SymbolSink();
  private readonly refs: Ref[] = [];
  private readonly imports: FileIndexData["imports"] = [];
  private readonly pendingValueRefs: Ref[] = [];
  private readonly importedLocals = new Set<string>();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  private readonly localNames = new Set<string>();
  private readonly scopes: ScopeKind[] = ["module"];

  constructor(private readonly source: string) {}

  run(tree: Tree): FileIndexData {
    this.visit(tree.rootNode);
    // A bare identifier is only worth a `value` ref when this file declares or
    // imports that name; everything else is a builtin, local, or global.
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) candidates.add(symbol.name);
    for (const ref of this.pendingValueRefs) {
      // A name that some function binds locally would match its own local, not the declaration.
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: "python", package: "", symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }

  private visit(node: Node): void {
    switch (node.type) {
      case "class_definition":
        return this.visitClass(node);
      case "function_definition":
        return this.visitFunction(node);
      case "decorated_definition":
        return this.visitDecorated(node);
      case "decorator":
        return this.visitDecorator(node);
      case "assignment":
        return this.visitAssignment(node);
      case "augmented_assignment":
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("left"));
        return this.visitChildren(node);
      case "named_expression": {
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("name"));
        return this.visitChildren(node);
      }
      case "for_statement":
      case "for_in_clause":
        if (this.inFunction()) this.addBoundNames(node.childForFieldName("left"));
        return this.visitChildren(node);
      case "as_pattern_target":
        if (this.inFunction()) this.addBoundNames(node);
        return this.visitChildren(node);
      case "global_statement":
      case "nonlocal_statement":
        return;
      case "lambda":
        return this.visitLambda(node);
      case "import_statement":
        return this.visitImportStatement(node);
      case "import_from_statement":
        return this.visitImportFrom(node);
      case "future_import_statement":
        return this.visitFutureImport(node);
      case "call":
        return this.visitCall(node);
      case "type":
        return this.visitType(node);
      case "identifier":
        return this.visitIdentifier(node);
      case "comment":
        return;
      default:
        break;
    }
    this.visitChildren(node);
  }

  private visitClass(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const superclasses = node.childForFieldName("superclasses");
    const typeParameters = node.childForFieldName("type_parameters");
    const name = nameNode ? this.text(nameNode) : undefined;
    if (!name) {
      this.visitChildren(node);
      return;
    }
    this.sink.open({
      name,
      kind: "class",
      range: rangeOf(node),
      signature: this.signatureBeforeBody(node),
      doc: this.docstring(body),
      modifiers: [],
    });
    if (superclasses) this.visitHeritage(superclasses);
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.id === nameNode?.id || child.id === body?.id || child.id === superclasses?.id) continue;
      if (child.id === typeParameters?.id) continue;
      this.visit(child);
    }
    this.visitBlock(body, "class");
    this.sink.leave();
  }

  private visitHeritage(superclasses: Node): void {
    for (let i = 0; i < superclasses.namedChildCount; i++) {
      const base = superclasses.namedChild(i);
      if (!base || base.type === "keyword_argument") continue;
      this.visitBaseClass(base);
    }
  }

  private visitBaseClass(node: Node): void {
    let current: Node | null = node;
    // `Generic[T]` is a subscript whose value is the actual base class.
    while (current && (current.type === "subscript" || current.type === "parenthesized_expression")) {
      current = current.childForFieldName("value") ?? current.namedChild(0);
    }
    if (!current) return;
    if (current.type === "identifier") {
      this.addRef(this.text(current), "extends", current);
      return;
    }
    if (current.type === "attribute") {
      const attribute = current.childForFieldName("attribute");
      const object = current.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        this.addRef(this.text(attribute), "extends", attribute, object ? firstLine(this.text(object), 80) : "");
      }
    }
  }

  private visitFunction(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const parameters = node.childForFieldName("parameters");
    const returnType = node.childForFieldName("return_type");
    const name = nameNode ? this.text(nameNode) : undefined;
    if (name) {
      this.sink.open({
        name,
        kind: "function",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.docstring(body),
        modifiers: this.hasAsync(node) ? ["async"] : [],
      });
    }
    this.collectParameterNames(parameters);
    if (parameters) this.visit(parameters);
    if (returnType) this.visit(returnType);
    this.visitBlock(body, "function");
    if (name) this.sink.leave();
  }

  private visitDecorated(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child?.type === "decorator") this.visit(child);
    }
    const definition = node.childForFieldName("definition");
    if (definition) this.visit(definition);
  }

  private visitDecorator(node: Node): void {
    const expression = node.namedChild(0);
    if (expression) this.addAnnotation(expression);
    this.visitChildren(node);
  }

  private addAnnotation(expression: Node): void {
    let current: Node | null = expression;
    while (current) {
      if (current.type === "call") {
        current = current.childForFieldName("function");
        continue;
      }
      if (current.type === "attribute") {
        const attribute = current.childForFieldName("attribute");
        const object = current.childForFieldName("object");
        if (attribute && attribute.type === "identifier") {
          this.addRef(this.text(attribute), "annotation", attribute, object ? firstLine(this.text(object), 80) : "");
        }
        return;
      }
      if (current.type === "identifier") {
        this.addRef(this.text(current), "annotation", current);
        return;
      }
      return;
    }
  }

  private visitAssignment(node: Node): void {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const typeNode = node.childForFieldName("type");
    if (this.inFunction()) {
      this.addBoundNames(left);
      if (left && left.type !== "identifier") this.visit(left);
      if (typeNode) this.visit(typeNode);
      if (right) this.visit(right);
      return;
    }
    if (left && left.type === "identifier") {
      const name = this.text(left);
      const isClassScope = this.currentScope() === "class";
      let kind: SymbolKind;
      let modifiers: string[];
      if (isClassScope) {
        kind = CLASS_CONSTANT.test(name) ? "constant" : "field";
        modifiers = ["static"];
      } else if (MODULE_CONSTANT.test(name)) {
        kind = "constant";
        modifiers = ["final"];
      } else {
        kind = "variable";
        modifiers = [];
      }
      this.sink.add({
        name,
        kind,
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        modifiers,
      });
      if (typeNode) this.visit(typeNode);
      if (right) this.visit(right);
      return;
    }
    if (left) this.visit(left);
    if (typeNode) this.visit(typeNode);
    if (right) this.visit(right);
  }

  private visitLambda(node: Node): void {
    const parameters = node.childForFieldName("parameters");
    const body = node.childForFieldName("body");
    this.collectParameterNames(parameters);
    if (parameters) this.visit(parameters);
    this.visitBlock(body, "function");
  }

  private visitCall(node: Node): void {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee);
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }

  private visitCallee(callee: Node): void {
    if (callee.type === "identifier") {
      const name = this.text(callee);
      this.addRef(name, "call", callee);
      if (/^[A-Z]/.test(name)) this.addRef(name, "new", callee);
      return;
    }
    if (callee.type === "attribute") {
      const attribute = callee.childForFieldName("attribute");
      const object = callee.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        const name = this.text(attribute);
        const receiver = object ? firstLine(this.text(object), 80) : "";
        this.addRef(name, "call", attribute, receiver);
        if (/^[A-Z]/.test(name)) this.addRef(name, "new", attribute, receiver);
        if (object) this.visit(object);
        return;
      }
    }
    this.visit(callee);
  }

  private visitType(node: Node): void {
    if (node.type === "identifier") {
      this.addRef(this.text(node), "type", node);
      return;
    }
    if (node.type === "attribute") {
      const attribute = node.childForFieldName("attribute");
      const object = node.childForFieldName("object");
      if (attribute && attribute.type === "identifier") {
        this.addRef(this.text(attribute), "type", attribute, object ? firstLine(this.text(object), 80) : "");
      }
      return;
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) this.visitType(child);
    }
  }

  private visitImportStatement(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "dotted_name") {
        const module = this.text(child);
        this.imports.push({ module, items: ["*"], range: rangeOf(node) });
        const first = child.namedChild(0);
        if (first && first.type === "identifier") this.importedLocals.add(this.text(first));
      } else if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const module = this.text(nameNode);
        this.imports.push({ module, items: ["*"], range: rangeOf(node) });
        const local = aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : this.firstDottedSegment(nameNode);
        if (local) this.importedLocals.add(local);
      }
    }
  }

  private visitImportFrom(node: Node): void {
    const moduleNode = node.childForFieldName("module_name");
    const module = moduleNode ? this.text(moduleNode) : "";
    const items: string[] = [];
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === moduleNode?.id) continue;
      if (child.type === "wildcard_import") {
        items.push("*");
      } else if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const imported = this.text(nameNode);
        items.push(imported);
        this.importedLocals.add(aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : imported);
      } else if (child.type === "dotted_name" || child.type === "identifier") {
        const imported = this.text(child);
        items.push(imported);
        this.importedLocals.add(imported);
      }
    }
    this.imports.push({
      module,
      items: items.length > 0 ? [...new Set(items)] : ["*"],
      range: rangeOf(node),
    });
  }

  private visitFutureImport(node: Node): void {
    const items: string[] = [];
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "aliased_import") {
        const nameNode = child.childForFieldName("name");
        const aliasNode = child.childForFieldName("alias");
        if (!nameNode) continue;
        const imported = this.text(nameNode);
        items.push(imported);
        this.importedLocals.add(aliasNode && aliasNode.type === "identifier" ? this.text(aliasNode) : imported);
      } else if (child.type === "dotted_name" || child.type === "identifier") {
        const imported = this.text(child);
        items.push(imported);
        this.importedLocals.add(imported);
      }
    }
    this.imports.push({
      module: "__future__",
      items: items.length > 0 ? [...new Set(items)] : ["*"],
      range: rangeOf(node),
    });
  }

  private visitIdentifier(node: Node): void {
    if (
      isFieldOfParent(node, "name") ||
      isFieldOfParent(node, "alias") ||
      isFieldOfParent(node, "attribute") ||
      isFieldOfParent(node, "key") ||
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
      container: this.sink.container,
    });
  }

  private visitBlock(body: Node | null, scope: ScopeKind): void {
    if (!body) return;
    this.scopes.push(scope);
    this.visit(body);
    this.scopes.pop();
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

  private currentScope(): ScopeKind {
    return this.scopes.at(-1) ?? "module";
  }

  private inFunction(): boolean {
    return this.currentScope() === "function";
  }

  private firstDottedSegment(node: Node): string {
    return this.text(node).split(".")[0] ?? "";
  }

  private addBoundNames(node: Node | null | undefined): void {
    if (!node) return;
    if (node.type === "identifier") {
      this.localNames.add(this.text(node));
      return;
    }
    if (node.type === "attribute" || node.type === "subscript" || node.type === "call") return;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) this.addBoundNames(child);
    }
  }

  private collectParameterNames(parameters: Node | null): void {
    if (!parameters) return;
    for (let i = 0; i < parameters.namedChildCount; i++) {
      const parameter = parameters.namedChild(i);
      if (!parameter) continue;
      for (const nameNode of this.parameterBindingNodes(parameter)) {
        this.localNames.add(this.text(nameNode));
      }
    }
  }

  private parameterBindingNodes(parameter: Node): Node[] {
    if (parameter.type === "identifier") return [parameter];
    if (parameter.type === "list_splat_pattern" || parameter.type === "dictionary_splat_pattern") {
      return this.childIdentifiers(parameter);
    }
    const nameNode = parameter.childForFieldName("name");
    if (nameNode && nameNode.type === "identifier") return [nameNode];
    if (parameter.type === "typed_parameter") {
      const first = parameter.namedChild(0);
      if (!first) return [];
      if (first.type === "identifier") return [first];
      if (first.type === "list_splat_pattern" || first.type === "dictionary_splat_pattern") {
        return this.childIdentifiers(first);
      }
    }
    return [];
  }

  private childIdentifiers(node: Node): Node[] {
    const result: Node[] = [];
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child?.type === "identifier") result.push(child);
    }
    return result;
  }

  private hasAsync(node: Node): boolean {
    for (let i = 0; i < node.childCount; i++) {
      if (node.child(i)?.type === "async") return true;
    }
    return false;
  }

  private docstring(body: Node | null): string | undefined {
    if (!body) return undefined;
    for (let i = 0; i < body.namedChildCount; i++) {
      const statement = body.namedChild(i);
      if (!statement) continue;
      if (statement.type === "comment") continue;
      if (statement.type !== "expression_statement") return undefined;
      const inner = statement.namedChild(0);
      if (!inner || inner.type !== "string") return undefined;
      return this.cleanDocstring(this.text(inner));
    }
    return undefined;
  }

  private cleanDocstring(raw: string): string | undefined {
    const withoutPrefix = raw.replace(/^[a-zA-Z]*/, "");
    const quoteMatch = /^("""|'''|"|')/.exec(withoutPrefix);
    if (!quoteMatch) return undefined;
    const quote = quoteMatch[1] ?? "";
    let content = withoutPrefix.slice(quote.length);
    if (content.endsWith(quote)) content = content.slice(0, -quote.length);
    const paragraph = content.split(/\r?\n\s*\r?\n/)[0] ?? "";
    const flat = paragraph.replace(/\s+/g, " ").trim();
    return flat ? firstLine(flat, 200) : undefined;
  }

  private addRef(name: string, kind: RefKind, node: Node, receiver = ""): void {
    this.refs.push({ name, kind, range: rangeOf(node), receiver, container: this.sink.container });
  }

  /** Declaration text up to the body, dropping the trailing `:`. */
  private signatureBeforeBody(node: Node): string {
    const body = node.childForFieldName("body");
    const raw = this.source.slice(node.startIndex, body ? body.startIndex : node.endIndex);
    return firstLine(raw.replace(/:\s*$/, ""));
  }
}
