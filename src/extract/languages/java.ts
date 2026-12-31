import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Ref, RefKind, SymbolKind } from "../types.js";
import {
  SymbolSink,
  childrenByType,
  docCommentAbove,
  firstLine,
  isFieldOfParent,
  nameText,
  rangeOf,
  textOf,
} from "../util.js";

const TYPE_KINDS = new Map<string, SymbolKind>([
  ["class_declaration", "class"],
  ["interface_declaration", "interface"],
  ["enum_declaration", "enum"],
  ["annotation_type_declaration", "annotation"],
  ["record_declaration", "record"],
]);

const JAVA_MODIFIERS = new Set(["static", "abstract", "final", "public", "protected", "private"]);

// Members are reached through their object (`x.method()`), so a bare identifier that
// happens to share a member's name is not treated as a reference to it.
const NON_VALUE_KINDS = new Set<SymbolKind>(["method", "constructor", "property", "field", "variable"]);

const HERITAGE_TYPE_NODES = new Set(["type_identifier", "generic_type", "scoped_type_identifier", "annotated_type"]);
const LOCAL_SCOPES = new Set([
  "method_declaration", "constructor_declaration", "compact_constructor_declaration", "lambda_expression",
  "block", "constructor_body", "for_statement", "enhanced_for_statement", "catch_clause", "try_with_resources_statement",
]);

/**
 * Extracts declarations, references and imports from one Java source file.
 * Mirrors the TypeScript extractor: a single tree walk plus filtering of value refs.
 */
class JavaExtractor {
  private readonly sink = new SymbolSink();
  private readonly refs: Ref[] = [];
  private readonly imports: FileIndexData["imports"] = [];
  private readonly pendingValueRefs: Ref[] = [];
  private readonly importedLocals = new Set<string>();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  private readonly localNames = new Set<string>();
  private readonly scopes: Map<string, string>[] = [];
  /** > 0 inside a method/constructor/initializer body. */
  private functionDepth = 0;
  /** > 0 inside an anonymous class body (object creation or enum constant body). */
  private anonymousDepth = 0;
  private packageName = "";

  constructor(private readonly source: string) {}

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
    this.applyPackage();
    return { lang: "java", package: this.packageName, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }

  /** Java type names carry the package; map relative extraction containers to fully qualified ones. */
  private applyPackage(): void {
    if (!this.packageName) return;
    const prefix = this.packageName;
    for (const symbol of this.sink.symbols) {
      symbol.container = symbol.container ? `${prefix}.${symbol.container}` : prefix;
      symbol.qualifiedName = `${prefix}.${symbol.qualifiedName}`;
    }
    for (const ref of this.refs) {
      if (ref.container) ref.container = `${prefix}.${ref.container}`;
    }
  }

  private visit(node: Node): void {
    if (!LOCAL_SCOPES.has(node.type)) return this.visitNode(node);
    this.scopes.push(new Map());
    this.visitNode(node);
    this.scopes.pop();
  }

  private visitNode(node: Node): void {
    switch (node.type) {
      case "package_declaration":
        this.visitPackage(node);
        return;
      case "import_declaration":
        this.visitImport(node);
        return;
      case "class_declaration":
      case "interface_declaration":
      case "enum_declaration":
      case "annotation_type_declaration":
      case "record_declaration":
        return this.visitTypeDeclaration(node);
      case "field_declaration":
      case "constant_declaration":
        return this.visitField(node);
      case "method_declaration":
      case "annotation_type_element_declaration":
        return this.visitMethod(node);
      case "constructor_declaration":
      case "compact_constructor_declaration":
        return this.visitConstructor(node);
      case "enum_constant":
        return this.visitEnumConstant(node);
      case "method_invocation":
        return this.visitMethodInvocation(node);
      case "object_creation_expression":
        return this.visitObjectCreation(node);
      case "explicit_constructor_invocation":
        return this.visitExplicitConstructor(node);
      case "superclass":
        return this.visitHeritage(node, "extends");
      case "super_interfaces":
      case "extends_interfaces":
        return this.visitHeritage(node, node.type === "super_interfaces" ? "implements" : "extends");
      case "scoped_type_identifier":
        this.visitScopedType(node);
        return;
      case "type_identifier":
        this.visitTypeIdentifier(node);
        return;
      case "annotation":
      case "marker_annotation":
        this.visitAnnotation(node);
        return;
      case "modifiers":
        this.visitModifiers(node);
        return;
      case "field_access":
        this.visitFieldAccess(node);
        return;
      case "this":
      case "super":
        return;
      case "lambda_expression":
        return this.visitLambda(node);
      case "local_variable_declaration":
        return this.visitLocalVariableDeclaration(node);
      case "formal_parameter":
        return this.visitFormalParameter(node);
      case "spread_parameter":
        return this.visitSpreadParameter(node);
      case "catch_formal_parameter":
        return this.visitCatchParameter(node);
      case "enhanced_for_statement":
        return this.visitEnhancedFor(node);
      case "resource":
        return this.visitResource(node);
      case "instanceof_expression":
        return this.visitInstanceof(node);
      case "static_initializer": {
        this.functionDepth++;
        this.visitChildren(node);
        this.functionDepth--;
        return;
      }
      case "identifier":
        return this.visitIdentifier(node);
      default:
        break;
    }
    this.visitChildren(node);
  }

