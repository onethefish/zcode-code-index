#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { IndexPipeline } from "../index/pipeline.js";
import { createLogger } from "../util/log.js";
import { normalizeRoot, projectKey, projectLabel } from "../util/paths.js";
import { runHook } from "./hooks.js";
import {
  analyzeCalls,
  findReferences,
  getFileStructure,
  getSymbolAt,
  indexStatus,
  searchFile,
  searchSymbol,
  type ToolContext,
} from "./tools.js";

declare const __PLUGIN_VERSION__: string | undefined;

const VERSION: string = typeof __PLUGIN_VERSION__ === "string" ? __PLUGIN_VERSION__ : "0.1.0-dev";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "hook") {
    await runHook(args[1] === "prompt" ? "prompt" : "session-start", process);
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
  const projectDir = join(dataDir, "projects", projectKey(root));
  await mkdir(projectDir, { recursive: true });
  await registerProject(dataDir, root);

  const pipeline = await IndexPipeline.open({ root, storePath: join(projectDir, "index.sqlite"), lockPath: join(projectDir, "index.lock"), log });
  process.once("exit", () => pipeline.disposeSync());
  process.once("SIGINT", () => process.exit(0));
  process.once("SIGTERM", () => process.exit(0));
  const ctx: ToolContext = { pipeline, projectRoot: root };
  log.info("server started", { root, dataDir: projectDir, version: VERSION });

  const server = new McpServer({ name: "code-index", version: VERSION });
  const guard = async (work: () => Promise<unknown>): Promise<CallToolResult> => {
    try {
      return json(await work());
    } catch (error) {
      log.error("tool failed", { error: describe(error) });
      return { isError: true, content: [{ type: "text", text: describe(error) }] };
    }
  };

  const indexNote =
    " Answers carry an `index` block: while `index.partial` is true some files are still being indexed, so retry or widen the search if a result seems missing.";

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
    (input) => guard(() => searchSymbol(ctx, input)),
  );

  server.registerTool(
    "get_file_structure",
    {
      title: "File Outline",
      description:
        "Outline of one source file: every declaration with line ranges, nested by its container, plus signatures and doc lines. Use it instead of reading a long file just to learn what it declares." +
        indexNote,
      inputSchema: { file: z.string().min(1).describe("Project-relative file path.") },
    },
    (input) => guard(() => getFileStructure(ctx, input)),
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
    (input) => guard(() => getSymbolAt(ctx, input)),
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
    (input) => guard(() => findReferences(ctx, input)),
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
    (input) => guard(() => analyzeCalls(ctx, input)),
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
    (input) => guard(() => searchFile(ctx, input)),
  );

  server.registerTool(
    "index_status",
    {
      title: "Index Status",
      description:
        "State of the workspace code index: files discovered/indexed/pending, symbol counts and background progress. Indexing starts automatically with the session; other code-index tools answer with partial results until filesPending is 0.",
      inputSchema: {},
    },
    () => guard(() => indexStatus(ctx)),
  );

  await server.connect(new StdioServerTransport());
}

async function registerProject(dataDir: string, root: string): Promise<void> {
  const registry = join(dataDir, "projects.jsonl");
  const line = `${JSON.stringify({ key: projectKey(root), root, label: projectLabel(root), lastOpened: new Date().toISOString() })}\n`;
  try {
    const existing = await readFile(registry, "utf8").catch(() => "");
    const entries = existing.split("\n").filter(Boolean).map((entry) => {
      try {
        return JSON.parse(entry) as { key?: string; root?: string; lastOpened?: string };
      } catch {
        return undefined;
      }
    });
    const key = projectKey(root);
    const kept = entries.filter((entry) => entry && entry.key !== key).map((entry) => JSON.stringify(entry));
    await writeFile(registry, `${kept.length > 0 ? `${kept.join("\n")}\n` : ""}${line}`, "utf8");
  } catch {
    // The registry is a convenience for humans; indexing does not depend on it.
  }
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 1) }] };
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

main().catch((error: unknown) => {
  // stdout is the MCP channel; startup problems go to stderr so the host can show them.
  process.stderr.write(`code-index server failed to start: ${describe(error)}\n`);
  process.exit(1);
});
