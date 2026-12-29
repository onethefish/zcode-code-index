import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { kotlinExtractor } from "../../src/extract/languages/kotlin.js";
import { ExtractRuntime } from "../../src/extract/runtime.js";
import type { FileIndexData, RefKind, SymbolKind } from "../../src/extract/types.js";

const sample = readFileSync(new URL("../fixtures/kotlin/Sample.kt", import.meta.url), "utf8");

function names(data: FileIndexData, kind?: SymbolKind): string[] {
  return data.symbols.filter((symbol) => kind === undefined || symbol.kind === kind).map((symbol) => symbol.qualifiedName);
}

function refsOfKind(data: FileIndexData, kind: RefKind) {
  return data.refs.filter((ref) => ref.kind === kind);
}

function callLabels(data: FileIndexData): string[] {
  return refsOfKind(data, "call").map((ref) => `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}`);
}

describe("kotlin extractor", () => {
  let runtime: ExtractRuntime;
  let data: FileIndexData;

  beforeAll(async () => {
    runtime = await ExtractRuntime.create();
    data = await runtime.indexSource(kotlinExtractor, sample);
  });

  it("declares metadata", () => {
    expect(kotlinExtractor.lang).toBe("kotlin");
    expect(kotlinExtractor.extensions).toEqual(["kt", "kts"]);
    expect(kotlinExtractor.grammarFile).toBe("tree-sitter-kotlin.wasm");
    expect(data.lang).toBe("kotlin");
    expect(data.package).toBe("com.example.shop");
  });

  it("records declarations with package and class containers", () => {
    expect(names(data, "class")).toEqual([
      "com.example.shop.OrderService",
      "com.example.shop.OrderService.Nested",
      "com.example.shop.Shape",
      "com.example.shop.Shape.Circle",
    ]);
    expect(names(data, "interface")).toEqual(["com.example.shop.OrderService.Handler"]);
    expect(names(data, "object")).toEqual([
      "com.example.shop.OrderService.Companion",
      "com.example.shop.OrderService.Registry",
      "com.example.shop.Singleton",
    ]);
    expect(names(data, "enum")).toEqual(["com.example.shop.Status"]);
    expect(names(data, "type_alias")).toEqual(["com.example.shop.TextHandler"]);
    expect(names(data, "function")).toEqual([
      "com.example.shop.OrderService.Companion.create",
      "com.example.shop.OrderService.process",
      "com.example.shop.OrderService.validate",
      "com.example.shop.OrderService.tag",
      "com.example.shop.OrderService.Nested.ping",
      "com.example.shop.OrderService.Handler.handle",
      "com.example.shop.Status.label",
      "com.example.shop.topLevel",
      "com.example.shop.baseHelper",
    ]);
    expect(names(data, "constructor")).toEqual([
      "com.example.shop.OrderService.OrderService",
      "com.example.shop.OrderService.OrderService",
    ]);
    expect(names(data, "property").sort()).toEqual(
      [
        "com.example.shop.OrderService.name",
        "com.example.shop.OrderService.maxItems",
        "com.example.shop.Status.code",
        "com.example.shop.Shape.Circle.radius",
      ].sort(),
    );
    expect(names(data, "constant").sort()).toEqual(
      [
        "com.example.shop.OrderService.Companion.DEFAULT_LIMIT",
        "com.example.shop.OrderService.Registry.instances",
        "com.example.shop.OrderService.repo",
        "com.example.shop.Singleton.value",
        "com.example.shop.globalLimit",
        "com.example.shop.GLOBAL_NAME",
      ].sort(),
    );
    expect(names(data, "variable").sort()).toEqual(["com.example.shop.OrderService.count", "com.example.shop.globalCount"]);
    expect(names(data, "field").sort()).toEqual(["com.example.shop.Status.NEW", "com.example.shop.Status.PAID"]);

    const service = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService")!;
    expect(service.container).toBe("com.example.shop");
    const companion = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService.Companion")!;
    expect(companion.container).toBe("com.example.shop.OrderService");
    expect(companion.kind).toBe("object");
    const label = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.Status.label")!;
    expect(label.container).toBe("com.example.shop.Status");

    const declared = data.symbols.map((symbol) => symbol.name);
    expect(declared).not.toContain("computed");
    expect(declared).not.toContain("local");
    expect(declared).not.toContain("plain");
    expect(declared).not.toContain("item");
    expect(declared).not.toContain("init");
  });

  it("keeps signatures, docs and modifiers", () => {
    const service = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService")!;
    expect(service.doc).toBe("Order service.");
    expect(service.signature).toBe(
      '@Deprecated("legacy") open class OrderService<T : BaseEntity>( val name: String, private var maxItems: Int, plain: Int ) : BaseService(Log), OrderHandler, Auditable',
    );
    expect(service.modifiers).toEqual([]);

    const process = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService.process")!;
    expect(process.signature).toBe("override fun process(orderId: String, vararg extra: String): List<T>");
    expect(process.doc).toBe("Processes an order.");
    expect(process.modifiers).toEqual([]);

    const validate = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService.validate")!;
    expect(validate.signature).toBe("abstract fun validate(orderId: String)");
    expect(validate.modifiers).toEqual(["abstract"]);

    const maxItems = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService.maxItems")!;
    expect(maxItems.signature).toBe("private var maxItems: Int");
    expect(maxItems.kind).toBe("property");
    expect(maxItems.modifiers).toEqual(["private"]);

    const limit = data.symbols.find((symbol) => symbol.name === "DEFAULT_LIMIT")!;
    expect(limit.signature).toBe("const val DEFAULT_LIMIT");
    expect(limit.modifiers).toEqual(["final"]);

    const constructors = data.symbols.filter((symbol) => symbol.kind === "constructor");
    expect(constructors.map((symbol) => symbol.signature)).toEqual(["constructor()", "constructor(name: String, max: Int)"]);

    const baseHelper = data.symbols.find((symbol) => symbol.name === "baseHelper")!;
    expect(baseHelper.container).toBe("com.example.shop");
    expect(baseHelper.signature).toBe("private fun baseHelper(order: Order): Int");
    expect(baseHelper.modifiers).toEqual(["private"]);
  });

  it("records call sites, constructor calls and heritage", () => {
    expect(callLabels(data)).toEqual([
      "mutableListOf",
      "require",
      "this.this",
      "super.super",
      "helper",
      "this.validate",
      "repo.find(orderId).orElse",
      "repo.find",
      "Log.info",
      "Strings.trim",
      "trim",
      "list.forEach",
      "transform",
      "items.map",
      "trim",
      "helper",
      "baseHelper",
    ]);
    expect(refsOfKind(data, "new").map((ref) => ref.name)).toEqual([
      "BaseService",
      "OrderService",
      "Repository",
      "Widget",
      "Inner",
      "Shape",
    ]);
    expect(refsOfKind(data, "new").find((ref) => ref.name === "Inner")?.receiver).toBe("Outer");
    expect(refsOfKind(data, "extends").map((ref) => ref.name)).toEqual([
      "BaseService",
      "OrderHandler",
      "Auditable",
      "Shape",
    ]);
  });

  it("records annotations, type references and filtered value refs", () => {
    expect(refsOfKind(data, "annotation").map((ref) => ref.name)).toEqual(["Deprecated"]);
    const types = refsOfKind(data, "type");
    expect(types.map((ref) => ref.name)).toEqual(
      expect.arrayContaining(["BaseEntity", "String", "Int", "OrderService", "MutableList", "Repository", "T", "List", "Order", "Double"]),
    );
    const process = types.find((ref) => ref.name === "List")!;
    expect(process.container).toBe("com.example.shop.OrderService.process");
    expect(types.some((ref) => ref.name === "vararg")).toBe(false);

    // `Log` and `Strings` are imported; `repo` is a declared property. Locals are filtered out.
    expect(refsOfKind(data, "value").map((ref) => ref.name)).toEqual(["Log", "repo", "Log", "Strings"]);
  });

  it("records normal, wildcard, alias and member imports", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["com.example.util", ["Strings"]],
      ["com.example.util", ["*"]],
      ["com.example.util", ["Logger"]],
      ["com.example.util.Text", ["trim"]],
    ]);
    // The trailing doc comment must not be swallowed into the final import's range.
    expect(data.imports[3]?.range).toEqual({
      start: { line: 6, column: 1 },
      end: { line: 6, column: 34 },
    });
  });

  it("handles qualified user types and annotations", async () => {
    const inline = await runtime.indexSource(
      kotlinExtractor,
      `package p.q
import java.util.Map
class C(val entry: java.util.Map.Entry<String, Int>) {
  @Deprecated("x")
  fun f() {
    val local = 1
  }
}
`,
    );
    expect(inline.package).toBe("p.q");
    const entryType = inline.refs.find((ref) => ref.kind === "type" && ref.name === "Entry")!;
    expect(entryType.receiver).toBe("java.util.Map");
    expect(inline.refs.find((ref) => ref.kind === "annotation")?.name).toBe("Deprecated");
    expect(inline.refs.filter((ref) => ref.kind === "value").map((ref) => ref.name)).toEqual([]);
  });

  it("survives broken input", async () => {
    const broken = await runtime.indexSource(kotlinExtractor, "class {{{ fun( \n import ;;; \n @@@");
    expect(broken.lang).toBe("kotlin");
    expect(broken.symbols.length).toBeLessThan(3);
  });
});