  private visitPackage(node: Node): void {
    const nameNode = childrenByType(node, "scoped_identifier", "identifier")[0];
    if (nameNode) this.packageName = this.text(nameNode).trim();
    const modifiers = childrenByType(node, "modifiers")[0];
    if (modifiers) this.visitModifiers(modifiers);
  }

  private visitImport(node: Node): void {
    const nameNode = childrenByType(node, "scoped_identifier", "identifier")[0];
    if (!nameNode) return;
    const full = this.text(nameNode).trim();
    const hasStar = childrenByType(node, "asterisk").length > 0;
    let module = full;
    const items: string[] = [];
    if (hasStar) {
      items.push("*");
    } else {
      const dot = full.lastIndexOf(".");
      const item = dot >= 0 ? full.slice(dot + 1) : full;
      module = dot >= 0 ? full.slice(0, dot) : "";
      if (item) {
        items.push(item);
        this.importedLocals.add(item);
      }
    }
    this.imports.push({ module, items, range: rangeOf(node) });
  }

  private visitTypeDeclaration(node: Node): void {
    const kind = TYPE_KINDS.get(node.type);
    if (!kind) return this.visitChildren(node);
    const name = nameText(node.childForFieldName("name"), this.source);
    if (!name) return this.visitChildren(node);
    const body = node.childForFieldName("body");
    const record = this.canRecord();
    if (record) {
      this.sink.open({
        name,
        kind,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    // Type parameters, record components and heritage clauses sit outside the body but belong to the type.
    this.visitChildren(node, body);
    if (body) this.visit(body);
    if (record) this.sink.leave();
  }

  private visitField(node: Node): void {
    const modifiers = this.modifiers(node);
    const doc = this.doc(node);
    // Annotations and the shared declared type are visited in the enclosing container.
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (modifiersNode) this.visitModifiers(modifiersNode);
    const typeNode = node.childForFieldName("type");
    if (typeNode) this.visit(typeNode);
    const declaredType = this.declaredType(typeNode);
    const declarators = childrenByType(node, "variable_declarator");
    if (declarators.length === 0) return;
    const signature = this.fieldSignature(node);
    for (const declarator of declarators) {
      const nameNode = declarator.childForFieldName("name");
      const name = nameText(nameNode, this.source);
      if (!name) {
        this.visitChildren(declarator, nameNode);
        continue;
      }
      const record = this.canRecord();
      if (record) {
        this.sink.open({
          name,
          kind: "field",
          range: rangeOf(declarators.length === 1 ? node : declarator),
          declaredType,
          signature,
          doc,
          modifiers,
        });
      }
      // The declarator name is the declaration itself; only its initializer/value is traversed.
      this.visitChildren(declarator, nameNode);
      if (record) this.sink.leave();
    }
  }

  private visitMethod(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const name = nameText(nameNode, this.source);
    const body = node.childForFieldName("body");
    const record = this.canRecord() && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "method",
        hasBody: node.hasError ? undefined : !!body,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    this.visitChildren(node, body);
    if (body) {
      this.functionDepth++;
      this.visit(body);
      this.functionDepth--;
    }
    if (record) this.sink.leave();
  }

  private visitConstructor(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const name = nameText(nameNode, this.source) ?? this.lastSegment(this.sink.container);
    const body = node.childForFieldName("body");
    const record = this.canRecord() && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "constructor",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    this.visitChildren(node, body);
    if (body) {
      this.functionDepth++;
      this.visit(body);
      this.functionDepth--;
    }
    if (record) this.sink.leave();
  }

  private visitEnumConstant(node: Node): void {
    const nameNode = node.childForFieldName("name");
    const name = nameText(nameNode, this.source);
    const body = childrenByType(node, "class_body")[0];
    const record = this.canRecord() && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "field",
        range: rangeOf(node),
        signature: name,
        doc: this.doc(node),
        modifiers: ["static", "final"],
      });
    }
    this.visitChildren(node, body);
    if (body) {
      // Enum constant bodies are anonymous class bodies: traverse calls/types but no symbols.
      this.anonymousDepth++;
      this.visit(body);
      this.anonymousDepth--;
    }
    if (record) this.sink.leave();
  }

