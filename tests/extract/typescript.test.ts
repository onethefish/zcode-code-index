import { beforeAll, describe, expect, it } from "vitest";
import type { FileIndexData } from "../../src/extract/types.js";
import { indexSource, names } from "./harness.js";

const sample = `import fs from 'node:fs';
import { a as b, c } from "mod-x";
import * as ns from './y';
import type { T1 } from './types';
/** Doc for Foo. Second sentence. */
export abstract class Foo<T> extends Base implements Iface, Other {
  public readonly prop: number = 1;
  private static COUNT = 0;
  #priv = 2;
  constructor(x: T) { super(); this.prop = 1; }
  get value(): number { return this.prop; }
  async run(input: string, opt?: boolean): Promise<void> {
    const local = helper(input);
    this.helper2();
    thing.member.method(1);
    new Widget(2);
    ns.fn();
    fs.readFileSync(b);
    let { d, e: f } = point;
    return T1.cast(local, d, f);
  }
}
export interface Iface { m(): void; }
export type Alias = string | number;
export enum Color { Red, Green = 2 }
const topConst = 1;
let topLet = 2;
export default function helper(s: string): number { return s.length + 1; }
function* gen() { yield 1; }
namespace NS { export const x = 1; export function inner() {} }
export class Bar { @dec field = 1; @log(1) f() {} [key: string]: any; }
const arrow = (x) => x + 1;
const obj = { key: 1, method() {} };
abstract class Abs { abstract doIt(): void; }
declare module "m" { export function f(): void; }
export { helper as h2 };
export * from './re';
`;

describe("typescript extractor", () => {
  let data: FileIndexData;

  beforeAll(async () => {
    data = await indexSource("sample.ts", sample);
  });

  it("records declaration-level symbols with containers", () => {
    expect(names(data, "class")).toEqual(["Foo", "Bar", "Abs"]);
    expect(names(data, "interface")).toEqual(["Iface"]);
    expect(names(data, "method")).toEqual(["Foo.run", "Iface.m", "Bar.f", "Abs.doIt"]);
    expect(names(data, "constructor")).toEqual(["Foo.constructor"]);
    expect(names(data, "function")).toEqual(["helper", "gen", "NS.inner", "arrow", "m.f"]);
    expect(names(data, "property").sort()).toEqual(["Bar.field", "Foo.COUNT", "Foo.priv", "Foo.prop", "Foo.value"].sort());
    expect(names(data, "field").sort()).toEqual(["Color.Green", "Color.Red"].sort());
    expect(names(data, "constant").sort()).toEqual(["NS.x", "obj", "topConst"].sort());
    expect(names(data, "variable")).toEqual(["topLet"]);
    expect(names(data, "namespace").sort()).toEqual(["NS", "m"].sort());
    // Function-local bindings and object-literal members are not navigable declarations.
    const declared = data.symbols.map((symbol) => symbol.name);
    expect(declared).not.toContain("local");
    expect(declared).not.toContain("method");
  });

  it("keeps signatures, docs and modifiers", () => {
    const foo = data.symbols.find((symbol) => symbol.name === "Foo")!;
    expect(foo.signature).toBe("abstract class Foo<T> extends Base implements Iface, Other");
    expect(foo.doc).toBe("Doc for Foo.");
    expect(foo.modifiers.sort()).toEqual(["abstract", "export"]);
    expect(foo.range).toEqual({ start: { line: 6, column: 8 }, end: { line: 22, column: 2 } });
    const run = data.symbols.find((symbol) => symbol.name === "run")!;
    expect(run.signature).toBe("async run(input: string, opt?: boolean): Promise<void>");
    expect(run.modifiers).toEqual(["async"]);
    expect(run.container).toBe("Foo");
  });

  it("records call sites with receivers", () => {
    const calls = data.refs
      .filter((ref) => ref.kind === "call")
      .map((ref) => `${ref.receiver ? `${ref.receiver}.` : ""}${ref.name}@${ref.range.start.line}`);
    expect(calls).toEqual(["helper@13", "this.helper2@14", "thing.member.method@15", "ns.fn@17", "fs.readFileSync@18", "T1.cast@20", "log@31"]);
    expect(data.refs.filter((ref) => ref.kind === "new").map((ref) => ref.name)).toEqual(["Widget"]);
  });

  it("records type references, heritage, decorators and filtered value refs", () => {
    const refs = data.refs;
    expect(refs.filter((ref) => ref.kind === "extends").map((ref) => ref.name)).toEqual(["Base"]);
    expect(refs.filter((ref) => ref.kind === "implements").map((ref) => ref.name)).toEqual(["Iface", "Other"]);
    expect(refs.filter((ref) => ref.kind === "annotation").map((ref) => ref.name)).toEqual(["dec"]);
    expect(refs.filter((ref) => ref.kind === "type").map((ref) => `${ref.name}@${ref.range.start.line}`)).toEqual(["T@10", "Promise@12"]);
    // `ns`, `fs`, `b`, `T1` are imported here; `local`, `d`, `f`, `input`, `point`, `obj` are locals or unknowns.
    expect(refs.filter((ref) => ref.kind === "value").map((ref) => `${ref.name}@${ref.range.start.line}`)).toEqual(["ns@17", "fs@18", "b@18", "T1@20"]);
  });

  it("records imports with aliases and star forms", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toEqual([
      ["node:fs", ["fs"]],
      ["mod-x", ["a", "c"]],
      ["./y", ["*"]],
      ["./types", ["T1"]],
      ["./re", ["*"]],
    ]);
  });

  it("handles TSX with the tsx grammar", async () => {
    const tsx = await indexSource(
      "View.tsx",
      'export function View({ id }: { id: string }) {\n  return <div className="x">{id}</div>;\n}\nconst x = <Foo<string> a={1} />;\n',
    );
    expect(tsx.lang).toBe("tsx");
    expect(names(tsx, "function")).toEqual(["View"]);
  });

  it("survives broken input", async () => {
    // Error recovery may still surface a declaration or two; the contract is "never throw, always answer".
    const broken = await indexSource("broken.ts", "class {{{ fn( \n export ;;; \nconst x = = ;");
    expect(broken.symbols.length).toBeLessThan(3);
    expect(broken.lang).toBe("typescript");
  });

  it("records variable annotations as type mentions", async () => {
    const annotated = await indexSource("annotated.ts", "class Foo {}\nclass foo {}\nlet a: Foo = new Foo();\nlet b: foo = new foo();\n");
    expect(annotated.refs.filter((ref) => ref.kind === "type").map((ref) => `${ref.name}@${ref.range.start.line}`)).toEqual(["Foo@3", "foo@4"]);
  });
});
