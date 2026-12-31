import type { Node, Tree } from "web-tree-sitter";
import type { FileIndexData, LanguageExtractor, Ref, RefKind, SymbolKind } from "../types.js";
import { SymbolSink, childrenByType, docCommentAbove, firstLine, positionOf, rangeOf, textOf } from "../util.js";

// Members are reached through their object (`x.method()`), so a bare identifier that
// happens to share a member's name is not treated as a reference to it.
const NON_VALUE_KINDS = new Set<SymbolKind>(["method", "constructor", "property", "field", "variable"]);

const ALLOWED_MODIFIERS = new Set(["private", "protected", "public", "abstract", "final"]);

const COMMENT_TYPES = new Set(["comment", "line_comment", "block_comment", "multiline_comment", "doc_comment"]);

/** Same first-sentence normalization as util.docCommentAbove, for comments nested in a sibling node. */
function docSentence(raw: string): string | undefined {
  const text = raw
    .replace(/\/\*\*|\*\//g, "")
    .replace(/^\s*[*/#]+\s?/gm, "")
    .replace(/"""+|'''+/g, "")
    .trim();
  if (!text || /^(eslint-disable|@ts-|noinspection|region|prettier-ignore)/i.test(text)) return undefined;
  const first = text.split(/\n|(?<=[.!?。！？])\s/)[0]?.replace(/\s+/g, " ").trim();
  return first ? firstLine(first, 200) : undefined;
}

/**
 * Extracts declarations, references and imports from one Kotlin source file.
 * Mirrors the TypeScript extractor: a single tree walk plus filtering of value refs.
 */
class KotlinExtractor {
  private readonly sink = new SymbolSink();
  private readonly refs: Ref[] = [];
  private readonly imports: FileIndexData["imports"] = [];
  private readonly pendingValueRefs: Ref[] = [];
  private readonly importedLocals = new Set<string>();
  /** Names bound by parameters or function-local declarations somewhere in the file. */
  private readonly localNames = new Set<string>();
  /** > 0 inside a function body, initializer or lambda (bindings are not navigable declarations). */
  private localScopeDepth = 0;
  /** > 0 inside an object expression / enum entry body (members are not declarations of their own). */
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
    return { lang: "kotlin", package: this.packageName, symbols: this.sink.symbols, refs: this.refs, imports: this.imports };
  }

  /** Prefixes declaration containers and qualified names with the declared package. */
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
    switch (node.type) {
      case "package_header":
        this.visitPackage(node);
        return;
      case "import_header":
        this.visitImport(node);
        return;
      case "class_declaration":
        return this.visitClassDeclaration(node);
      case "object_declaration":
        return this.visitObjectDeclaration(node);
      case "companion_object":
        return this.visitCompanionObject(node);
      case "object_literal":
        return this.visitObjectLiteral(node);
      case "enum_entry":
        return this.visitEnumEntry(node);
      case "type_alias":
        return this.visitTypeAlias(node);
      case "function_declaration":
        return this.visitFunction(node);
      case "property_declaration":
        return this.visitProperty(node);
      case "secondary_constructor":
        return this.visitSecondaryConstructor(node);
      case "class_parameter":
        return this.visitClassParameter(node, false);
      case "parameter":
        return this.visitParameter(node);
      case "parameter_with_optional_type":
        return this.visitParameterWithOptionalType(node);
      case "lambda_parameters":
        return this.visitLambdaParameters(node);
      case "lambda_literal":
        return this.visitLambdaLiteral(node);
      case "function_body":
        this.localScopeDepth++;
        this.visitChildren(node);
        this.localScopeDepth--;
        return;
      case "anonymous_initializer":
        this.localScopeDepth++;
        this.visitChildren(node);
        this.localScopeDepth--;
        return;
      case "call_expression":
        return this.visitCall(node);
      case "navigation_expression":
        return this.visitNavigation(node);
      case "constructor_invocation":
        return this.visitConstructorInvocation(node);
      case "delegation_specifier":
        return this.visitDelegationSpecifier(node);
      case "constructor_delegation_call":
        return this.visitConstructorDelegationCall(node);
      case "annotation":
        return this.visitAnnotation(node);
      case "modifiers":
        return this.visitModifiers(node);
      case "user_type":
        this.visitUserType(node);
        return;
      case "type_identifier":
        this.visitTypeIdentifier(node);
        return;
      case "type_parameters":
        this.visitTypeParameters(node);
        return;
      case "type_parameter":
        this.visitTypeParameter(node);
        return;
      case "type_constraint":
        this.visitTypeConstraint(node);
        return;
      case "this_expression":
        // `this@Label` carries a label type_identifier, not a type reference.
        return;
      case "super_expression":
        this.visitChildren(node);
        return;
      case "simple_identifier":
        this.visitSimpleIdentifier(node);
        return;
      default:
        break;
    }
    this.visitChildren(node);
  }

  private visitPackage(node: Node): void {
    const identifier = childrenByType(node, "identifier")[0];
    if (identifier) this.packageName = this.text(identifier).trim();
  }

  private visitImport(node: Node): void {
    const identifier = childrenByType(node, "identifier")[0];
    if (!identifier) return;
    const full = this.text(identifier).trim();
    const wildcard = childrenByType(node, "wildcard_import")[0];
    const aliasNode = childrenByType(node, "import_alias")[0];
    let module = full;
    const items: string[] = [];
    if (wildcard) {
      items.push("*");
    } else {
      const dot = full.lastIndexOf(".");
      const imported = dot >= 0 ? full.slice(dot + 1) : full;
      module = dot >= 0 ? full.slice(0, dot) : "";
      if (imported) items.push(imported);
      let local = imported;
      if (aliasNode) {
        let alias: Node | undefined;
        for (let i = 0; i < aliasNode.childCount; i++) {
          const child = aliasNode.child(i);
          if (child?.type === "type_identifier") {
            alias = child;
            break;
          }
        }
        if (alias) local = this.text(alias).trim();
      }
      if (local) this.importedLocals.add(local);
    }
    // This grammar may attach a trailing comment to the import header; the import range
    // should stop at the last real token instead of swallowing that comment.
    let endNode: Node = node;
    for (let i = node.namedChildCount - 1; i >= 0; i--) {
      const child = node.namedChild(i);
      if (child && !COMMENT_TYPES.has(child.type)) {
        endNode = child;
        break;
      }
    }
    this.imports.push({
      module,
      items,
      range: { start: positionOf(node.startPosition), end: positionOf(endNode.endPosition) },
    });
  }

  private visitClassDeclaration(node: Node): void {
    const nameNode = this.directTypeIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    const body = this.directChildOfType(node, "class_body", "enum_class_body");
    const kind = this.classKind(node);
    const record = this.canRecord(node) && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    } else if (name && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.id === nameNode?.id) continue;
      if (child.type === "primary_constructor") {
        this.visitPrimaryConstructor(child, record);
        continue;
      }
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitPrimaryConstructor(node: Node, recordClass: boolean): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "class_parameter") this.visitClassParameter(child, recordClass);
      else this.visit(child);
    }
  }

  private visitClassParameter(node: Node, recordClass: boolean): void {
    const nameNode = this.directSimpleIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    if (name) this.localNames.add(name);
    const binding = childrenByType(node, "binding_pattern_kind")[0];
    const record = recordClass && binding !== undefined && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "property",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitObjectDeclaration(node: Node): void {
    const nameNode = this.directTypeIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    const body = this.directChildOfType(node, "class_body");
    const record = this.canRecord(node) && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "object",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    } else if (name && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitCompanionObject(node: Node): void {
    const nameNode = this.directTypeIdentifier(node);
    const name = nameNode ? this.text(nameNode) : "Companion";
    const body = this.directChildOfType(node, "class_body");
    const record = this.canRecord(node);
    if (record) {
      this.sink.open({
        name,
        kind: "object",
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitObjectLiteral(node: Node): void {
    // Members of an anonymous object are not declarations of their own, but their
    // bodies still contain calls and type references.
    this.anonymousDepth++;
    this.visitChildren(node);
    this.anonymousDepth--;
  }

  private visitEnumEntry(node: Node): void {
    const nameNode = this.directSimpleIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    const body = this.directChildOfType(node, "class_body");
    const record = this.canRecord(node) && name !== undefined;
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
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      if (body && child.id === body.id) {
        this.anonymousDepth++;
        this.visit(child);
        this.anonymousDepth--;
      } else {
        this.visit(child);
      }
    }
    if (record) this.sink.leave();
  }

  private visitTypeAlias(node: Node): void {
    const nameNode = this.directTypeIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    const record = this.canRecord(node) && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "type_alias",
        range: rangeOf(node),
        signature: firstLine(this.text(node)),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    } else if (name && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitFunction(node: Node): void {
    const nameNode = this.directSimpleIdentifier(node);
    const name = nameNode ? this.text(nameNode) : undefined;
    const body = this.directChildOfType(node, "function_body");
    const record = this.canRecord(node) && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: "function",
        hasBody: node.hasError ? undefined : !!body,
        range: rangeOf(node),
        signature: this.signatureBeforeBody(node, body),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    } else if (name && this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      this.localNames.add(name);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
    if (record) this.sink.leave();
  }

  private visitProperty(node: Node): void {
    const binding = childrenByType(node, "binding_pattern_kind")[0];
    const variableDecl = childrenByType(node, "variable_declaration")[0];
    const nameNode = variableDecl ? this.directSimpleIdentifier(variableDecl) : undefined;
    const name = nameNode ? this.text(nameNode) : undefined;
    const rawTokens = this.modifierInfo(node).raw;
    const isConstant = rawTokens.includes("const") || (binding !== undefined && this.text(binding).trim() === "val");
    const record = this.canRecord(node) && name !== undefined;
    if (record && name) {
      this.sink.open({
        name,
        kind: isConstant ? "constant" : "variable",
        range: rangeOf(node),
        signature: this.propertySignature(node, variableDecl),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    } else if (this.localScopeDepth > 0 && this.anonymousDepth === 0) {
      if (name) this.localNames.add(name);
      // Destructuring locals bind several names at once.
      for (const multi of childrenByType(node, "multi_variable_declaration")) {
        for (const declarator of childrenByType(multi, "variable_declaration")) {
          const bound = this.directSimpleIdentifier(declarator);
          if (bound) this.localNames.add(this.text(bound));
        }
      }
    }
    this.visitChildren(node);
    if (record) this.sink.leave();
  }

  private visitSecondaryConstructor(node: Node): void {
    const name = this.lastSegment(this.sink.container) ?? "constructor";
    const delegation = childrenByType(node, "constructor_delegation_call")[0];
    const body =
      childrenByType(node, "function_body")[0] ??
      (() => {
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i);
          if (child?.type === "{") return child;
        }
        return undefined;
      })();
    const endNode = delegation ?? body;
    const end = endNode ? endNode.startIndex : node.endIndex;
    const record = this.canRecord(node);
    if (record) {
      this.sink.open({
        name,
        kind: "constructor",
        range: rangeOf(node),
        signature: firstLine(this.source.slice(node.startIndex, end).replace(/:\s*$/, "").trim()),
        doc: this.doc(node),
        modifiers: this.modifiers(node),
      });
    }
    this.visitChildren(node);
    if (record) this.sink.leave();
  }

  private visitParameter(node: Node): void {
    const nameNode = this.directSimpleIdentifier(node);
    if (nameNode) this.localNames.add(this.text(nameNode));
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
  }

  private visitParameterWithOptionalType(node: Node): void {
    const nameNode = this.directSimpleIdentifier(node);
    if (nameNode) this.localNames.add(this.text(nameNode));
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.id === nameNode?.id) continue;
      this.visit(child);
    }
  }

  private visitLambdaParameters(node: Node): void {
    for (const declarator of childrenByType(node, "variable_declaration")) {
      const nameNode = this.directSimpleIdentifier(declarator);
      if (nameNode) this.localNames.add(this.text(nameNode));
    }
    this.visitChildren(node);
  }

  private visitLambdaLiteral(node: Node): void {
    this.localScopeDepth++;
    this.visitChildren(node);
    this.localScopeDepth--;
  }

  private visitCall(node: Node): void {
    const callee = node.namedChild(0) ?? null;
    let consumedCallee = false;
    if (callee?.type === "simple_identifier") {
      const name = this.text(callee);
      const kind: RefKind = this.looksLikeType(name) ? "new" : "call";
      this.addRef(name, kind, callee, "");
      consumedCallee = true;
    } else if (callee?.type === "navigation_expression") {
      this.visitNavigationCall(callee);
      consumedCallee = true;
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (consumedCallee && callee && child.id === callee.id) continue;
      this.visit(child);
    }
  }

  /** Handles a member call `receiver.name(...)`, emitting one ref and visiting the receiver. */
  private visitNavigationCall(nav: Node): void {
    const suffix = nav.namedChildCount > 0 ? nav.namedChild(nav.namedChildCount - 1) : null;
    if (suffix?.type === "navigation_suffix") {
      const nameNode = this.directSimpleIdentifier(suffix);
      const receiverNode = nav.namedChild(0) ?? null;
      if (nameNode) {
        const name = this.text(nameNode);
        const receiver = receiverNode ? firstLine(this.text(receiverNode), 80) : "";
        const kind: RefKind = this.looksLikeType(name) ? "new" : "call";
        this.addRef(name, kind, nameNode, receiver);
        if (receiverNode) this.visit(receiverNode);
        for (let i = 0; i < suffix.namedChildCount; i++) {
          const child = suffix.namedChild(i);
          if (!child || child.id === nameNode.id) continue;
          this.visit(child);
        }
        return;
      }
    }
    this.visitNavigation(nav);
  }

  /** Handles a non-call member access; the member name is not a standalone value reference. */
  private visitNavigation(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "navigation_suffix") {
        for (let j = 0; j < child.namedChildCount; j++) {
          const inner = child.namedChild(j);
          if (inner && inner.type !== "simple_identifier") this.visit(inner);
        }
      } else {
        this.visit(child);
      }
    }
  }

  private visitConstructorInvocation(node: Node): void {
    const typeNode = this.directChildOfType(node, "user_type");
    if (typeNode) {
      const info = this.userTypeInfo(typeNode);
      if (info) this.addRef(info.name, "new", info.nameNode, info.receiver);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || (typeNode && child.id === typeNode.id)) continue;
      this.visit(child);
    }
  }

  private visitDelegationSpecifier(node: Node): void {
    const invocation = childrenByType(node, "constructor_invocation")[0];
    if (invocation) {
      const typeNode = this.directChildOfType(invocation, "user_type");
      if (typeNode) {
        const info = this.userTypeInfo(typeNode);
        if (info) {
          this.addRef(info.name, "extends", info.nameNode, info.receiver);
          this.addRef(info.name, "new", info.nameNode, info.receiver);
        }
        for (let i = 0; i < typeNode.namedChildCount; i++) {
          const child = typeNode.namedChild(i);
          if (child?.type === "type_arguments") this.visit(child);
        }
        for (let i = 0; i < invocation.namedChildCount; i++) {
          const child = invocation.namedChild(i);
          if (!child || child.id === typeNode.id) continue;
          this.visit(child);
        }
      } else {
        this.visitChildren(invocation);
      }
      return;
    }
    const typeNode = this.directChildOfType(node, "user_type");
    if (typeNode) {
      const info = this.userTypeInfo(typeNode);
      if (info) this.addRef(info.name, "extends", info.nameNode, info.receiver);
      for (let i = 0; i < typeNode.namedChildCount; i++) {
        const child = typeNode.namedChild(i);
        if (child?.type === "type_arguments") this.visit(child);
      }
    }
  }

  private visitConstructorDelegationCall(node: Node): void {
    const token = childrenByType(node, "super", "this")[0];
    if (token) {
      const name = this.text(token);
      this.addRef(name, "call", token, name);
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child) this.visit(child);
    }
  }

  private visitAnnotation(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "constructor_invocation") {
        const typeNode = this.directChildOfType(child, "user_type");
        if (typeNode) this.addAnnotationName(typeNode);
        for (let j = 0; j < child.namedChildCount; j++) {
          const inner = child.namedChild(j);
          if (!inner || (typeNode && inner.id === typeNode.id)) continue;
          this.visit(inner);
        }
      } else if (child.type === "user_type") {
        this.addAnnotationName(child);
      } else if (child.type !== "use_site_target") {
        this.visit(child);
      }
    }
  }

  private addAnnotationName(typeNode: Node): void {
    let last: Node | undefined;
    for (let i = typeNode.childCount - 1; i >= 0; i--) {
      const child = typeNode.child(i);
      if (child?.type === "type_identifier") {
        last = child;
        break;
      }
    }
    if (!last) return;
    const name = this.text(last);
    if (name) this.addRef(name, "annotation", last);
  }

  private visitModifiers(node: Node): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child?.type === "annotation") this.visitAnnotation(child);
    }
  }

  private visitUserType(node: Node): void {
    const info = this.userTypeInfo(node);
    if (info) this.addRef(info.name, "type", info.nameNode, info.receiver);
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }

  private userTypeInfo(node: Node): { name: string; nameNode: Node; receiver: string } | undefined {
    let last: Node | undefined;
    let segments = 0;
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child?.type === "type_identifier") {
        segments++;
        last = child;
      }
    }
    if (!last) return undefined;
    const name = this.text(last);
    let receiver = "";
    if (segments > 1) {
      const prefix = this.source.slice(node.startIndex, last.startIndex).replace(/[.\s]+$/, "").trim();
      if (prefix) receiver = firstLine(prefix, 80);
    }
    return { name, nameNode: last, receiver };
  }

  private visitTypeIdentifier(node: Node): void {
    const parent = node.parent?.type;
    if (
      parent === "user_type" ||
      parent === "type_parameter" ||
      parent === "class_declaration" ||
      parent === "object_declaration" ||
      parent === "companion_object" ||
      parent === "type_alias" ||
      parent === "import_alias" ||
      parent === "this_expression" ||
      parent === "callable_reference" ||
      parent === "type_constraint"
    ) {
      return;
    }
    const name = this.text(node);
    if (name) this.addRef(name, "type", node);
  }

  private visitTypeParameters(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child) continue;
      if (child.type === "type_parameter") this.visitTypeParameter(child);
      else this.visit(child);
    }
  }

  private visitTypeParameter(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }

  private visitTypeConstraint(node: Node): void {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (!child || child.type === "type_identifier") continue;
      this.visit(child);
    }
  }

  private visitSimpleIdentifier(node: Node): void {
    const parent = node.parent;
    if (parent) {
      switch (parent.type) {
        case "variable_declaration":
        case "function_declaration":
        case "parameter":
        case "parameter_with_optional_type":
        case "class_parameter":
        case "enum_entry":
        case "navigation_suffix":
        case "call_expression":
        case "import_header":
        case "package_header":
        case "modifiers":
          return;
        case "value_argument":
          if (this.isNamedArgumentName(node)) return;
          break;
        default:
          break;
      }
    }
    this.pendingValueRefs.push({
      name: this.text(node),
      kind: "value",
      range: rangeOf(node),
      receiver: "",
      container: this.sink.container,
    });
  }

  private isNamedArgumentName(node: Node): boolean {
    const parent = node.parent;
    if (!parent || parent.type !== "value_argument") return false;
    if (parent.child(0)?.id !== node.id) return false;
    return parent.child(1)?.type === "=";
  }

  private visitChildren(node: Node, except?: Node | null): void {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child && child.id !== except?.id) this.visit(child);
    }
  }

  private canRecord(node: Node): boolean {
    if (this.localScopeDepth > 0 || this.anonymousDepth > 0) return false;
    const parent = node.parent?.type;
    return parent === "source_file" || parent === "class_body" || parent === "enum_class_body";
  }

  private classKind(node: Node): SymbolKind {
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child?.type === "interface") return "interface";
      if (child?.type === "enum") return "enum";
    }
    if (this.modifierInfo(node).raw.includes("annotation")) return "annotation";
    return "class";
  }

  private directTypeIdentifier(node: Node): Node | undefined {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child?.type === "type_identifier") return child;
    }
    return undefined;
  }

  private directSimpleIdentifier(node: Node): Node | undefined {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child?.type === "simple_identifier") return child;
    }
    return undefined;
  }

  private directChildOfType(node: Node, ...types: string[]): Node | undefined {
    for (let i = 0; i < node.namedChildCount; i++) {
      const child = node.namedChild(i);
      if (child && types.includes(child.type)) return child;
    }
    return undefined;
  }

  private text(node: Node): string {
    return textOf(this.source, node);
  }

  private lastSegment(qualified: string): string | undefined {
    if (!qualified) return undefined;
    const dot = qualified.lastIndexOf(".");
    return dot >= 0 ? qualified.slice(dot + 1) : qualified;
  }

  private addRef(name: string, kind: RefKind, node: Node, receiver = ""): void {
    this.refs.push({ name, kind, range: rangeOf(node), receiver, container: this.sink.container });
  }

  private doc(node: Node): string | undefined {
    const direct = docCommentAbove(node, this.source);
    if (direct) return direct;
    // This grammar can swallow a doc comment after the import list into the last
    // import header. Recover it when it sits directly above this declaration.
    const previous = node.previousNamedSibling;
    if (!previous) return undefined;
    let best: Node | undefined;
    const walk = (current: Node): void => {
      if (COMMENT_TYPES.has(current.type)) {
        if (current.endIndex <= node.startIndex && (!best || current.endIndex > best.endIndex)) best = current;
        return;
      }
      for (let i = 0; i < current.namedChildCount; i++) {
        const child = current.namedChild(i);
        if (child) walk(child);
      }
    };
    walk(previous);
    if (!best) return undefined;
    if (this.source.slice(best.endIndex, node.startIndex).trim() !== "") return undefined;
    return docSentence(this.text(best));
  }

  private modifierInfo(node: Node): { allowed: string[]; raw: string[] } {
    const allowed: string[] = [];
    const raw: string[] = [];
    const modifiersNode = childrenByType(node, "modifiers")[0];
    if (!modifiersNode) return { allowed, raw };
    const seen = new Set<string>();
    for (let i = 0; i < modifiersNode.childCount; i++) {
      const child = modifiersNode.child(i);
      if (!child || child.type === "annotation") continue;
      const token = this.text(child).trim();
      if (!token) continue;
      raw.push(token);
      const mapped = token === "const" ? "final" : token;
      if (ALLOWED_MODIFIERS.has(mapped) && !seen.has(mapped)) {
        seen.add(mapped);
        allowed.push(mapped);
      }
    }
    return { allowed, raw };
  }

  private modifiers(node: Node): string[] {
    return this.modifierInfo(node).allowed;
  }

  private looksLikeType(name: string): boolean {
    const first = name.charAt(0);
    return first >= "A" && first <= "Z";
  }

  private signatureBeforeBody(node: Node, body: Node | undefined): string {
    return firstLine(this.source.slice(node.startIndex, body ? body.startIndex : node.endIndex));
  }

  private propertySignature(node: Node, variableDecl: Node | undefined): string {
    if (variableDecl) return firstLine(this.source.slice(node.startIndex, variableDecl.endIndex));
    return firstLine(this.text(node));
  }
}

export const kotlinExtractor: LanguageExtractor = {
  lang: "kotlin",
  extensions: ["kt", "kts"],
  grammarFile: "tree-sitter-kotlin.wasm",
  extract: (tree: Tree, source: string) => new KotlinExtractor(source).run(tree),
};