  private visitMethodInvocation(node: Node): void {
    const object = node.childForFieldName("object");
    const nameNode = node.childForFieldName("name");
    const name = nameText(nameNode, this.source);
    if (name && nameNode) {
      const receiver = object ? firstLine(this.text(object), 80) : "";
      const local = object?.type === "identifier" ? this.scopes.findLast((scope) => scope.has(receiver)) : undefined;
      this.addRef(name, "call", nameNode, receiver, local?.get(receiver));
    }
    if (object) this.visit(object);
    const typeArguments = node.childForFieldName("type_arguments");
    if (typeArguments) this.visit(typeArguments);
    const args = node.childForFieldName("arguments");
    if (args) this.visit(args);
  }

  private visitObjectCreation(node: Node): void {
    const typeNode = node.childForFieldName("type");
    if (typeNode) {
      const info = this.typeInfo(typeNode);
      if (info) this.addRef(info.name, "new", info.nameNode, info.receiver);
      this.visitTypeArguments(typeNode);
    }
    const args = node.childForFieldName("arguments");
    if (args) this.visit(args);
    const body = childrenByType(node, "class_body")[0];
    if (body) {
      // Anonymous class members are not declarations of their own.
      this.anonymousDepth++;
      this.visit(body);
      this.anonymousDepth--;
    }
  }

  private visitExplicitConstructor(node: Node): void {
    const constructor = childrenByType(node, "super", "this")[0];
    if (constructor) {
      const name = this.text(constructor);
      this.addRef(name, "call", constructor, name);
    }
    const args = node.childForFieldName("arguments");
    if (args) this.visit(args);
  }

  private visitHeritage(node: Node, kind: RefKind): void {
    const typeNodes: Node[] = [];
    const collect = (current: Node): void => {
      for (let i = 0; i < current.namedChildCount; i++) {
        const child = current.namedChild(i);
        if (!child) continue;
        if (child.type === "type_list") collect(child);
        else if (HERITAGE_TYPE_NODES.has(child.type)) typeNodes.push(child);
      }
    };
    collect(node);
    for (const typeNode of typeNodes) {
      const info = this.typeInfo(typeNode);
      if (info) this.addRef(info.name, kind, info.nameNode, info.receiver);
      this.visitTypeArguments(typeNode);
    }
  }

  private visitScopedType(node: Node): void {
    const info = this.typeInfo(node);
    if (info) this.addRef(info.name, "type", info.nameNode, info.receiver);
    this.visitTypeArguments(node);
  }

  private visitTypeIdentifier(node: Node): void {
    const parent = node.parent;
    // The `type_parameter` name is the declaration itself; scoped names are emitted as one ref.
    if (parent?.type === "type_parameter" || parent?.type === "scoped_type_identifier") return;
    const name = this.text(node);
    if (!name || name === "var") return;
    this.addRef(name, "type", node);
  }

