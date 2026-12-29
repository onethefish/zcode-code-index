import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { FileIndexData, Ref } from "../../src/extract/types.js";
import { ExtractRuntime } from "../../src/extract/runtime.js";
import { pythonExtractor } from "../../src/extract/languages/python.js";

const fixture = readFileSync(new URL("../fixtures/python/service.py", import.meta.url), "utf8");

function symbolNames(data: FileIndexData, kind?: string): string[] {
  return data.symbols.filter((symbol) => kind === undefined || symbol.kind === kind).map((symbol) => symbol.qualifiedName);
}

function refsOf(data: FileIndexData, kind: string): Ref[] {
  return data.refs.filter((ref) => ref.kind === kind);
}

function callKey(ref: Ref): string {
  return `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}@${ref.range.start.line}`;
}

describe("python extractor", () => {
  let runtime: ExtractRuntime;
  let data: FileIndexData;

  beforeAll(async () => {
    runtime = await ExtractRuntime.create();
    data = await runtime.indexSource(pythonExtractor, fixture);
  });

  it("records declaration-level symbols with containers", () => {
    expect(data.lang).toBe("python");
    expect(data.package).toBe("");
    expect(symbolNames(data, "class")).toEqual(["Service", "Service.Nested"]);
    expect(symbolNames(data, "function")).toEqual([
      "Service.__init__",
      "Service.value",
      "Service.fetch",
      "Service.fetch.inner",
      "helper",
    ]);
    expect(symbolNames(data, "constant")).toEqual([
      "DEFAULT_TIMEOUT",
      "Max_Retries",
      "Service.ENDPOINT",
      "Service.Nested.FLAG",
    ]);
    expect(symbolNames(data, "field")).toEqual(["Service.timeout", "Service.name"]);
    expect(symbolNames(data, "variable")).toEqual(["cache", "config"]);
    const inner = data.symbols.find((symbol) => symbol.qualifiedName === "Service.fetch.inner")!;
    expect(inner.container).toBe("Service.fetch");
    expect(inner.kind).toBe("function");
    const declared = data.symbols.map((symbol) => symbol.name);
    expect(declared).not.toContain("local");
    expect(declared).not.toContain("fn");
    expect(declared).not.toContain("self");
  });

  it("keeps signatures, docs, modifiers and ranges", () => {
    const service = data.symbols.find((symbol) => symbol.qualifiedName === "Service")!;
    expect(service.signature).toBe("class Service(Base, Mixin)");
    expect(service.doc).toBe("Service docstring.");
    expect(service.modifiers).toEqual([]);
    expect(service.range).toEqual({ start: { line: 20, column: 1 }, end: { line: 54, column: 13 } });

    const fetch = data.symbols.find((symbol) => symbol.qualifiedName === "Service.fetch")!;
    expect(fetch.signature).toBe("async def fetch(self, limit: int = 10) -> list[User]");
    expect(fetch.doc).toBeUndefined();
    expect(fetch.modifiers).toEqual(["async"]);
    expect(fetch.container).toBe("Service");

    const init = data.symbols.find((symbol) => symbol.qualifiedName === "Service.__init__")!;
    expect(init.signature).toBe("def __init__(self, user: User) -> None");
    expect(init.kind).toBe("function");

    const endpoint = data.symbols.find((symbol) => symbol.qualifiedName === "Service.ENDPOINT")!;
    expect(endpoint.kind).toBe("constant");
    expect(endpoint.signature).toBe('ENDPOINT = "/users"');
    expect(endpoint.modifiers).toEqual(["static"]);

    const timeout = data.symbols.find((symbol) => symbol.qualifiedName === "Service.timeout")!;
    expect(timeout.kind).toBe("field");
    expect(timeout.signature).toBe("timeout: int = DEFAULT_TIMEOUT");
    expect(timeout.modifiers).toEqual(["static"]);
    expect(timeout.doc).toBeUndefined();

    const defaultTimeout = data.symbols.find((symbol) => symbol.qualifiedName === "DEFAULT_TIMEOUT")!;
    expect(defaultTimeout.kind).toBe("constant");
    expect(defaultTimeout.modifiers).toEqual(["final"]);
    expect(defaultTimeout.signature).toBe("DEFAULT_TIMEOUT = 30");

    const nested = data.symbols.find((symbol) => symbol.qualifiedName === "Service.Nested")!;
    expect(nested.signature).toBe("class Nested");
    expect(nested.doc).toBe("Nested helper.");
    expect(nested.container).toBe("Service");

    const inner = data.symbols.find((symbol) => symbol.qualifiedName === "Service.fetch.inner")!;
    expect(inner.signature).toBe("def inner(item: User) -> int");
    expect(inner.doc).toBeUndefined();
  });

  it("records calls, constructors and decorators", () => {
    expect(refsOf(data, "call").map(callKey)).toEqual([
      "app.route@37",
      "helper@39",
      "self.client.get@40",
      "obj.member.send@41",
      "jsonlib.dumps@42",
      "User@43",
      "str@43",
      "util.normalize@44",
      "transform@47",
      "inner@48",
    ]);
    const routeCall = refsOf(data, "call").find((ref) => ref.name === "route")!;
    expect(routeCall.receiver).toBe("app");
    expect(routeCall.container).toBe("Service");
    const nestedCall = refsOf(data, "call").find((ref) => ref.name === "transform")!;
    expect(nestedCall.container).toBe("Service.fetch.inner");

    expect(refsOf(data, "new").map(callKey)).toEqual(["User@43"]);
    const constructor = refsOf(data, "new")[0]!;
    expect(constructor.receiver).toBe("");
    expect(constructor.container).toBe("Service.fetch");

    expect(refsOf(data, "annotation").map(callKey)).toEqual([
      "dataclass@19",
      "property@33",
      "app.route@37",
    ]);
    expect(refsOf(data, "annotation").find((ref) => ref.name === "route")!.receiver).toBe("app");
    expect(refsOf(data, "annotation").find((ref) => ref.name === "property")!.container).toBe("Service");
  });

  it("records type references and inheritance", () => {
    expect(refsOf(data, "type").map(callKey)).toEqual([
      "dict@16",
      "str@16",
      "int@16",
      "int@27",
      "str@28",
      "User@30",
      "User@34",
      "int@38",
      "list@38",
      "User@38",
      "User@46",
      "int@46",
    ]);
    expect(refsOf(data, "type").find((ref) => ref.name === "User")!.container).toBe("Service.__init__");
    expect(
      refsOf(data, "type").find((ref) => ref.name === "User" && ref.range.start.line === 38)!.container,
    ).toBe("Service.fetch");
    expect(refsOf(data, "type").find((ref) => ref.name === "User" && ref.range.start.line === 46)!.container).toBe(
      "Service.fetch.inner",
    );

    expect(refsOf(data, "extends").map((ref) => `${ref.name}:${ref.container}`)).toEqual([
      "Base:Service",
      "Mixin:Service",
    ]);
  });

  it("filters value references to declared or imported names", () => {
    expect(refsOf(data, "value").map(callKey)).toEqual([
      "dataclass@19",
      "DEFAULT_TIMEOUT@27",
      "jsonlib@42",
      "util@44",
    ]);
    expect(refsOf(data, "value").find((ref) => ref.name === "jsonlib")!.container).toBe("Service.fetch");
  });

  it("records imports with aliases, stars and relative modules", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["__future__", ["annotations"]],
      ["os", ["*"]],
      ["json", ["*"]],
      ["dataclasses", ["dataclass"]],
      [".models", ["User", "Role"]],
      ["..pkg", ["util"]],
      [".", ["constants"]],
      ["typing", ["Optional"]],
    ]);
  });

  it("handles dotted imports, qualified annotations and generic bases", async () => {
    const source = `import a.b.c
import x.y as d
from .sub import f
class Child(mod.Base, Generic[T]):
    def m(self, value: mod.Result) -> d.Output:
        return a.b.make(value)
`;
    const indexed = await runtime.indexSource(pythonExtractor, source);
    expect(indexed.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["a.b.c", ["*"]],
      ["x.y", ["*"]],
      [".sub", ["f"]],
    ]);
    expect(refsOf(indexed, "extends").map((ref) => `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}`)).toEqual([
      "mod.Base",
      "Generic",
    ]);
    expect(refsOf(indexed, "type").map(callKey)).toEqual(["mod.Result@5", "d.Output@5"]);
    expect(refsOf(indexed, "call").map(callKey)).toEqual(["a.b.make@6"]);
    expect(refsOf(indexed, "value").map(callKey)).toEqual(["a@6"]);
  });

  it("survives broken input", async () => {
    const broken = await runtime.indexSource(pythonExtractor, "class {{{ def (\n import ;;;\n @@@\n");
    expect(broken.lang).toBe("python");
    expect(broken.symbols.length).toBeLessThan(3);
    expect(Array.isArray(broken.refs)).toBe(true);
    expect(Array.isArray(broken.imports)).toBe(true);

    const partial = await runtime.indexSource(pythonExtractor, "def broken(x: int ->\n  if :\n    yield\n");
    expect(partial.lang).toBe("python");
  });
});
