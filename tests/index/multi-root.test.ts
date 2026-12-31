import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { findReferences, getFileStructure, indexStatus, normalizeRelative, readSymbol, searchDocs, searchFile, searchSymbol, searchText } from "../../src/mcp/tools.js";
import { normalizeRoot, toPosix } from "../../src/util/paths.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

describe("multi-root IndexPipeline and tools", () => {
  let rootA: string;
  let rootB: string;
  let data: string;
  let pipeline: IndexPipeline;
  let ctx: { pipeline: IndexPipeline; projectRoot: string };

  beforeAll(async () => {
    rootA = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-multi-a-")));
    rootB = normalizeRoot(await mkdtemp(join(tmpdir(), "zcode-code-index-multi-b-")));
    data = await mkdtemp(join(tmpdir(), "zcode-code-index-multi-data-"));
    await write(rootA, "src/a.ts", "export function alpha() { return localA(); }\nfunction localA() { return 1; }\n");
    await write(rootB, "src/b.ts", 'import { extraHelper } from "../lib/helper";\nexport function beta() { return extraHelper(); }\n');
    await write(rootB, "lib/helper.ts", "export function extraHelper() { return 3; }\n");
    pipeline = await IndexPipeline.open({
      root: rootA,
      extraRoots: [rootB],
      storePath: join(data, "index.sqlite"),
      lockPath: join(data, "index.lock"),
      rescanIntervalMs: 0,
    });
    ctx = { pipeline, projectRoot: rootA };
    await pipeline.ensureFresh();
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
  });

  afterAll(async () => {
    await pipeline.close();
    await rm(rootA, { recursive: true, force: true });
    await rm(rootB, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  });

  it("stores absolute paths for every root and keeps the primary root first", async () => {
    expect(pipeline.rootPaths).toEqual([rootA, rootB]);
    expect(pipeline.isMultiRoot).toBe(true);
    const status = (await indexStatus(ctx)) as { roots: string[]; filesIndexed: number };
    expect(status.roots).toEqual([rootA, rootB]);
    expect(status.filesIndexed).toBe(3);
    const stamps = [...pipeline.store.fileStamps().keys()].sort();
    expect(stamps).toEqual(
      [toPosix(join(rootA, "src/a.ts")), toPosix(join(rootB, "lib/helper.ts")), toPosix(join(rootB, "src/b.ts"))].sort(),
    );
  });

  it("queries symbols and outlines across all source folders", async () => {
    const alpha = (await searchSymbol(ctx, { query: "alpha" })) as { symbols: Array<{ file: string }>; index: { roots?: string[] } };
    expect(alpha.symbols[0]!.file).toBe(toPosix(join(rootA, "src/a.ts")));
    expect(alpha.index.roots).toEqual([rootA, rootB]);

    const beta = (await searchSymbol(ctx, { query: "beta" })) as { symbols: Array<{ file: string }> };
    const betaFile = toPosix(join(rootB, "src/b.ts"));
    expect(beta.symbols[0]!.file).toBe(betaFile);

    const outline = (await getFileStructure(ctx, { file: betaFile })) as { outline: Array<{ name: string }> };
    expect(outline.outline.map((node) => node.name)).toEqual(["beta"]);

    const label = basename(rootB);
    expect(normalizeRelative(ctx, `${label}/src/b.ts`)).toBe(betaFile);
    expect(normalizeRelative(ctx, join(rootB, "src", "b.ts"))).toBe(betaFile);
    const byLabel = (await getFileStructure(ctx, { file: `${label}/src/b.ts` })) as { outline: Array<{ name: string }> };
    expect(byLabel.outline.map((node) => node.name)).toEqual(["beta"]);

    const refs = (await findReferences(ctx, { name: "extraHelper" })) as {
      references: Array<{ file: string; confidence: string }>;
    };
    expect(refs.references.map((ref) => `${ref.file}:${ref.confidence}`)).toEqual([`${betaFile}:high`]);
  });

  it("filters file and symbol searches across source folders", async () => {
    const paths = (result: { folders: Array<{ dir: string; files: string[] }> }) =>
      result.folders.flatMap((folder) => folder.files.map((name) => (folder.dir ? `${folder.dir}/${name}` : name)));
    const all = (await searchFile(ctx, { pattern: "*.ts" })) as { folders: Array<{ dir: string; files: string[] }> };
    expect(paths(all)).toEqual(
      [toPosix(join(rootA, "src/a.ts")), toPosix(join(rootB, "lib/helper.ts")), toPosix(join(rootB, "src/b.ts"))].sort(),
    );
    const relativeFilter = (await searchFile(ctx, { pattern: "*.ts", paths: ["src"] })) as { folders: Array<{ dir: string; files: string[] }> };
    expect(paths(relativeFilter)).toEqual([toPosix(join(rootA, "src/a.ts")), toPosix(join(rootB, "src/b.ts"))].sort());
    const labelFilter = (await searchFile(ctx, { pattern: "*.ts", paths: [`${basename(rootB)}/lib`] })) as { folders: Array<{ dir: string; files: string[] }> };
    expect(paths(labelFilter)).toEqual([toPosix(join(rootB, "lib/helper.ts"))]);

    const symbols = (await searchSymbol(ctx, { query: "helper", mode: "contains", paths: ["lib"] })) as {
      symbols: Array<{ name: string; file: string }>;
    };
    expect(symbols.symbols.map((symbol) => `${symbol.name}@${symbol.file}`)).toEqual([`extraHelper@${toPosix(join(rootB, "lib/helper.ts"))}`]);
  });

  it("searches documentation across source folders and filters by root label", async () => {
    await write(rootA, "docs/guide.md", "# A指南\n\n共享关键词 alpha 说明\n");
    await write(rootB, "docs/guide.md", "# B指南\n\n共享关键词 beta 说明\n");
    const all = (await searchDocs(ctx, { query: "共享关键词" })) as { total: number; matches: Array<{ file: string; headingPath: string }> };
    expect(all.total).toBe(2);
    expect(all.matches.map((match) => `${match.file}|${match.headingPath}`).sort()).toEqual(
      [`${toPosix(join(rootA, "docs/guide.md"))}|A指南`, `${toPosix(join(rootB, "docs/guide.md"))}|B指南`].sort(),
    );
    const onlyB = (await searchDocs(ctx, { query: "共享关键词", paths: [`${basename(rootB)}/docs`] })) as { matches: Array<{ file: string }> };
    expect(onlyB.matches.map((match) => match.file)).toEqual([toPosix(join(rootB, "docs/guide.md"))]);
  });

  it("reads and searches by absolute path, source folder label and shared prefix", async () => {
    const file = toPosix(join(rootB, "src/b.ts"));
    for (const path of [file, `${basename(rootB)}/src/b.ts`]) {
      expect(await readSymbol(ctx, { file: path, line: 2 })).toMatchObject({ symbol: { file, name: "beta" }, startLine: 2 });
      expect(await searchText(ctx, { paths: [path], query: "function" })).toMatchObject({ matches: [{ file, line: 2 }] });
    }
    expect(await searchText(ctx, { paths: ["src"], query: "export function" })).toMatchObject({ matches: expect.arrayContaining([
      expect.objectContaining({ file }), expect.objectContaining({ file: toPosix(join(rootA, "src/a.ts")) }),
    ]) });
    expect(await readSymbol(ctx, { file: join(data, "src/b.ts"), line: 2 })).toHaveProperty("error");
  });

  it("detects touched files in a secondary root and rebuilds them immediately", async () => {
    const secondaryFile = join(rootB, "src/b.ts");
    await writeFile(secondaryFile, 'import { extraHelper } from "../lib/helper";\nexport function betaRenamed() { return extraHelper(); }\n', "utf8");
    const outline = (await getFileStructure(ctx, { file: toPosix(secondaryFile) })) as { outline: Array<{ name: string }> };
    expect(outline.outline.map((node) => node.name)).toEqual(["betaRenamed"]);
    expect(await pipeline.waitUntilComplete(30_000)).toBe(true);
  });

  it("requires a specific root before reading duplicate relative paths", async () => {
    await write(rootA, "src/same.ts", "export function same() { return 1; }");
    await write(rootB, "src/same.ts", "export function same() { return 2; }");
    const ambiguous = await readSymbol(ctx, { file: "src/same.ts", line: 1, includeCalls: true });
    expect(ambiguous).toMatchObject({ error: expect.stringMatching(/ambiguous.*absolute/i) });
    expect(ambiguous).not.toHaveProperty("source");
    expect(ambiguous).not.toHaveProperty("calls");
    expect(await readSymbol(ctx, { file: join(rootA, "src/same.ts"), line: 1 })).toMatchObject({ source: expect.stringContaining("return 1") });
    expect(await readSymbol(ctx, { file: `${basename(rootB)}/src/same.ts`, line: 1 })).toMatchObject({ source: expect.stringContaining("return 2") });
  });
});
