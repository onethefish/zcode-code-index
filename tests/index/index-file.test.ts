import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { indexFiles } from "../../src/index/index-file.js";

describe("indexFiles document handling", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "zcode-code-index-index-file-"));
    await writeFile(join(dir, "doc.md"), "# 标题\n\n正文内容\n", "utf8");
    await writeFile(join(dir, "main.ts"), "export function alpha() { return 1; }\n", "utf8");
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("indexes documents without starting tree-sitter", async () => {
    let engineCalls = 0;
    const results = await indexFiles([{ fileId: 1, absPath: join(dir, "doc.md"), lang: "markdown" }], async () => {
      engineCalls++;
      throw new Error("tree-sitter should not be needed for documents");
    });
    expect(engineCalls).toBe(0);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ fileId: 1, outcome: "indexed" });
    expect(results[0]!.data?.sections?.map((section) => section.title)).toEqual(["标题"]);
  });

  it("keeps document files working when the parser engine fails for source files", async () => {
    const results = await indexFiles(
      [
        { fileId: 2, absPath: join(dir, "main.ts"), lang: "typescript" },
        { fileId: 3, absPath: join(dir, "doc.md"), lang: "markdown" },
      ],
      async () => {
        throw new Error("wasm unavailable");
      },
    );
    expect(results[0]).toMatchObject({ fileId: 2, outcome: "error" });
    expect(results[0]!.error).toContain("wasm unavailable");
    expect(results[1]).toMatchObject({ fileId: 3, outcome: "indexed" });
  });
});
