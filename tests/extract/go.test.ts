import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { FileIndexData, Ref } from "../../src/extract/types.js";
import { ExtractRuntime } from "../../src/extract/runtime.js";
import { goExtractor } from "../../src/extract/languages/go.js";

const fixture = readFileSync(new URL("../fixtures/go/store.go", import.meta.url), "utf8");

function symbolNames(data: FileIndexData, kind?: string): string[] {
  return data.symbols.filter((symbol) => kind === undefined || symbol.kind === kind).map((symbol) => symbol.qualifiedName);
}

function refsOf(data: FileIndexData, kind: string): Ref[] {
  return data.refs.filter((ref) => ref.kind === kind);
}

function refKey(ref: Ref): string {
  return `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}@${ref.range.start.line}`;
}

describe("go extractor", () => {
  let runtime: ExtractRuntime;
  let data: FileIndexData;

  beforeAll(async () => {
    runtime = await ExtractRuntime.create();
    data = await runtime.indexSource(goExtractor, fixture);
  });

  it("records package and declaration-level symbols with containers", () => {
    expect(data.lang).toBe("go");
    expect(data.package).toBe("index");
    expect(symbolNames(data, "variable")).toEqual(["index.ErrNotFound", "index.Global"]);
    expect(symbolNames(data, "constant")).toEqual(["index.DefaultLimit", "index.MaxLimit"]);
    expect(symbolNames(data, "struct")).toEqual(["index.Store", "index.Pair"]);
    expect(symbolNames(data, "interface")).toEqual(["index.Reader"]);
    expect(symbolNames(data, "type_alias")).toEqual(["index.Alias"]);
    expect(symbolNames(data, "type")).toEqual(["index.ID", "index.Handler"]);
    expect(symbolNames(data, "function")).toEqual(["index.NewStore"]);
    expect(symbolNames(data, "method")).toEqual(["index.Store.Put", "index.Pair.Sum"]);
    const put = data.symbols.find((symbol) => symbol.qualifiedName === "index.Store.Put")!;
    expect(put.container).toBe("index.Store");
    expect(put.kind).toBe("method");
    expect(data.symbols.every((symbol) => symbol.container === "index" || symbol.container.startsWith("index."))).toBe(
      true,
    );
    const declared = data.symbols.map((symbol) => symbol.name);
    expect(declared).not.toContain("store");
    expect(declared).not.toContain("fn");
    expect(declared).not.toContain("s");
  });

  it("keeps signatures, docs and modifiers", () => {
    const store = data.symbols.find((symbol) => symbol.qualifiedName === "index.Store")!;
    expect(store.signature).toBe("Store[T any] struct { mu sync.Mutex items []T Base *alias.Client }");
    expect(store.doc).toBe("Store stores records.");
    expect(store.modifiers).toEqual([]);

    const reader = data.symbols.find((symbol) => symbol.qualifiedName === "index.Reader")!;
    expect(reader.signature).toBe(
      "Reader[T any] interface { Read(ctx context.Context, id string) (T, error) fmt.Stringer io.Closer }",
    );
    expect(reader.doc).toBe("Reader reads records.");

    const defaultLimit = data.symbols.find((symbol) => symbol.qualifiedName === "index.DefaultLimit")!;
    expect(defaultLimit.kind).toBe("constant");
    expect(defaultLimit.modifiers).toEqual(["final"]);
    expect(defaultLimit.signature).toBe("DefaultLimit = 20");
    expect(defaultLimit.doc).toBe("DefaultLimit is the default page size.");

    const maxLimit = data.symbols.find((symbol) => symbol.qualifiedName === "index.MaxLimit")!;
    expect(maxLimit.kind).toBe("constant");
    expect(maxLimit.modifiers).toEqual(["final"]);
    expect(maxLimit.doc).toBeUndefined();

    const global = data.symbols.find((symbol) => symbol.qualifiedName === "index.Global")!;
    expect(global.kind).toBe("variable");
    expect(global.modifiers).toEqual([]);
    expect(global.signature).toBe('Global = helper("x")');

    const newStore = data.symbols.find((symbol) => symbol.qualifiedName === "index.NewStore")!;
    expect(newStore.signature).toBe("func NewStore[T any](size int) *Store[T]");
    expect(newStore.doc).toBe("NewStore creates a Store.");
    expect(newStore.modifiers).toEqual([]);

    const put = data.symbols.find((symbol) => symbol.qualifiedName === "index.Store.Put")!;
    expect(put.signature).toBe("func (s *Store[T]) Put(key string, value T) error");
    expect(put.doc).toBe("Put stores a value.");

    const sum = data.symbols.find((symbol) => symbol.qualifiedName === "index.Pair.Sum")!;
    expect(sum.signature).toBe("func (p Pair) Sum() int");
    expect(sum.doc).toBeUndefined();

    const alias = data.symbols.find((symbol) => symbol.qualifiedName === "index.Alias")!;
    expect(alias.signature).toBe("Alias = Store[int]");
    expect(alias.kind).toBe("type_alias");
  });

  it("records calls with receivers and no constructor refs", () => {
    expect(refsOf(data, "call").map(refKey)).toEqual([
      "errors.New@13",
      "helper@46",
      "helper@51",
      "fmt.Println@52",
      "obj.member.method@53",
      "alias.Do@54",
      "worker@56",
      "fn@57",
      "s.mu.Lock@63",
    ]);
    const topLevel = refsOf(data, "call").find((ref) => ref.name === "New" && ref.receiver === "errors")!;
    expect(topLevel.container).toBe("");
    const methodCall = refsOf(data, "call").find((ref) => ref.name === "method")!;
    expect(methodCall.receiver).toBe("obj.member");
    expect(methodCall.container).toBe("index.NewStore");
    expect(refsOf(data, "new")).toEqual([]);
  });

  it("records type references, embedded interfaces and embedded struct fields", () => {
    expect(refsOf(data, "type").map(refKey)).toEqual([
      "any@22",
      "sync.Mutex@23",
      "T@24",
      "any@30",
      "context.Context@31",
      "string@31",
      "T@31",
      "error@31",
      "Store@36",
      "int@36",
      "string@37",
      "int@41",
      "context.Context@43",
      "error@43",
      "any@49",
      "int@49",
      "Store@49",
      "T@49",
      "Store@50",
      "T@50",
      "int@55",
      "int@55",
      "Store@62",
      "T@62",
      "string@62",
      "T@62",
      "error@62",
      "Pair@67",
      "int@67",
    ]);
    expect(refsOf(data, "type").find((ref) => ref.name === "Mutex")!.receiver).toBe("sync");
    expect(refsOf(data, "type").find((ref) => ref.name === "Mutex")!.container).toBe("index.Store");
    expect(refsOf(data, "type").find((ref) => ref.name === "Context")!.receiver).toBe("context");

    expect(refsOf(data, "extends").map(refKey)).toEqual(["Base@25", "alias.Client@26"]);
    expect(refsOf(data, "extends").every((ref) => ref.container === "index.Store")).toBe(true);
    expect(refsOf(data, "implements").map(refKey)).toEqual(["fmt.Stringer@32", "io.Closer@33"]);
    expect(refsOf(data, "implements").every((ref) => ref.container === "index.Reader")).toBe(true);
  });

  it("filters value references and records package selector prefixes", () => {
    expect(refsOf(data, "value").map(refKey)).toEqual(["errors@13", "fmt@52", "alias@54"]);
    expect(refsOf(data, "value").find((ref) => ref.name === "fmt")!.container).toBe("index.NewStore");
    expect(refsOf(data, "value").find((ref) => ref.name === "errors")!.container).toBe("");
  });

  it("records imports with aliases, blanks and stars", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["context", ["*"]],
      ["errors", ["*"]],
      ["fmt", ["*"]],
      ["io", ["*"]],
      ["sync", ["*"]],
      ["github.com/example/pkg/util", ["*"]],
      ["embed", ["*"]],
    ]);
  });

  it("handles grouped declarations, locals and composite literal keys", async () => {
    const source = `package sample

import "example.com/pkg/kit"

var Field = 1
var key = 2

var (
  X, Y int
  Z string
)

const (
  A = 1
  B = 2
)

func use() int {
  const localC = 3
  local := 0
  var v = kit.Make(local)
  st := Box{Field: 3}
  m := map[string]int{key: 4}
  _ = (st, m, v, localC)
  return Field
}

type Box struct {
  Field int
}
`;
    const indexed = await runtime.indexSource(goExtractor, source);
    expect(indexed.package).toBe("sample");
    expect(symbolNames(indexed, "variable")).toEqual([
      "sample.Field",
      "sample.key",
      "sample.X",
      "sample.Y",
      "sample.Z",
    ]);
    expect(symbolNames(indexed, "constant")).toEqual(["sample.A", "sample.B"]);
    expect(symbolNames(indexed, "struct")).toEqual(["sample.Box"]);
    expect(symbolNames(indexed, "function")).toEqual(["sample.use"]);
    expect(indexed.symbols.map((symbol) => symbol.name)).not.toContain("localC");
    expect(indexed.symbols.map((symbol) => symbol.name)).not.toContain("v");
    expect(refsOf(indexed, "call").map(refKey)).toEqual(["kit.Make@21"]);
    expect(refsOf(indexed, "type").map(refKey)).toEqual([
      "int@9",
      "string@10",
      "int@18",
      "Box@22",
      "string@23",
      "int@23",
      "int@29",
    ]);
    expect(refsOf(indexed, "value").map(refKey)).toEqual(["kit@21", "key@23", "Field@25"]);
  });

  it("survives broken input", async () => {
    const broken = await runtime.indexSource(goExtractor, "package p\nfunc {{{\ntype (\nconst (\nvar x = \nimport (\n");
    expect(broken.lang).toBe("go");
    expect(Array.isArray(broken.refs)).toBe(true);
    expect(Array.isArray(broken.imports)).toBe(true);

    const partial = await runtime.indexSource(goExtractor, "package\nfunc F(x int {\n");
    expect(partial.lang).toBe("go");
  });
});
