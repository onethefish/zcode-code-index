import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Ref, RefKind, SymbolDef, SymbolKind } from "../types.js";
import { descendantsByType, docCommentAbove, firstLine, isFieldOfParent, rangeOf, textOf, unquote } from "../util.js";

interface EmbeddedTarget {
  name: string;
  node: Node;
  receiver: string;
  typeArguments?: Node | null;
}

export const goExtractor: LanguageExtractor = {
  lang: "go",
  extensions: ["go"],
  grammarFile: "tree-sitter-go.wasm",
  extract: (tree: Tree, source: string) => new GoExtractor(source).run(tree),
};

/**
 * SymbolSink for Go: top-level symbols live in the package container, while
 * top-level references report no container. Methods open a container named
 * after their receiver type (`index.Store`).
 */
class GoSymbolSink {
  readonly symbols: SymbolDef[] = [];
  private readonly containers: string[] = [];

  constructor(private readonly base: string) {}

  get container(): string {
    return this.containers.at(-1) ?? this.base;
  }

  get refContainer(): string {
    return this.containers.at(-1) ?? "";
  }

  add(def: Omit<SymbolDef, "container" | "qualifiedName">, container = this.container): SymbolDef {
    const full: SymbolDef = {
      ...def,
      container,
      qualifiedName: container ? `${container}.${def.name}` : def.name,
    };
    this.symbols.push(full);
    return full;
  }

  open(def: Omit<SymbolDef, "container" | "qualifiedName">, container = this.container): SymbolDef {
    const full = this.add(def, container);
    this.containers.push(full.qualifiedName);
    return full;
  }

  enter(qualifiedName: string): void {
    this.containers.push(qualifiedName);
  }

  leave(): void {
    this.containers.pop();
  }
}

class GoExtractor {
  private readonly refs: Ref[] = [];
  private readonly imports: FileIndexData["imports"] = [];
  private readonly pendingValueRefs: Ref[] = [];
  private readonly importedLocals = new Set<string>();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  private readonly localNames = new Set<string>();
  private pkg = "";
  private sink = new GoSymbolSink("");
  /** > 0 inside a function or function literal body. */
  private functionDepth = 0;

  constructor(private readonly source: string) {}

