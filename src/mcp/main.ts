#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import type { IndexPipeline } from "../index/pipeline.js";
import { registerProjectSync } from "../projects/registry.js";
import type { Tool } from "../usage/common.js";
import { UsageRecorder } from "../usage/store.js";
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
  readSymbol,
  searchDocs,
  searchFile,
  searchSymbol,
  searchText,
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

  // Start an enabled workspace before the first tool request, also on CLI hosts
  // that do not expose desktop workbench events.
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
  const usage = new UsageRecorder(dataDir);
  const guard = async (tool: Tool, meta: unknown, work: (pipeline: IndexPipeline) => Promise<unknown>): Promise<CallToolResult> => {
    const finish = usage.begin(tool, meta);
    const json = (value: unknown): CallToolResult => {
      const text = JSON.stringify(value);
      finish?.(value, text);
      return { content: [{ type: "text", text }] };
    };
    try {
      const pipeline = await runtime.pipelineForTool();
      if (!pipeline) return json(disabledPayload());
      const result = await work(pipeline);
      return json(runtime.isEnabled() ? result : disabledPayload());
    } catch (error) {
      if (!runtime.isEnabled()) return json(disabledPayload());
      log.error("tool failed", { error: describe(error) });
      const text = describe(error);
      finish?.(undefined, text, true);
      return { isError: true, content: [{ type: "text", text }] };
    }
  };

  // The `index` block every result carries is explained once, in index_status; repeating
  // it in every description costs context on each turn of every session.
  const locator = {
    name: z.string().min(1).optional().describe("Declaration name, case-insensitive. Omit only when file + line are given."),
    container: z
      .string()
      .optional()
      .describe("Disambiguates same-named declarations: the enclosing type or namespace, e.g. `FileBasedIndexImpl` or `com.intellij.util.indexing.FileBasedIndexImpl`."),
    file: z.string().optional().describe("Declaring file path, including an absolute path returned for multi-root projects."),
    line: z.number().int().positive().optional().describe("1-based line of the declaration, together with `file`."),
    kind: z.string().optional().describe("Restrict to a kind: class, interface, struct, record, enum, method, function, constructor, field, property, variable, constant, ..."),
  };

  const maxChars = z.number().int().min(512).max(24000).optional().describe("Compact JSON character budget including metadata, default 8000.");
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  server.registerTool(
    "read_symbol",
    {
      title: "Read Symbol Source",
      description:
        "Read one verified declaration by name + container or file + 1-based line. On ambiguity check hasBody, receiver and signature, then pass retry if suitable. From outlines pick file + line + column. Check truncated and startLine/endLine.",
      annotations: readOnly,
      inputSchema: {
        ...locator,
        column: z.number().int().positive().optional().describe("1-based column with file + line for declarations on the same line."),
        includeCalls: z.boolean().optional().describe("Also show up to 8 direct outgoing targets of a method, function or constructor with call sites and confidence. Default false. Static, may miss calls. Check calls.truncated."),
        maxLines: z.number().int().positive().max(400).optional().describe("Maximum source lines, default 120."),
        maxChars,
      },
    },
    (input, ctx) => guard("read_symbol", ctx.mcpReq._meta, (pipeline) => readSymbol({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_text",
    {
      title: "Search Project Text",
      description:
        "Literal search of listed UTF-8 files including strings, config, SQL, UI labels and code text. Returns first hit per line with 1-based line/column. Up to 5000 files or 64 MiB. paths are existing file/directory prefixes (relative to each root), not globs. On empty matches, read hint and pathMiss and retry once with corrected/wider paths or search_symbol before falling back to shell grep.",
      annotations: readOnly,
      inputSchema: {
        query: z.string().min(1).max(256).describe("Single-line literal, without regex syntax."),
        paths: z.array(z.string().min(1)).max(100).optional().describe("File or directory prefixes. Relative paths apply to every root; <source folder>/<subpath> or an absolute path selects one multi-root source."),
        extensions: z.array(z.string().regex(/^\.?[\w-]+(?:\.[\w-]+)*$/)).max(64).optional().describe("File extensions, e.g. ['sql','vue','yml']."),
        caseSensitive: z.boolean().optional().describe("Default false."),
        limit: z.number().int().positive().optional().describe("Maximum matching lines, default 30, capped at 200."),
        context: z.number().int().optional().describe("Lines before and after a hit, default 0. Integers clamped to 0–5. adjusted reports effective limits when changed."),
        maxChars: z.number().int().min(512).optional().describe("Compact JSON character budget, default 8000, capped at 24000."),
      },
    },
    (input, ctx) => guard("search_text", ctx.mcpReq._meta, (pipeline) => searchText({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_symbol",
    {
      title: "Search Symbol Definitions",
      description:
        "Find declarations by name across the workspace (classes, functions, methods, fields, types) with file:line and signature. Use before grep or Explore when a name or fragment is known: where it is declared, which overloads exist, what a name refers to. Hits are ranked by relevance; their `container` comes without the package prefix and is accepted as-is by find_references / analyze_calls.",
      inputSchema: {
        query: z.string().min(1).describe("Symbol name or fragment."),
        mode: z.enum(["auto", "exact", "prefix", "contains"]).optional().describe("auto: exact, then prefix, then substring until enough matches."),
        kind: locator.kind,
        paths: z.array(z.string()).optional().describe("Only these project-relative directories/files."),
        limit: z.number().int().positive().optional().describe("Max hits, default 30, ranked by relevance; raise only if `truncated` hides what you need."),
      },
    },
    (input, ctx) => guard("search_symbol", ctx.mcpReq._meta, (pipeline) => searchSymbol({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_docs",
    {
      title: "Search Documentation",
      description:
        "Keyword search over indexed documentation (Markdown .md/.markdown/.mdx, plain text .txt): matching sections with heading path, line range and up to three matching lines each. Use before grep for requirements, design docs, PRDs, READMEs. Terms are AND-ed within a section; quote a phrase to match it verbatim. Results are capped in size: narrow with `paths` or fewer terms.",
      inputSchema: {
        query: z.string().min(1).describe("Keywords to search; multiple terms are AND-ed within a section (see mode for partial fallback)."),
        paths: z.array(z.string()).optional().describe("Only these project-relative directories/files."),
        limit: z.number().int().positive().optional().describe("Max sections, default 15."),
        mode: z
          .enum(["auto", "all", "any"])
          .optional()
          .describe("auto (default): all terms, falling back to any term when nothing matches all; all: every term only, plus `partialMatches` when nothing matches; any: partial matches ranked by matched term count."),
      },
    },
    (input, ctx) => guard("search_docs", ctx.mcpReq._meta, (pipeline) => searchDocs({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "get_file_structure",
    {
      title: "File Outline",
      description:
        "Map an unfamiliar file with detail=minimal before tracing a workflow. Verify methods via read_symbol or nearby lines with Read offset/limit. Documents return headings.",
      inputSchema: {
        file: z.string().min(1).describe("Path of the file."),
        detail: z.enum(["full", "minimal"]).optional().describe("Default full includes signature and doc. Minimal keeps names, kinds and line ranges."),
        kinds: z.array(z.string().min(1)).optional().describe("Source kinds to retain with their containers, e.g. ['method']."),
      },
    },
    (input, ctx) => guard("get_file_structure", ctx.mcpReq._meta, (pipeline) => getFileStructure({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "get_symbol_at",
    {
      title: "Symbol At Position",
      description:
        "Go-to-definition: the declaration enclosing a source position and, when the position is on a name or call, the declaration(s) it resolves to with a confidence level.",
      inputSchema: {
        file: z.string().min(1).describe("Project-relative file path."),
        line: z.number().int().positive().describe("1-based line."),
        column: z.number().int().positive().optional().describe("1-based column, default 1."),
      },
    },
    (input, ctx) => guard("get_symbol_at", ctx.mcpReq._meta, (pipeline) => getSymbolAt({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "find_references",
    {
      title: "Find References",
      description:
        "Usages of a declaration: call sites, constructor uses, inheritance, annotations and value uses, resolved with import and package awareness rather than text matching. Use for 'where is X used', 'who extends/implements/constructs X' before any text search. Several declarations may share a name: pass `container`, or `file` + `line`, to pick one.",
      inputSchema: {
        ...locator,
        limit: z.number().int().positive().optional().describe("Max reference entries, default 100. `filesList` always lists every file."),
      },
    },
    (input, ctx) => guard("find_references", ctx.mcpReq._meta, (pipeline) => findReferences({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "analyze_calls",
    {
      title: "Call Hierarchy",
      description:
        "Static call hierarchy with file:line and confidence per call site. Start with depth 1, maxNodes 12. If you also need method source and direct callees, use read_symbol with includeCalls instead. Unresolved calls may be missing.",
      inputSchema: {
        ...locator,
        direction: z.enum(["incoming", "outgoing"]).describe("incoming: callers. outgoing: callees."),
        depth: z.number().int().positive().optional().describe("Levels to expand, default 2, max 5."),
        maxNodes: z.number().int().positive().optional().describe("Node budget including root and leaves, default 200, max 1000."),
      },
    },
    (input, ctx) => guard("analyze_calls", ctx.mcpReq._meta, (pipeline) => analyzeCalls({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "search_file",
    {
      title: "Search Files",
      description:
        "Find files by glob over the workspace's git-aware file listing (.gitignore respected; case-insensitive on Windows). Patterns without '/' match at any depth (`Foo*.ts`, `*Index*.java`). Results are grouped by folder: the full path is `dir` + '/' + file name.",
      inputSchema: {
        pattern: z.string().min(1).describe("Glob: `**`, `*`, `?`, `[...]`, `{a,b}`."),
        paths: z.array(z.string()).optional().describe("Only these project-relative directories."),
        limit: z.number().int().positive().optional().describe("Max files, default 100."),
      },
    },
    (input, ctx) => guard("search_file", ctx.mcpReq._meta, (pipeline) => searchFile({ pipeline, projectRoot: root }, input)),
  );

  server.registerTool(
    "index_status",
    {
      title: "Index Status",
      description:
        "State of the workspace code and documentation index: files discovered/indexed/pending, symbol/reference/document-section counts and background progress. Every code-index result carries an `index` block: while `index.partial` is true some files are still being indexed, so retry or widen the search if a result seems missing. Indexing starts automatically with the session when enabled. Returns state \"disabled\" when the user turned the index off for this workspace; then fall back to normal search tools.",
      inputSchema: {},
    },
    (_input, ctx) => guard("index_status", ctx.mcpReq._meta, (pipeline) => indexStatus({ pipeline, projectRoot: root })),
  );

  await server.connect(new StdioServerTransport());
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

main().catch((error: unknown) => {
  // stdout is the MCP channel; startup problems go to stderr so the host can show them.
  process.stderr.write(`code-index server failed to start: ${describe(error)}\n`);
  process.exit(1);
});
