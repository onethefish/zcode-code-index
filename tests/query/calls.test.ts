import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { analyzeCalls, findReferences, getFileStructure, getSymbolAt, readSymbol, type ToolContext } from "../../src/mcp/tools.js";

interface Tree {
  symbol?: string;
  fileLevel?: string;
  via: { confidence: string; receiver?: string }[];
  children?: Tree[];
}

function count(node: Tree): number {
  return 1 + (node.children ?? []).reduce((sum, child) => sum + count(child), 0);
}

describe("bounded call hierarchy and Java receivers", () => {
  let root: string;
  let data: string;
  let ctx: ToolContext;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "calls-"));
    data = await mkdtemp(join(tmpdir(), "calls-index-"));
    await writeFile(join(root, "calls.ts"), `function recur() { recur(); leaf(); branch(); }
function leaf() {}
function branch() { recur(); }
recur();
function many() { leaf(); leaf(); leaf(); leaf(); }
`);
    await writeFile(join(root, "Repo.java"), `package repo;
import external.IRepository;
interface AuditTaskRepository extends IRepository<AuditTask> {
  void submit();
  void check(int id);
  void check(String id);
}
interface IRepository<T> { T getById(int id); }
interface KnownRepo extends base.Shared<AuditTask> {}
`);
    await writeFile(join(root, "Shared.java"), `package base;
interface Shared<T> { T getById(int id); }`);
    await writeFile(join(root, "Flow.java"), `package audit;
import repo.AuditTaskRepository;
import repo.KnownRepo;
class AuditBatchProgressRepository { void getById(int id) {} void submit() {} }
class AuditTaskService { void getById(int id) {} }
class Parent { protected KnownRepo inherited; void start() {} }
class Flow extends Parent {
  @Inject private final AuditTaskRepository taskRepository;
  void external() { taskRepository.getById(5); this.taskRepository.getById(2); }
  void run() {
    taskRepository.submit();
    this.taskRepository.submit();
    inherited.getById(3);
    super.start();
  }
  void ambiguous() { taskRepository.check(1); }
  void getById(int id) {}
  void submit() {}
  void start() {}
  void param(AuditBatchProgressRepository taskRepository) {
    taskRepository.submit();
    this.taskRepository.submit();
  }
  void local() {
    { AuditBatchProgressRepository taskRepository = null; taskRepository.submit(); }
    taskRepository.submit();
  }
}`);
    const pipeline = await IndexPipeline.open({ root, storePath: join(data, "index.sqlite"), lockPath: join(data, "index.lock") });
    ctx = { pipeline, projectRoot: root };
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
    expect(pipeline.status().filesFailed).toBe(0);
  });

  afterAll(async () => {
    await ctx?.pipeline.close();
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });

  async function calls(name: string, direction: "outgoing" | "incoming" = "outgoing", maxNodes = 12) {
    return await analyzeCalls(ctx, { name, direction, maxNodes, depth: 2 }) as { tree: Tree; nodes: number; truncated: boolean };
  }

  it("counts recursion, file-level leaves and siblings exactly with no false truncation on an exact fit", async () => {
    for (const direction of ["incoming", "outgoing"] as const) {
      const full = await calls("recur", direction);
      expect(full.nodes).toBe(count(full.tree));
      expect(full.tree.children?.some((n) => n.symbol === "recur" && !n.children)).toBe(true);
      if (direction === "incoming") expect(full.tree.children).toContainEqual(expect.objectContaining({ fileLevel: "calls.ts" }));
      for (let n = 1; n <= full.nodes + 1; n++) {
        const result = await calls("recur", direction, n);
        expect(result.nodes).toBe(Math.min(n, full.nodes));
        expect(count(result.tree)).toBe(result.nodes);
        expect(result.truncated).toBe(n < full.nodes);
      }
    }
  });

  it("does not substitute a namesake for an external base, even with a local IRepository", async () => {
    expect((await calls("external")).nodes).toBe(1);
    expect(await findReferences(ctx, { name: "IRepository", kind: "interface" })).toMatchObject({ references: [] });
    expect(await findReferences(ctx, { name: "Shared", kind: "interface" })).toMatchObject({
      references: [{ kind: "extends", file: "Repo.java", in: "repo.KnownRepo", confidence: "high" }],
    });
    for (const container of ["AuditBatchProgressRepository", "AuditTaskService", "Flow", "IRepository"]) {
      expect(await findReferences(ctx, { name: "getById", container })).toMatchObject({ references: [] });
    }
    expect(await getSymbolAt(ctx, { file: "Flow.java", line: 9, column: 39 })).toMatchObject({ resolved: { resolutions: [] } });
  });

  it("discloses omitted sites on a grouped edge even below the node cap", async () => {
    const result = await calls("many");
    expect(result).toMatchObject({ nodes: 2, truncated: true });
    expect(result.tree.children?.[0]?.via).toHaveLength(3);
    expect(await readSymbol(ctx, { name: "many", includeCalls: true })).toMatchObject({
      truncated: false, calls: { truncated: true, reasons: ["graphLimit"], targets: [{ symbol: "leaf", via: [{ line: 5 }, { line: 5 }, { line: 5 }] }] },
    });
  });

  it("uses the same Java receiver and confidence rules for inline calls, including ambiguous and unresolved calls", async () => {
    expect(await readSymbol(ctx, { name: "run", includeCalls: true })).toMatchObject({
      calls: { truncated: false, targets: [
        { symbol: "repo.AuditTaskRepository.submit", via: [{ line: 11, confidence: "high" }, { line: 12, confidence: "high" }] },
        { symbol: "base.Shared.getById", via: [{ line: 13, confidence: "medium" }] },
        { symbol: "audit.Parent.start", via: [{ line: 14, confidence: "medium" }] },
      ] },
    });
    expect(await readSymbol(ctx, { name: "ambiguous", includeCalls: true })).toMatchObject({
      calls: { targets: [{ via: [{ confidence: "low" }] }, { via: [{ confidence: "low" }] }] },
    });
    expect(await readSymbol(ctx, { name: "external", includeCalls: true })).toMatchObject({
      calls: { targets: [], truncated: false },
    });
  });

  it("resolves fields and inherited methods in the declaring package and preserves each site's confidence", async () => {
    const result = await analyzeCalls(ctx, { file: "Flow.java", line: 10, direction: "outgoing", depth: 1 });
    expect(result).toMatchObject({ nodes: 4, tree: { children: [
      { symbol: "repo.AuditTaskRepository.submit", via: [
        { receiver: "taskRepository", confidence: "high" }, { receiver: "this.taskRepository", confidence: "high" },
      ] },
      { symbol: "base.Shared.getById", via: [{ confidence: "medium" }] },
      { symbol: "audit.Parent.start", via: [{ confidence: "medium" }] },
    ] } });
    expect(await analyzeCalls(ctx, { name: "getById", container: "Shared", direction: "incoming", depth: 1 }))
      .toMatchObject({ tree: { children: [{ symbol: "audit.Flow.run", via: [{ confidence: "medium" }] }] } });
    const overloaded = await calls("ambiguous");
    expect(overloaded.tree.children?.map((child) => child.via[0]?.confidence)).toEqual(["low", "low"]);
  });

  it.each(["param", "local"])("respects field shadowing in %s and explicit this", async (name) => {
    const result = await calls(name);
    expect(result.tree.children?.map((node) => node.symbol)).toEqual([
      "audit.AuditBatchProgressRepository.submit", "repo.AuditTaskRepository.submit",
    ]);
  });

  it("retains only matching methods and their ancestors in a minimal outline", async () => {
    const result = await getFileStructure(ctx, { file: "Repo.java", detail: "minimal", kinds: ["method"] }) as { outline: unknown[] };
    expect(result.outline).toHaveLength(2);
    expect(result.outline[0]).toEqual({ name: "AuditTaskRepository", kind: "interface", line: 3, endLine: 7, children: [
      { name: "submit", kind: "method", line: 4, endLine: 4 },
      { name: "check", kind: "method", line: 5, endLine: 5 },
      { name: "check", kind: "method", line: 6, endLine: 6 },
    ] });
    expect(await getFileStructure(ctx, { file: "Repo.java", kinds: ["enum"] })).toMatchObject({ outline: [] });
  });
});