  run(tree: Tree): FileIndexData {
    this.pkg = this.packageName(tree.rootNode);
    this.sink = new GoSymbolSink(this.pkg);
    this.visit(tree.rootNode);
    // A bare identifier is only worth a `value` ref when this file declares or
    // imports that name; everything else is a local, builtin, or builtin global.
    const candidates = new Set(this.importedLocals);
    for (const symbol of this.sink.symbols) candidates.add(symbol.name);
    for (const ref of this.pendingValueRefs) {
      // A name that some function binds locally would match its own local, not the declaration.
      if (candidates.has(ref.name) && !this.localNames.has(ref.name)) this.refs.push(ref);
    }
    return { lang: "go", package: this.pkg, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }

  private visit(node: Node): void {
    switch (node.type) {
      case "package_clause":
      case "comment":
        return;
      case "import_declaration":
        return this.visitImport(node);
      case "type_declaration":
        return this.visitTypeDeclaration(node);
      case "function_declaration":
        return this.visitFunction(node);
      case "method_declaration":
        return this.visitMethod(node);
      case "const_declaration":
      case "var_declaration":
        return this.visitValueDeclaration(node);
      case "interface_type":
        return this.visitInterface(node);
      case "field_declaration":
        return this.visitField(node);
      case "qualified_type":
        return this.visitQualifiedType(node);
      case "type_identifier":
        return this.visitTypeIdentifier(node);
      case "call_expression":
        return this.visitCall(node);
      case "keyed_element":
        return this.visitKeyedElement(node);
      case "short_var_declaration":
        return this.visitShortVar(node);
      case "range_clause":
        return this.visitRangeClause(node);
      case "func_literal":
        return this.visitFuncLiteral(node);
      case "identifier":
        return this.visitIdentifier(node);
      default:
        break;
    }
    this.visitChildren(node);
  }

  private packageName(root: Node): string {
    for (let i = 0; i < root.namedChildCount; i++) {
      const child = root.namedChild(i);
      if (child?.type === "package_clause") {
        const nameNode = child.namedChild(0);
        if (nameNode) return this.text(nameNode);
      }
    }
    return "";
  }

  private visitImport(node: Node): void {
    for (const spec of descendantsByType(node, "import_spec")) {
      const pathNode = spec.childForFieldName("path");
      if (!pathNode) continue;
      const module = unquote(this.text(pathNode));
      if (!module) continue;
      const nameNode = spec.childForFieldName("name");
      if (nameNode) {
        const local = this.text(nameNode);
        if (local !== "_" && local !== ".") this.importedLocals.add(local);
      } else {
        const last = module.split("/").at(-1);
        if (last) this.importedLocals.add(last);
      }
      this.imports.push({ module, items: ["*"], range: rangeOf(spec) });
    }
  }

  private visitTypeDeclaration(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "type_spec" || child.type === "type_alias") {
        this.visitTypeSpec(child, node);
      }
    }
  }

  private visitTypeSpec(spec: Node, declaration: Node): void {
    const nameNode = spec.childForFieldName("name");
    const typeNode = spec.childForFieldName("type");
    const name = nameNode ? this.text(nameNode) : undefined;
    let kind: SymbolKind;
    if (spec.type === "type_alias") kind = "type_alias";
    else if (typeNode?.type === "struct_type") kind = "struct";
    else if (typeNode?.type === "interface_type") kind = "interface";
    else kind = "type";
    let opened = false;
    if (name && this.functionDepth === 0) {
      const symbol = this.sink.add({
        name,
        kind,
        range: rangeOf(spec),
        signature: firstLine(this.text(spec)),
        doc: this.docForSpec(spec, declaration),
        modifiers: [],
      });
      this.sink.enter(symbol.qualifiedName);
      opened = true;
    }
    const typeParameters = spec.childForFieldName("type_parameters");
    if (typeParameters) this.visit(typeParameters);
    if (typeNode) this.visit(typeNode);
    if (opened) this.sink.leave();
  }

  private visitFunction(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const name = nameNode ? this.text(nameNode) : undefined;
    let opened = false;
    if (name && this.functionDepth === 0) {
      this.sink.open({
        name,
        kind: "function",
        hasBody: node.hasError ? undefined : !!body,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: docCommentAbove(node, this.source),
        modifiers: [],
      });
      opened = true;
    }
    this.collectSignatureLocals(node);
    this.visitChildren(node, body);
    if (body) this.visitFunctionBody(body);
    if (opened) this.sink.leave();
  }

  private visitMethod(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const body = node.childForFieldName("body");
    const receiver = node.childForFieldName("receiver");
    const name = nameNode ? this.text(nameNode) : undefined;
    let opened = false;
    if (name && this.functionDepth === 0) {
      const receiverType = this.receiverTypeName(receiver);
      const container = receiverType ? (this.pkg ? `${this.pkg}.${receiverType}` : receiverType) : this.pkg;
      this.sink.open(
        {
          name,
          kind: "method",
          hasBody: node.hasError ? undefined : !!body,
          range: rangeOf(node),
          signature: this.signatureBeforeBody(node),
          doc: docCommentAbove(node, this.source),
          modifiers: [],
        },
        container,
      );
      opened = true;
    }
    this.collectSignatureLocals(node);
    this.visitChildren(node, body);
    if (body) this.visitFunctionBody(body);
    if (opened) this.sink.leave();
  }

  private visitValueDeclaration(node: Node): void {
    const isConst = node.type === "const_declaration";
    for (let i = 0; i < node.namedChildCount; i++) {
      const spec = node.namedChild(i);
      if (!spec || (spec.type !== "const_spec" && spec.type !== "var_spec")) continue;
      const nameNodes = this.fieldNodes(spec, "name").filter((nameNode) => nameNode.type === "identifier");
      if (this.functionDepth === 0) {
        for (const nameNode of nameNodes) {
          this.sink.add({
            name: this.text(nameNode),
            kind: isConst ? "constant" : "variable",
            range: rangeOf(spec),
            signature: firstLine(this.text(spec)),
            doc: this.docForSpec(spec, node),
            modifiers: isConst ? ["final"] : [],
          });
        }
      } else {
        for (const nameNode of nameNodes) this.localNames.add(this.text(nameNode));
      }
      this.visitChildren(spec);
    }
  }

  private visitInterface(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const member = node.namedChild(i);
      if (!member) continue;
      if (member.type === "constraint_elem" || member.type === "type_elem") {
        this.visitInterfaceElement(member);
      } else {
        this.visit(member);
      }
    }
  }

  private visitInterfaceElement(node: Node): void {
    const children = this.namedChildrenOf(node);
    if (children.length === 1) {
      const child = children[0];
      if (child) {
        const target = this.embeddedTarget(child);
        if (target) {
          this.addRef(target.name, "implements", target.node, target.receiver);
          if (target.typeArguments) this.visit(target.typeArguments);
          return;
        }
      }
    }
    for (const child of children) this.visit(child);
  }

  private visitField(node: Node): void {
    const nameNodes = this.fieldNodes(node, "name");
    const typeNode = node.childForFieldName("type") ?? (nameNodes.length === 0 ? node.namedChild(0) : undefined);
    if (nameNodes.length === 0) {
      if (typeNode) {
        const target = this.embeddedTarget(typeNode);
        if (target) {
          this.addRef(target.name, "extends", target.node, target.receiver);
          if (target.typeArguments) this.visit(target.typeArguments);
          return;
        }
        this.visit(typeNode);
      }
      return;
    }
    if (typeNode) this.visit(typeNode);
  }

  private embeddedTarget(node: Node | null | undefined): EmbeddedTarget | undefined {
    let current: Node | null | undefined = node;
    let typeArguments: Node | null | undefined;
    while (current) {
      switch (current.type) {
        case "type_identifier":
        case "identifier":
        case "field_identifier":
          return { name: this.text(current), node: current, receiver: "", typeArguments };
        case "qualified_type": {
          const nameNode = current.childForFieldName("name");
          const packageNode = current.childForFieldName("package");
          if (!nameNode) return undefined;
          return {
            name: this.text(nameNode),
            node: nameNode,
            receiver: packageNode ? firstLine(this.text(packageNode), 80) : "",
            typeArguments,
          };
        }
        case "generic_type":
          typeArguments = current.childForFieldName("type_arguments");
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        case "pointer_type":
        case "parenthesized_type":
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        default:
          return undefined;
      }
    }
    return undefined;
  }

  private visitQualifiedType(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const packageNode = node.childForFieldName("package");
    if (nameNode) {
      this.addRef(this.text(nameNode), "type", nameNode, packageNode ? firstLine(this.text(packageNode), 80) : "");
    }
  }

  private visitTypeIdentifier(node: Node): void {
    const parent = node.parent;
    if (
      parent &&
      isFieldOfParent(node, "name") &&
      (parent.type === "type_spec" || parent.type === "type_alias" || parent.type === "type_parameter")
    ) {
      return;
    }
    this.addRef(this.text(node), "type", node);
  }

  private visitCall(node: Node): void {
    const callee = node.childForFieldName("function");
    if (callee) this.visitCallee(callee);
    const argumentsNode = node.childForFieldName("arguments");
    if (argumentsNode) this.visit(argumentsNode);
  }

  private visitCallee(callee: Node): void {
    if (callee.type === "identifier") {
      this.addRef(this.text(callee), "call", callee);
      return;
    }
    if (callee.type === "selector_expression") {
      const field = callee.childForFieldName("field");
      const operand = callee.childForFieldName("operand");
      if (field) {
        const receiver = operand ? firstLine(this.text(operand), 80) : "";
        this.addRef(this.text(field), "call", field, receiver);
      }
      if (operand) this.visit(operand);
      return;
    }
    this.visit(callee);
  }

  private visitKeyedElement(node: Node): void {
    const isMap = this.isMapLiteral(node);
    let skippedKey = false;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (!isMap && !skippedKey) {
        skippedKey = true;
        continue;
      }
      this.visit(child);
    }
  }

  private isMapLiteral(node: Node): boolean {
    const literal = node.parent;
    const composite = literal?.parent;
    return composite?.childForFieldName("type")?.type === "map_type";
  }

  private visitShortVar(node: Node): void {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    if (left) this.addLocalIdentifiers(left);
    if (right) this.visit(right);
  }

  private visitRangeClause(node: Node): void {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    const definition = this.hasToken(node, ":=");
    if (left) {
      if (definition) this.addLocalIdentifiers(left);
      else this.visit(left);
    }
    if (right) this.visit(right);
  }

  private visitFuncLiteral(node: Node): void {
    const body = node.childForFieldName("body");
    this.collectSignatureLocals(node);
    this.visitChildren(node, body);
    if (body) this.visitFunctionBody(body);
  }

  private visitIdentifier(node: Node): void {
    if (isFieldOfParent(node, "name") || isFieldOfParent(node, "alias") || isFieldOfParent(node, "label")) return;
    const name = this.text(node);
    if (name === "_") return;
    this.pendingValueRefs.push({
      name,
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.refContainer,
    });
  }

  private visitChildren(node: Node, except?: Node | null): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }

  private visitFunctionBody(body: Node): void {
    this.functionDepth++;
    this.visit(body);
    this.functionDepth--;
  }

  private text(node: Node): string {
    return textOf(this.source, node);
  }

  private namedChildrenOf(node: Node): Node[] {
    const result: Node[] = [];
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) result.push(child);
    }
    return result;
  }

  private fieldNodes(node: Node, field: string): Node[] {
    const result: Node[] = [];
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && child.isNamed && node.fieldNameForChild(i) === field) result.push(child);
    }
    return result;
  }

  private addLocalIdentifiers(node: Node): void {
    if (node.type === "identifier") {
      const name = this.text(node);
      if (name !== "_") this.localNames.add(name);
      return;
    }
    if (node.type === "selector_expression" || node.type === "index_expression") return;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) this.addLocalIdentifiers(child);
    }
  }

  private collectSignatureLocals(node: Node): void {
    for (const field of ["type_parameters", "parameters", "result", "receiver"]) {
      const list = node.childForFieldName(field);
      if (list) this.addParameterLocals(list);
    }
  }

  private addParameterLocals(node: Node): void {
    if (node.type === "parameter_declaration" || node.type === "variadic_parameter_declaration") {
      for (const nameNode of this.fieldNodes(node, "name")) {
        if (nameNode.type === "identifier") this.localNames.add(this.text(nameNode));
      }
      return;
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) this.addParameterLocals(child);
    }
  }

  private receiverTypeName(receiver: Node | null): string | undefined {
    if (!receiver) return undefined;
    let parameter: Node | null = null;
    for (let i = 0; i < receiver.namedChildCount; i++) {
      const child = receiver.namedChild(i);
      if (child && (child.type === "parameter_declaration" || child.type === "variadic_parameter_declaration")) {
        parameter = child;
        break;
      }
    }
    parameter ??= receiver.namedChild(0);
    if (!parameter) return undefined;
    const typeNode =
      parameter.childForFieldName("type") ??
      (parameter.namedChildCount > 0 ? parameter.namedChild(parameter.namedChildCount - 1) : null);
    return this.typeNameOf(typeNode);
  }

  private typeNameOf(node: Node | null | undefined): string | undefined {
    let current: Node | null | undefined = node;
    while (current) {
      switch (current.type) {
        case "type_identifier":
        case "identifier":
        case "field_identifier":
          return this.text(current);
        case "qualified_type": {
          const nameNode = current.childForFieldName("name");
          return nameNode ? this.text(nameNode) : undefined;
        }
        case "generic_type":
        case "pointer_type":
        case "parenthesized_type":
          current = current.childForFieldName("type") ?? current.namedChild(0);
          continue;
        default:
          current = current.namedChild(0);
          continue;
      }
    }
    return undefined;
  }

  private hasToken(node: Node, token: string): boolean {
    for (let i = 0; i < node.childCount; i++) {
      if (node.child(i)?.type === token) return true;
    }
    return false;
  }

  private docForSpec(spec: Node, declaration: Node): string | undefined {
    const own = docCommentAbove(spec, this.source);
    if (own) return own;
    if (spec.previousNamedSibling) return undefined;
    return docCommentAbove(declaration, this.source);
  }

  private addRef(name: string, kind: RefKind, node: Node, receiver = ""): void {
    this.refs.push({ name, kind, range: rangeOf(node), receiver, container: this.sink.refContainer });
  }

  /** Declaration text up to the body; declarations without a body use their whole text. */
  private signatureBeforeBody(node: Node): string {
    const body = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body ? body.startIndex : node.endIndex));
  }
}
