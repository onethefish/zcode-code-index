import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { javaExtractor } from "../../src/extract/languages/java.js";
import { ExtractRuntime } from "../../src/extract/runtime.js";
import type { FileIndexData, RefKind, SymbolKind } from "../../src/extract/types.js";

const sample = readFileSync(new URL("../fixtures/java/Sample.java", import.meta.url), "utf8");

function names(data: FileIndexData, kind?: SymbolKind): string[] {
  return data.symbols.filter((symbol) => kind === undefined || symbol.kind === kind).map((symbol) => symbol.qualifiedName);
}

function refsOfKind(data: FileIndexData, kind: RefKind) {
  return data.refs.filter((ref) => ref.kind === kind);
}

function callLabels(data: FileIndexData): string[] {
  return refsOfKind(data, "call").map((ref) => `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}`);
}

describe("java extractor", () => {
  let runtime: ExtractRuntime;
  let data: FileIndexData;

  beforeAll(async () => {
    runtime = await ExtractRuntime.create();
    data = await runtime.indexSource(javaExtractor, sample);
  });

  it("declares metadata", () => {
    expect(javaExtractor.lang).toBe("java");
    expect(javaExtractor.extensions).toEqual(["java"]);
    expect(javaExtractor.grammarFile).toBe("tree-sitter-java.wasm");
    expect(data.lang).toBe("java");
    expect(data.package).toBe("com.example.shop");
  });

  it("records declaration-level symbols with package-qualified containers", () => {
    expect(names(data, "class")).toEqual([
      "com.example.shop.OrderService",
      "com.example.shop.OrderService.Item",
    ]);
    expect(names(data, "interface")).toEqual([
      "com.example.shop.OrderService.OrderHandler",
      "com.example.shop.Callback",
    ]);
    expect(names(data, "enum")).toEqual(["com.example.shop.OrderService.Status"]);
    expect(names(data, "annotation")).toEqual([
      "com.example.shop.OrderService.Audited",
      "com.example.shop.Marker",
    ]);
    expect(names(data, "record")).toEqual([
      "com.example.shop.OrderService.Summary",
      "com.example.shop.Point",
    ]);
    expect(names(data, "method")).toEqual([
      "com.example.shop.OrderService.process",
      "com.example.shop.OrderService.validate",
      "com.example.shop.OrderService.Item.getQuantity",
      "com.example.shop.OrderService.OrderHandler.handle",
      "com.example.shop.OrderService.Audited.value",
      "com.example.shop.Callback.onDone",
      "com.example.shop.Callback.noop",
      "com.example.shop.Marker.value",
    ]);
    expect(names(data, "constructor")).toEqual([
      "com.example.shop.OrderService.OrderService",
      "com.example.shop.OrderService.Item.Item",
      "com.example.shop.OrderService.Status.Status",
      "com.example.shop.OrderService.Status.Status",
      "com.example.shop.OrderService.Summary.Summary",
    ]);
    expect(names(data, "field").sort()).toEqual(
      [
        "com.example.shop.OrderService.MAX_ITEMS",
        "com.example.shop.OrderService.tags",
        "com.example.shop.OrderService.entry",
        "com.example.shop.OrderService.repository",
        "com.example.shop.OrderService.Item.quantity",
        "com.example.shop.OrderService.Status.NEW",
        "com.example.shop.OrderService.Status.PAID",
        "com.example.shop.Callback.LIMIT",
      ].sort(),
    );

    const service = data.symbols.find((symbol) => symbol.name === "OrderService")!;
    expect(service.container).toBe("com.example.shop");
    expect(service.qualifiedName).toBe("com.example.shop.OrderService");
    const process = data.symbols.find((symbol) => symbol.name === "process")!;
    expect(process.container).toBe("com.example.shop.OrderService");
    const item = data.symbols.find((symbol) => symbol.qualifiedName === "com.example.shop.OrderService.Item")!;
    expect(item.container).toBe("com.example.shop.OrderService");
    const newStatus = data.symbols.find((symbol) => symbol.name === "NEW")!;
    expect(newStatus.container).toBe("com.example.shop.OrderService.Status");
    expect(newStatus.kind).toBe("field");
    expect(newStatus.modifiers).toEqual(["static", "final"]);

    // Parameters, local variables, lambda parameters and anonymous bodies are not symbols.
    const declared = data.symbols.map((symbol) => symbol.name);
    expect(declared).not.toContain("local");
    expect(declared).not.toContain("label");
    expect(declared).not.toContain("latest");
    expect(declared).not.toContain("orderId");
    expect(declared).not.toContain("item");
  });

  it("keeps signatures, docs, ranges and modifiers", () => {
    const service = data.symbols.find((symbol) => symbol.name === "OrderService")!;
    expect(service.signature).toBe(
      '@Deprecated(since = "1.0") public abstract class OrderService<T extends BaseEntity> extends BaseService implements OrderHandler, Auditable',
    );
    expect(service.doc).toBe("Order service.");
    expect([...service.modifiers].sort()).toEqual(["abstract", "public"]);
    expect(service.range.start.line).toBe(12);

    const process = data.symbols.find((symbol) => symbol.name === "process")!;
    expect(process.signature).toBe(
      "public List<T> process(@NonNull String orderId, T... extra) throws IOException",
    );
    expect(process.doc).toBe("Processes an order.");
    expect(process.modifiers).toEqual(["public"]);

    const validate = data.symbols.find((symbol) => symbol.name === "validate")!;
    expect(validate.signature).toBe("protected abstract void validate(String orderId);");
    expect([...validate.modifiers].sort()).toEqual(["abstract", "protected"]);

    const maxItems = data.symbols.find((symbol) => symbol.name === "MAX_ITEMS")!;
    expect(maxItems.signature).toBe("private static final int MAX_ITEMS = 100");
    expect(maxItems.modifiers).toEqual(["private", "static", "final"]);

    const compact = data.symbols.find(
      (symbol) => symbol.name === "Summary" && symbol.kind === "constructor",
    )!;
    expect(compact.signature).toBe("public Summary");
  });

  it("records call sites with textual receivers", () => {
    expect(callLabels(data)).toEqual([
      "super.super",
      "helper",
      "this.validate",
      "repository.find(orderId).orElse",
      "repository.find",
      "trim",
      "cache.get",
      "super.toString",
      "List.of",
      "Status.valueOf",
      "Log.info",
      "publish",
      "items.stream().map(item -> transform(item)).toList",
      "items.stream().map",
      "items.stream",
      "transform",
      "helper",
    ]);
    expect(refsOfKind(data, "new").map((ref) => ref.name)).toEqual([
      "ArrayList",
      "AuditEvent",
      "IllegalArgumentException",
    ]);
    const find = refsOfKind(data, "call").find((ref) => ref.name === "find")!;
    expect(find.container).toBe("com.example.shop.OrderService.process");
  });

  it("records type references, heritage, annotations and filtered value refs", () => {
    const types = refsOfKind(data, "type");
    expect(types.map((ref) => ref.name)).toEqual(
      expect.arrayContaining(["BaseEntity", "List", "String", "Entry", "Integer", "Repository", "T", "IOException", "Order"]),
    );
    expect(types.find((ref) => ref.name === "Entry")).toMatchObject({ receiver: "java.util.Map" });
    expect(types.some((ref) => ref.name === "var")).toBe(false);

    expect(refsOfKind(data, "extends").map((ref) => ref.name)).toEqual(["BaseService"]);
    expect(refsOfKind(data, "implements").map((ref) => ref.name)).toEqual(["OrderHandler", "Auditable"]);
    expect(refsOfKind(data, "annotation").map((ref) => ref.name)).toEqual(["Deprecated", "Inject", "NonNull"]);

    // `List` is imported and `Status` is declared here; `helper`, `repository`, `cache` etc. are not.
    expect(refsOfKind(data, "value").map((ref) => ref.name)).toEqual(["List", "Status"]);
  });

  it("records normal, wildcard and static imports", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["java.util", ["ArrayList"]],
      ["java.util", ["List"]],
      ["java.util", ["*"]],
      ["com.example.util.Strings", ["trim"]],
      ["com.example.util.MathUtil", ["*"]],
    ]);
  });

  it("handles qualified types, nested new expressions and shadowed imports", async () => {
    const inline = await runtime.indexSource(
      javaExtractor,
      `package demo;
import a.Foo;
@Outer.Inner
class C {
  java.util.Map.Entry<String, Integer> entry;
  void m() {
    int Foo = 1;
    use(Foo);
    new Outer.Inner();
    C.create();
  }
}
`,
    );
    expect(inline.package).toBe("demo");
    const entryType = inline.refs.find((ref) => ref.kind === "type" && ref.name === "Entry")!;
    expect(entryType.receiver).toBe("java.util.Map");
    const created = inline.refs.find((ref) => ref.kind === "new" && ref.name === "Inner")!;
    expect(created.receiver).toBe("Outer");
    expect(inline.refs.find((ref) => ref.kind === "annotation")?.name).toBe("Inner");
    // `Foo` is bound locally in `m`, so the import's name is not reported as a value reference.
    expect(inline.refs.filter((ref) => ref.kind === "value").map((ref) => ref.name)).toEqual(["C"]);
  });

  it("survives broken input", async () => {
    const broken = await runtime.indexSource(javaExtractor, "class {{{ fn( \n import ;;; \n @@@");
    expect(broken.lang).toBe("java");
    expect(broken.symbols.length).toBeLessThan(3);
  });
});
