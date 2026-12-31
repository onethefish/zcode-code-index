import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

/**
 * Assembles the installable plugin directory `plugins/zcode-code-index/`:
 * esbuild bundles (MCP server, extension and workers), the tree-sitter WASM assets,
 * and the static manifests, hooks and skills from `plugin/`.
 */
const root = process.cwd();
const outDir = join(root, "plugins", "zcode-code-index");
const manifestPath = join(root, "plugin", ".zcode-plugin", "plugin.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

async function bundle(entry, outfile, extra = {}) {
  await build({
    entryPoints: [join(root, entry)],
    absWorkingDir: root,
    bundle: true,
    platform: "node",
    format: "esm",
    target: ["node24"],
    outfile,
    define: { __PLUGIN_VERSION__: JSON.stringify(manifest.version) },
    // Some dependencies still lazily require() Node builtins; give the ESM output a real require().
    banner: { js: "import { createRequire as __zcodeCreateRequire } from 'node:module'; const require = __zcodeCreateRequire(import.meta.url);" },
    charset: "utf8",
    legalComments: "none",
    logLevel: "warning",
    sourcemap: false,
    minify: false,
    ...extra,
  });
  console.log(`bundled ${entry} -> ${relative(root, outfile)}`);
}

await bundle("src/mcp/main.ts", join(outDir, "mcp-server.mjs"));
await bundle("src/mcp/hook-main.ts", join(outDir, "hook.mjs"));
await bundle("src/index/worker.ts", join(outDir, "index-worker.mjs"));
await bundle("src/extension/main.ts", join(outDir, "extension-main.mjs"));
await bundle("src/admin/summary-worker.ts", join(outDir, "summary-worker.mjs"));
await bundle("src/usage/worker.ts", join(outDir, "usage-worker.mjs"));

// The grammar list comes from the extractor registry so shipped assets cannot drift from code.
const grammarListModule = join(root, "dist", "grammars.mjs");
await build({
  entryPoints: [join(root, "src/extract/grammars.ts")],
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: grammarListModule,
  logLevel: "silent",
});
const { GRAMMAR_FILES } = await import(pathToFileURL(grammarListModule).href);
const grammarDir = join(outDir, "grammars");
await mkdir(grammarDir, { recursive: true });
await copyFile(join(root, "node_modules", "web-tree-sitter", "tree-sitter.wasm"), join(grammarDir, "tree-sitter.wasm"));
for (const grammar of GRAMMAR_FILES) {
  const source = join(root, "node_modules", "tree-sitter-wasms", "out", grammar);
  if (!existsSync(source)) throw new Error(`missing grammar ${grammar}; is tree-sitter-wasms installed?`);
  await copyFile(source, join(grammarDir, grammar));
}
await rm(join(root, "dist"), { recursive: true, force: true });
console.log(`copied ${GRAMMAR_FILES.length} grammars + tree-sitter core`);

const staticFiles = [
  [".zcode-plugin/plugin.json", "plugin/.zcode-plugin/plugin.json"],
  [".mcp.json", "plugin/.mcp.json"],
  ["hooks/hooks.json", "plugin/hooks/hooks.json"],
  ["hooks/run-hook.cmd", "plugin/hooks/run-hook.cmd"],
  ["hooks/advise-session", "plugin/hooks/advise-session"],
  ["hooks/advise-prompt", "plugin/hooks/advise-prompt"],
  ["hooks/advise-tool-pre", "plugin/hooks/advise-tool-pre"],
  ["hooks/advise-tool-post", "plugin/hooks/advise-tool-post"],
  ["extension-view-index-manager.js", "plugin/extension-view-index-manager.js"],
  ["skills/code-index/SKILL.md", "plugin/skills/code-index/SKILL.md"],
  ["agents/code-index-explorer.md", "plugin/agents/code-index-explorer.md"],
  ["README.md", "README.md"],
  ["LICENSE", "LICENSE"],
];
for (const [to, from] of staticFiles) {
  const source = resolve(root, from);
  if (!existsSync(source)) throw new Error(`missing plugin file: ${from}`);
  const destination = join(outDir, to);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

await writeFile(
  join(outDir, "BUILD_INFO.json"),
  `${JSON.stringify({ version: manifest.version, builtAt: new Date().toISOString(), grammars: GRAMMAR_FILES }, null, 2)}\n`,
  "utf8",
);
console.log(`plugin assembled: ${relative(root, outDir)}`);
