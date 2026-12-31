import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexPipeline } from "../../src/index/pipeline.js";
import { analyzeCalls, findReferences, getFileStructure, getSymbolAt, readSymbol, searchSymbol, type ToolContext } from "../../src/mcp/tools.js";

async function write(root: string, relativePath: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relativePath)), { recursive: true });
  await writeFile(join(root, relativePath), content, "utf8");
}

interface ReferenceResult {
  symbol: { name: string; qualifiedName: string; file: string; kind: string };
  references: { file: string; line: number; column: number; kind: string; confidence: string }[];
  files: number;
}

describe("vue files through the index pipeline", () => {
  let root: string;
  let data: string;
  let ctx: ToolContext;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vue-index-"));
    data = await mkdtemp(join(tmpdir(), "vue-index-data-"));
    await write(
      root,
      "src/components/UserCard.vue",
      `<template>
  <div class="user-card">
    <h3>{{ title }}</h3>
    <button @click="toggle">{{ open ? 'Hide' : 'Show' }}</button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
const props = defineProps<{ title: string }>();
const open = ref(false);
function toggle() { open.value = !open.value; }
</script>
`,
    );
    await write(
      root,
      "src/views/Home.vue",
      `<template>
  <main>
    <UserCard :title="heading" @save="onSave" />
    <user-card v-if="ready" />
  </main>
</template>

<script setup lang="ts">
import UserCard from '../components/UserCard.vue';
import { ref } from 'vue';
const heading = ref('Hello');
const ready = ref(true);
function onSave() {}
</script>
`,
    );
    await write(
      root,
      "src/views/About.vue",
      `<template>
  <UserCard :title="heading" />
</template>

<script setup lang="ts">
import UserCard from '../components/UserCard';
const heading = 'About';
</script>
`,
    );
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

  it("finds every template usage of a component across files", async () => {
    const result = (await findReferences(ctx, { name: "UserCard" })) as ReferenceResult;
    expect(result.symbol).toMatchObject({ name: "UserCard", qualifiedName: "UserCard", file: "src/components/UserCard.vue", kind: "object" });
    expect(result.references.map(({ file, line, kind, confidence }) => ({ file, line, kind, confidence }))).toEqual([
      { file: "src/views/About.vue", line: 2, kind: "value", confidence: "high" },
      { file: "src/views/Home.vue", line: 3, kind: "value", confidence: "high" },
      { file: "src/views/Home.vue", line: 4, kind: "value", confidence: "high" },
    ]);
    expect(result.files).toBe(2);
  });

  it("resolves template event handlers and props in the same component", async () => {
    const toggle = (await findReferences(ctx, { name: "toggle" })) as ReferenceResult;
    expect(toggle.references).toContainEqual(
      expect.objectContaining({ file: "src/components/UserCard.vue", line: 4, kind: "call", confidence: "high" }),
    );
    const title = (await findReferences(ctx, { name: "title" })) as ReferenceResult;
    expect(title.references).toContainEqual(
      expect.objectContaining({ file: "src/components/UserCard.vue", line: 3, kind: "value", confidence: "high" }),
    );
    const onSave = (await findReferences(ctx, { name: "onSave" })) as ReferenceResult;
    expect(onSave.references).toContainEqual(
      expect.objectContaining({ file: "src/views/Home.vue", line: 3, kind: "call", confidence: "high" }),
    );
  });

  it("attributes template calls to the component in call trees", async () => {
    const result = (await analyzeCalls(ctx, { name: "toggle", direction: "incoming", depth: 1 })) as {
      tree: { children?: { symbol?: string; kind?: string }[] };
    };
    expect(result.tree.children).toContainEqual(expect.objectContaining({ symbol: "UserCard", kind: "object" }));
  });

  it("reports component structure, locations and source", async () => {
    const structure = (await getFileStructure(ctx, { file: "src/components/UserCard.vue" })) as {
      language: string;
      outline: { name: string; kind: string; children?: { name: string }[] }[];
    };
    expect(structure.language).toBe("vue");
    expect(structure.outline[0]).toMatchObject({ name: "UserCard", kind: "object" });
    expect(structure.outline[0]!.children!.map((child) => child.name).sort()).toEqual(["open", "props", "title", "toggle"].sort());

    const at = (await getSymbolAt(ctx, { file: "src/views/Home.vue", line: 3, column: 6 })) as {
      resolved: { reference: { name: string; kind: string }; resolutions: { confidence: string; symbol: { name: string; file: string } }[] };
    };
    expect(at.resolved.reference).toMatchObject({ name: "UserCard", kind: "value" });
    expect(at.resolved.resolutions[0]).toMatchObject({
      confidence: "high",
      symbol: expect.objectContaining({ name: "UserCard", file: "src/components/UserCard.vue" }),
    });

    const read = (await readSymbol(ctx, { name: "UserCard" })) as { symbol: { name: string; kind: string }; source: string; truncated: boolean };
    expect(read.symbol).toMatchObject({ name: "UserCard", kind: "object" });
    expect(read.source).toContain("defineProps");
    expect(read.truncated).toBe(false);

    const search = (await searchSymbol(ctx, { query: "UserCard" })) as { symbols: { name: string; kind: string; file: string }[] };
    expect(search.symbols).toContainEqual(
      expect.objectContaining({ name: "UserCard", kind: "object", file: "src/components/UserCard.vue" }),
    );
  });
});
