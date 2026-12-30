import type { IndexStore, RefRow, SymbolRow } from "../index/store.js";
import type { RefContext, Resolution } from "./resolve.js";

const TYPES = new Set(["class", "interface", "enum", "record", "annotation"]);
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

/** One lookup per referencing file and query. Never keep a type graph across index updates. */
export class JavaLookup {
  private readonly symbols = new Map<string, SymbolRow[]>();
  private readonly parents = new Map<number, SymbolRow[]>();

  constructor(private readonly store: IndexStore, private readonly context: (fileId: number) => RefContext) {}

  private named(name: string): SymbolRow[] {
    let rows = this.symbols.get(name);
    if (!rows) {
      rows = this.store.symbolsByQualifiedName(name);
      this.symbols.set(name, rows);
    }
    return rows;
  }

  /** Resolve at the declaration site. An explicit import shadows unrelated local names even when external. */
  private type(name: string, owner: SymbolRow): SymbolRow | undefined {
    const ctx = this.context(owner.fileId);
    const types = (qualified: string) => this.named(qualified).filter((s) => TYPES.has(s.kind) && this.context(s.fileId).lang === "java");
    const unique = (rows: SymbolRow[]) => rows.length === 1 ? rows[0] : undefined;
    const first = name.split(".")[0]!;
    if (name.includes(".") && /^[a-z]/.test(first)) return unique(types(name));
    const inner = types(`${owner.qualifiedName}.${name}`);
    if (inner.length) return unique(inner);
    const imports = ctx.imports.filter((i) => i.items.includes(first));
    if (imports.length) return unique(imports.flatMap((i) => types(`${i.module}.${name}`)));
    const local = types(ctx.package ? `${ctx.package}.${name}` : name);
    if (local.length) return unique(local);
    return unique(ctx.imports.filter((i) => i.items.includes("*")).flatMap((i) => types(`${i.module}.${name}`)));
  }

  private bases(owner: SymbolRow): SymbolRow[] {
    const cached = this.parents.get(owner.id);
    if (cached) return cached;
    const parents: SymbolRow[] = [];
    for (const ref of this.store.heritageOf(owner)) {
      const type = this.type([ref.receiver, ref.name].filter(Boolean).join("."), owner);
      if (type) parents.push(type);
    }
    this.parents.set(owner.id, parents);
    return parents;
  }

  /** Nearest declarations win. Bound work even on cyclic or malformed input. */
  private members(owner: SymbolRow, name: string, kind: "field" | "method", superOnly = false): SymbolRow[] {
    const visited = new Set<number>();
    let level = superOnly ? this.bases(owner).filter((type) => type.kind === "class") : [owner];
    while (level.length && visited.size < 64) {
      const next: SymbolRow[] = [];
      const found: SymbolRow[] = [];
      for (const type of level) {
        if (visited.has(type.id)) continue;
        if (visited.size >= 64) return [];
        visited.add(type.id);
        for (const s of this.named(`${type.qualifiedName}.${name}`)) {
          if (s.kind !== kind || s.fileId !== type.fileId) continue;
          if (owner.id !== type.id && s.modifiers.includes("private")) continue;
          found.push(s);
        }
        if (!found.length) next.push(...this.bases(type));
      }
      if (found.length) return found;
      level = next;
    }
    return [];
  }

  /** Empty means no defensible target. Undefined lets the caller show weak, untyped guesses. */
  resolve(ref: RefRow): Resolution[] | undefined {
    const ctx = this.context(ref.fileId);
    let scope = ref.container;
    let owner: SymbolRow | undefined;
    while (scope && scope !== ctx.package) {
      owner = this.named(scope).find((s) => s.fileId === ref.fileId && TYPES.has(s.kind));
      if (owner) break;
      scope = scope.slice(0, Math.max(0, scope.lastIndexOf(".")));
    }
    if (!owner) return [];
    if (ref.kind === "extends" || ref.kind === "implements") {
      const candidate = this.type([ref.receiver, ref.name].filter(Boolean).join("."), owner);
      return candidate ? [{ candidate, score: 12, confidence: "high" }] : [];
    }
    const receiver = ref.receiver.trim();
    let target = owner;
    let staticOnly = false;
    if (receiver && receiver !== "this" && receiver !== "super") {
      const fieldName = receiver.replace(/^this\s*\.\s*/, "");
      const local = receiver === fieldName && IDENTIFIER.test(receiver) ? this.store.javaTypeAt(ref) : undefined;
      const fields = local === undefined && IDENTIFIER.test(fieldName) ? this.members(owner, fieldName, "field") : [];
      let type: SymbolRow | undefined;
      if (local !== undefined) {
        if (!local) return undefined;
        type = this.type(local, owner);
      } else if (fields.length) {
        if (fields.length !== 1) return [];
        const field = fields[0]!;
        const declared = this.store.javaTypeAt(field);
        const declaringType = this.named(field.container).find((s) => s.fileId === field.fileId && TYPES.has(s.kind));
        if (!declared || !declaringType) return [];
        type = this.type(declared, declaringType);
      } else {
        const created = /^new\s+([\w$.]+)(?:<[^>]*>)?\s*\([^()]*\)$/.exec(receiver);
        if (created) type = this.type(created[1]!, owner);
        else if (/^(?:[\w$]+\.)*[A-Z][\w$]*$/.test(receiver)) {
          type = this.type(receiver, owner);
          staticOnly = true;
        } else return undefined;
      }
      // Missing dependency or ambiguous type: never substitute another repository by method name.
      if (!type) return [];
      target = type;
    }
    let methods = this.members(target, ref.name, "method", receiver === "super");
    if (staticOnly) methods = methods.filter((s) => s.modifiers.includes("static"));
    if (!receiver && !methods.length) {
      methods = ctx.imports.filter((i) => i.items.includes(ref.name) || i.items.includes("*"))
        .flatMap((i) => this.named(`${i.module}.${ref.name}`))
        .filter((s) => s.kind === "method" && s.modifiers.includes("static"));
    }
    return methods.map((candidate) => ({
      candidate,
      score: 12,
      confidence: methods.length > 1 ? "low" : candidate.container === target.qualifiedName ? "high" : "medium",
    }));
  }
}