  /** Visits generic arguments inside a type expression without emitting refs for its qualifier names. */
  private visitTypeArguments(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "type_arguments") this.visit(child);
      else if (child.type === "generic_type" || child.type === "scoped_type_identifier" || child.type === "annotated_type") {
        this.visitTypeArguments(child);
      } else if (child.type === "annotation" || child.type === "marker_annotation") {
        this.visitAnnotation(child);
      }
    }
  }

  /** Last identifier node and textual qualifier of a type expression. */
  private typeInfo(node: Node): { name: string; nameNode: Node; receiver: string } | undefined {
    switch (node.type) {
      case "type_identifier": {
        const name = this.text(node);
        if (!name || name === "var") return undefined;
        return { name, nameNode: node, receiver: "" };
      }
      case "scoped_type_identifier": {
        let last: Node | undefined;
        for (let i = node.namedChildCount - 1; i >= 0; i--) {
          const child = node.namedChild(i);
          if (child?.type === "type_identifier") {
            last = child;
            break;
          }
        }
        if (!last) return undefined;
        const name = this.text(last);
        const prefix = this.source.slice(node.startIndex, last.startIndex).replace(/\.\s*$/, "").trim();
        return { name, nameNode: last, receiver: prefix ? firstLine(prefix, 80) : "" };
      }
      case "generic_type":
      case "annotated_type": {
        for (let i = 0; i < node.namedChildCount; i++) {
          const child = node.namedChild(i);
          if (!child) continue;
          if (child.type === "type_arguments" || child.type === "annotation" || child.type === "marker_annotation") continue;
          const info = this.typeInfo(child);
          if (info) return info;
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }

  private visitAnnotation(node: Node): void {
    const nameNode = node.childForFieldName("name");
    if (nameNode) {
      let simple = nameNode;
      while (simple.type === "scoped_identifier") {
        const inner = simple.childForFieldName("name");
        if (!inner) break;
        simple = inner;
      }
      const name = nameText(simple, this.source) ?? this.text(simple);
      if (name) this.addRef(name, "annotation", simple);
    }
    const args = node.childForFieldName("arguments");
    if (args) this.visit(args);
  }

  private visitModifiers(node: Node): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && (child.type === "annotation" || child.type === "marker_annotation")) this.visitAnnotation(child);
    }
  }

  private visitFieldAccess(node: Node): void {
    const object = node.childForFieldName("object");
    if (object) this.visit(object);
    // The accessed field name is a member, not a standalone value reference.
  }

  private visitLambda(node: Node): void {
    const parameters = node.childForFieldName("parameters");
    if (parameters) {
      if (parameters.type === "identifier") {
        this.bindLocal(this.text(parameters));
      } else if (parameters.type === "inferred_parameters") {
        for (let i = 0; i < parameters.namedChildCount; i++) {
          const child = parameters.namedChild(i);
          if (child?.type === "identifier") this.bindLocal(this.text(child));
        }
      } else {
        this.visit(parameters);
      }
    }
    const body = node.childForFieldName("body");
    if (body) {
      this.functionDepth++;
      this.visit(body);
      this.functionDepth--;
    }
  }

  private declaredType(node: Node | null): string | undefined {
    const type = node && this.typeInfo(node);
    return type && !type.receiver.endsWith("…") ? [type.receiver, type.name].filter(Boolean).join(".") : undefined;
  }

  private bindLocal(name: string, node?: Node): void {
    this.localNames.add(name);
    this.scopes.at(-1)?.set(name, node ? this.declaredType(node.childForFieldName("type")) ?? "" : "");
  }

  private visitLocalVariableDeclaration(node: Node): void {
    for (const declarator of childrenByType(node, "variable_declarator")) {
      const name = nameText(declarator.childForFieldName("name"), this.source);
      if (name) this.bindLocal(name, node);
    }
    this.visitChildren(node);
  }

  private visitFormalParameter(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) this.bindLocal(name, node);
    this.visitChildren(node);
  }

  private visitSpreadParameter(node: Node): void {
    const declarator = childrenByType(node, "variable_declarator")[0];
    const name = nameText(declarator?.childForFieldName("name"), this.source);
    if (name) this.bindLocal(name);
    this.visitChildren(node);
  }

  private visitCatchParameter(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) this.bindLocal(name);
    this.visitChildren(node);
  }

  private visitEnhancedFor(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) this.bindLocal(name, node);
    this.visitChildren(node);
  }

  private visitResource(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) this.bindLocal(name, node);
    this.visitChildren(node);
  }

  private visitInstanceof(node: Node): void {
    const name = nameText(node.childForFieldName("name"), this.source);
    if (name) this.localNames.add(name);
    this.visitChildren(node);
  }

  private visitIdentifier(node: Node): void {
    if (
      isFieldOfParent(node, "name") ||
      isFieldOfParent(node, "field") ||
      isFieldOfParent(node, "label") ||
      isFieldOfParent(node, "alias") ||
      (node.parent?.type === "element_value_pair" && isFieldOfParent(node, "key"))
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

  private visitChildren(node: Node, except?: Node | null): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }

  private canRecord(): boolean {
    return this.functionDepth === 0 && this.anonymousDepth === 0;
  }

  private text(node: Node): string {
    return textOf(this.source, node);
  }

  private lastSegment(qualified: string): string | undefined {
    if (!qualified) return undefined;
    const dot = qualified.lastIndexOf(".");
    return dot >= 0 ? qualified.slice(dot + 1) : qualified;
  }

  private addRef(name: string, kind: RefKind, node: Node, receiver = "", localReceiverType?: string): void {
    this.refs.push({ name, kind, range: rangeOf(node), receiver, container: this.sink.container, localReceiverType });
  }

  private doc(node: Node): string | undefined {
    return docCommentAbove(node, this.source);
  }

  private modifiers(node: Node): string[] {
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (!modifiersNode) return [];
    const result: string[] = [];
    for (let i = 0; i < modifiersNode.childCount; i++) {
      const child = modifiersNode.child(i);
      if (child && JAVA_MODIFIERS.has(child.type)) result.push(child.type);
    }
    return result;
  }

  /** Declaration text up to the body, i.e. modifiers + name + parameters / type. */
  private signatureBeforeBody(node: Node): string {
    const body = node.childForFieldName("body");
    return firstLine(this.source.slice(node.startIndex, body ? body.startIndex : node.endIndex));
  }

  private fieldSignature(node: Node): string {
    return firstLine(this.text(node).replace(/;\s*$/, "").trim());
  }
}

export const javaExtractor: LanguageExtractor = {
  lang: "java",
  extensions: ["java"],
  grammarFile: "tree-sitter-java.wasm",
  extract: (tree: Tree, source: string) => new JavaExtractor(source).run(tree),
};
