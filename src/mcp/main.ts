#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import type { IndexPipeline } from "../index/pipeline.js";
import { registerProjectSync } from "../projects/registry.js";
import { createLogger } from "../util/log.js";
import { normalizeRoot, projectLabel } from "../util/paths.js";
import { runHook } from "./hooks.js";
import { ProjectRuntime } from "./runtime.js";
import {
  analyzeCalls,
  findReferences,
  getFileStructure,
  getSymbolAt,
  indexStatus,
  searchDocs,
  searchFile,
  searchSymbol,
} from "./tools.js";

declare const __PLUGIN_VERSION__: string | undefined;

const VERSION: string = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "0.1.0-dev";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "hook") {
    const kind = args[1] === "prompt" ? "prompt" : args[1] === "pre-tool" ? "pre-tool" : args[1] === "post-tool" ? "post-tool" : "session-start";
    await runHook(kind, process);
    return;
  }
  if (args[0] === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  await serve();
}

async function serve(): Promise<void> {
  const root = normalizeRoot(process.env.ZCODE_PROJECT_DIR ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  const dataDir = process.env.ZCODE_PLUGIN_DATA ?? process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".zcode-code-index");
  await mkdir(dataDir, { recursive: true });
  const log = createLogger(join(dataDir, "logs", "index.log"), `${projectLabel(root)}`);
  registerProjectSync(dataDir, root);

  // The pipeline opens lazily on the first tool call and stays closed while the
  // user has switched this project's index off in the Index Manager console.
  const runtime = new ProjectRuntime(root, dataDir, log);
  runtime.startWatching();
  process.once("exit", () => runtime.disposeSync());
  process.once("SIGINT", () => process.exit(0));
  process.once("SIGTERM", () => process.exit(0));
  log.info("server started", { root, dataDir: runtime.projectDir, version: VERSION, enabled: runtime.isEnabled() });

  const server = new McpServer({ name: "code-index", version: VERSION });
  const disabledPayload = () => ({
    disabled: true,
    state: "disabled",
    projectRoot: root,
    filesIndexed: 0,
    filesPending: 0,
    filesFailed: 0,
    symbols: 0,
    references: 0,
    message:
      "Code indexing is disabled for this workspace by the user (Index Manager in ZCode). Do not call code-index tools again in this session; use normal grep, file search, Read or Explore instead.",
  });
  const guard = async (work: (pipeline: IndexPipeline) => Promise<unknown>): Promise<CallToolResult> => {
    try {
      const pipeline = await runtime.pipelineForTool();
      if (!pipeline) return json(disabledPayload());
      return json(await work(pipeline));
    } catch (error) {
      log.error("tool failed", { error: describe(error) });
      return { isError: true, content: [{ type: "text", text: describe(error) }] };
    }
  };

  const indexNote =
    " Answers carry an `index` block: while `index.partial` is true some files are still being indexed, so retry or widen the search if a result seems missing. When indexing is disabled for this workspace the result has state \"disabled\"; fall back to normal search tools.";

  const locator = {
    name: z.string().min(1).optional().describe("Declaration name, case-insensitive. Omit only when file + line are given."),
    container: z
      .string()
      .optional()
      .describe("Disambiguates same-named declarations: the enclosing type or namespace, e.g. `FileBasedIndexImpl` or `com.intellij.util.indexing.FileBasedIndexImpl`."),
    file: z.string().optional().describe("Project-relative path of the declaring file, when known."),
    line: z.number().int().positive().optional().describe("1-based line of the declaration, together with `file`."),
    kind: z.string().optional().describe("Restrict to a kind: class, interface, struct, record, enum, method, function, constructor, field, property, variable, constant, ..."),
  };

  server.registerTool(
    "search_symbol",
    {
      title: "Search Symbol Definitions",
      description:
        "Find declarations by name across the workspace (classes, functions, methods, fields, types) with file:line and signature. Prefer this over grep or Explore sweeps whenever a symbol name or fragment is known and the question is where it is declared, what overloads exist, or what a name refers to." +
        indexNote,
      inputSchema: {
        query: z.string().min(1).describe("Symbol name or fragment."),
        mode: z.enum(["auto", "exact", "prefix", "contains"]).optional().describe("auto: exact, then prefix, then substring until enough matches."),
        kind: locator.kind,
        paths: z.array(z.string()).optional().describe("Only these project-relative directories/files."),
        limit: z.number().int().positive().optional().describe("Max results, default 50."),
      },
    },
    (input) => guard((pipeline) => searchSymbol({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_docs",
    {
      title: "Search Documentation",
      description:
        "Keyword search across indexed documentation files (Markdown .md/.markdown/.mdx and plain text .txt) in the workspace, returning matching sections with heading breadcrumbs, line numbers and snippets. Prefer this over grep whenever the question is about requirements, design docs, PRDs, READMEs or other documentation. Whitespace-separated terms are AND-ed within a section by default; quote a phrase to match it verbatim. When no section contains all terms, mode 'auto' (the default) relaxes to sections matching any term, ranked by matched term count and annotated with `matchedTerms`." +
        indexNote,
      inputSchema: {
        query: z.string().min(1).describe("Keywords to search; multiple terms are AND-ed within a section (see mode for partial fallback)."),
        paths: z.array(z.string()).optional().describe("Only these project-relative directories/files."),
        limit: z.number().int().positive().optional().describe("Max matching sections, default 20."),
        mode: z
          .enum(["auto", "all", "any"])
          .optional()
          .describe("auto (default): all terms, falling back to any term when nothing matches all; all: require every term; any: allow partial matches ranked by matched term count."),
      },
    },
    (input) => guard((pipeline) => searchDocs({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "get_file_structure",
    {
      title: "File Outline",
      description:
        "Outline of one source file: every declaration with line ranges, nested by its container, plus signatures and doc lines. For documentation files (.md/.markdown/.mdx/.txt) returns the nested heading outline instead (plain text has no headings). Use it instead of reading a long file just to learn what it declares." +
        indexNote,
      inputSchema: { file: z.string().min(1).describe("Project-relative file path.") },
    },
    (input) => guard((pipeline) => getFileStructure({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "get_symbol_at",
    {
      title: "Symbol At Position",
      description:
        "What sits at a source position: the enclosing declaration, and when the position is on a name or call, the declaration(s) it resolves to with a confidence level. This is go-to-definition." +
        indexNote,
      inputSchema: {
        file: z.string().min(1).describe("Project-relative file path."),
        line: z.number().int().positive().describe("1-based line."),
        column: z.number().int().positive().optional().describe("1-based column, default 1."),
      },
    },
    (input) => guard((pipeline) => getSymbolAt({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "find_references",
    {
      title: "Find References",
      description:
        "Places that use a declaration: call sites, constructor uses, inheritance, annotations and value uses, resolved with import and package awareness rather than string matching. Use for 'where is X used', 'who extends/implements X', 'who constructs X' before any text search. Several declarations may share a name: pass `container`, or `file` + `line`, to pick one." +
        indexNote,
      inputSchema: {
        ...locator,
        limit: z.number().int().positive().optional().describe("Max reference entries, default 100. `filesList` always lists every file."),
      },
    },
    (input) => guard((pipeline) => findReferences({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "analyze_calls",
    {
      title: "Call Hierarchy",
      description:
        "Call hierarchy of a function or method: incoming = who calls it, outgoing = what it calls, expanded `depth` levels with call-site file:line. Prefer this over text search for call-chain and impact questions: it uses resolved call sites, not string matches, so same-named unrelated functions are not mixed in." +
        indexNote,
      inputSchema: {
        ...locator,
        direction: z.enum(["incoming", "outgoing"]).describe("incoming: callers. outgoing: callees."),
        depth: z.number().int().positive().optional().describe("Levels to expand, default 2, max 5."),
        maxNodes: z.number().int().positive().optional().describe("Node budget, default 200."),
      },
    },
    (input) => guard((pipeline) => analyzeCalls({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_file",
    {
      title: "Search Files",
      description:
        "Find files by glob over the workspace's git-aware file listing (.gitignore respected). Patterns without '/' match at any depth (`Foo*.ts`, `*Index*.java`)." +
        indexNote,
      inputSchema: {
        pattern: z.string().min(1).describe("Glob: `**`, `*`, `?`, `[...]`, `{a,b}`."),
        paths: z.array(z.string()).optional().describe("Only these project-relative directories."),
        limit: z.number().int().positive().optional().describe("Max results, default 100."),
      },
    },
    (input) => guard((pipeline) => searchFile({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "index_status",
    {
      title: "Index Status",
      description:
        "State of the workspace code and documentation index: files discovered/indexed/pending, symbol/reference/document-section counts and background progress. Indexing starts automatically with the session when enabled; other code-index tools answer with partial results until filesPending is 0. Returns state \"disabled\" when the user turned the index off for this workspace.",
      inputSchema: {},
    },
    () => guard((pipeline) => indexStatus({ pipeline, projectRoot: root })),
  );

  await server.connect(new StdioServerTransport());
}

function json(value: unknown): CallToolResult {
  // Compact JSON keeps large symbol/doc results from bloating the model's context.
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

main().catch((error: unknown) => {
  // stdout is the MCP channel; startup problems go to stderr so the host can show them.
  process.stderr.write(`code-index server failed to start: ${describe(error)}\n`);
  process.exit(1);
});
