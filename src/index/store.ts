import { DatabaseSync } from "node:sqlite";
import type { FileIndexData, RefKind, SymbolKind } from "../extract/types.js";

/** Bump to invalidate every project index (schema or extraction semantics changed). */
export const INDEX_VERSION = "4";

export type FileStatus = "pending" | "indexed" | "skipped" | "error";

export interface FileStamp {
  id: number;
  path: string;
  lang: string;
  size: number;
  mtimeMs: number;
  contentHash: string | null;
  status: FileStatus;
}

export interface SymbolRow {
  id: number;
  fileId: number;
  file: string;
  name: string;
  kind: SymbolKind;
  container: string;
  qualifiedName: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  signature: string;
  hasBody?: boolean;
  doc: string | null;
  modifiers: string[];
}

export interface Counts {
  symbols: number;
  refs: number;
  sections: number;
}

export interface DocSectionRow {
  id: number;
  fileId: number;
  file: string;
  ordinal: number;
  level: number;
  title: string;
  path: string;
  line: number;
  endLine: number;
  contentStartLine: number;
  content: string;
}

export interface PendingFile {
  fileId: number;
  path: string;
  lang: string;
}

export interface RefRow {
  fileId: number;
  file: string;
  name: string;
  kind: RefKind;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  receiver: string;
  container: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL,
  package TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  content_hash TEXT,
  status TEXT NOT NULL,
  error TEXT,
  indexed_at INTEGER
);
CREATE TABLE IF NOT EXISTS symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  kind TEXT NOT NULL,
  container TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  end_col INTEGER NOT NULL,
  signature TEXT NOT NULL,
  doc TEXT,
  modifiers TEXT NOT NULL,
  has_body INTEGER
);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name_lower, name);
CREATE INDEX IF NOT EXISTS symbols_qualified ON symbols(qualified_name);
CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file_id, line);
CREATE TABLE IF NOT EXISTS java_types (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  declared_type TEXT NOT NULL,
  PRIMARY KEY (file_id, line, col)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS refs (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  end_col INTEGER NOT NULL,
  receiver TEXT NOT NULL,
  container TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS refs_name ON refs(name_lower, kind);
CREATE INDEX IF NOT EXISTS refs_file ON refs(file_id, line);
CREATE TABLE IF NOT EXISTS type_uses (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (file_id, name_lower)
);
CREATE INDEX IF NOT EXISTS type_uses_name ON type_uses(name_lower);
CREATE TABLE IF NOT EXISTS imports (
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  items TEXT NOT NULL,
  PRIMARY KEY (file_id, module)
);
CREATE TABLE IF NOT EXISTS doc_sections (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  path TEXT NOT NULL,
  path_lower TEXT NOT NULL,
  line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  content_start_line INTEGER NOT NULL,
  content TEXT NOT NULL,
  content_lower TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_sections_file ON doc_sections(file_id, line);
`;

/**
 * SQLite-backed index of one project. All writes go through short transactions
 * on the owning process; readers in other processes see committed snapshots (WAL).
 */
export class IndexStore {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    // Bulk indexing writes ~1M rows: the automatic checkpoint every 1000 pages made that
    // 5x slower on Windows (measured), so the WAL is checkpointed periodically from the
    // pipeline loop instead (plus once per indexing run), keeping it bounded if a process dies.
    this.db.exec("PRAGMA wal_autocheckpoint = 0");
    this.db.exec("PRAGMA journal_size_limit = 268435456");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA temp_store = MEMORY");
    this.db.exec("PRAGMA cache_size = -65536");
    this.db.exec(SCHEMA);
    // clear() invalidates old rows, but preserves the table definitions.
    const needsBodyColumn = () => !this.db.prepare("PRAGMA table_info(symbols)").all().some(row => row.name === "has_body");
    if (needsBodyColumn()) {
      this.transaction(() => {
        if (needsBodyColumn()) this.db.exec("ALTER TABLE symbols ADD COLUMN has_body INTEGER");
      });
    }
  }

  close(): void {
    this.checkpoint();
    this.db.close();
  }

  /** Changes only when another SQLite connection commits to this database. */
  dataVersion(): number {
    return Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
  }

  /** Folds the WAL back into the database file; a busy result (other process reading) is fine, the next run retries. */
  checkpoint(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // Checkpointing is an optimization, never a reason to fail.
    }
  }

  /** Folds as much of the WAL back as possible without blocking readers (used periodically while indexing). */
  checkpointPassive(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    } catch {
      // Checkpointing is an optimization, never a reason to fail.
    }
  }

  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** Drops every row while keeping the database file (used on version mismatch). */
  clear(): void {
    this.transaction(() => {
      for (const table of ["symbols", "refs", "type_uses", "imports", "doc_sections", "files"]) this.db.exec(`DELETE FROM ${table}`);
    });
  }

  upsertFile(file: { path: string; lang: string; size: number; mtimeMs: number; contentHash?: string | null }): number {
    const result = this.db
      .prepare(
        `INSERT INTO files(path, lang, size, mtime_ms, content_hash, status) VALUES(?, ?, ?, ?, ?, 'pending')
         ON CONFLICT(path) DO UPDATE SET
           lang = excluded.lang, size = excluded.size, mtime_ms = excluded.mtime_ms,
           content_hash = excluded.content_hash, status = 'pending', error = NULL
         RETURNING id`,
      )
      .get(file.path, file.lang, file.size, file.mtimeMs, file.contentHash ?? null) as { id: number };
    return result.id;
  }

  fileStamp(path: string): FileStamp | undefined {
    const row = this.db.prepare("SELECT id, path, lang, size, mtime_ms, content_hash, status FROM files WHERE path = ?").get(path) as
      | Record<string, unknown>
      | undefined;
    return row ? toStamp(row) : undefined;
  }

  fileStamps(): Map<string, FileStamp> {
    const result = new Map<string, FileStamp>();
    const stmt = this.db.prepare("SELECT id, path, lang, size, mtime_ms, content_hash, status FROM files");
    for (const row of stmt.iterate() as Iterable<Record<string, unknown>>) {
      result.set(String(row.path), toStamp(row));
    }
    return result;
  }

  filePathsById(): Map<number, string> {
    const result = new Map<number, string>();
    for (const row of this.db.prepare("SELECT id, path FROM files").iterate() as Iterable<Record<string, unknown>>) {
      result.set(Number(row.id), String(row.path));
    }
    return result;
  }

  fileInfo(fileId: number): { path: string; package: string; lang: string } | undefined {
    return this.db.prepare("SELECT path, package, lang FROM files WHERE id = ?").get(fileId) as
      | { path: string; package: string; lang: string }
      | undefined;
  }

  /** Declarations with that qualified name in a file whose range covers the line (overloads share names). */
  symbolCovering(fileId: number, qualifiedName: string, line: number): SymbolRow | undefined {
    return this.mapSymbols(
      this.db
        .prepare(`${SYMBOL_SELECT} WHERE s.file_id = ? AND s.qualified_name = ? AND s.line <= ? AND s.end_line >= ? ORDER BY s.end_line - s.line LIMIT 1`)
        .all(fileId, qualifiedName, line, line),
    )[0];
  }

  fileByPath(path: string): ({ id: number; package: string; lang: string; status: FileStatus } | undefined) {
    return this.db.prepare("SELECT id, package, lang, status FROM files WHERE path = ?").get(path) as
      | { id: number; package: string; lang: string; status: FileStatus }
      | undefined;
  }

  /** Deletes files and their data; returns how many symbols/refs/sections went with them. */
  removeFiles(ids: number[]): Counts {
    if (ids.length === 0) return { symbols: 0, refs: 0, sections: 0 };
    const placeholders = ids.map(() => "?").join(", ");
    const symbols = (this.db.prepare(`SELECT COUNT(*) AS n FROM symbols WHERE file_id IN (${placeholders})`).get(...ids) as { n: number }).n;
    const refs = (this.db.prepare(`SELECT COUNT(*) AS n FROM refs WHERE file_id IN (${placeholders})`).get(...ids) as { n: number }).n;
    const sections = (this.db.prepare(`SELECT COUNT(*) AS n FROM doc_sections WHERE file_id IN (${placeholders})`).get(...ids) as { n: number }).n;
    const stmt = this.db.prepare("DELETE FROM files WHERE id = ?");
    for (const id of ids) stmt.run(id);
    return { symbols: Number(symbols), refs: Number(refs), sections: Number(sections) };
  }

  pendingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM files WHERE status = 'pending'").get() as { n: number }).n;
  }

  /** Pending files, the prioritized paths first, then the rest in path order. */
  pendingFiles(limit: number, prioritize: readonly string[]): PendingFile[] {
    const rows: PendingFile[] = [];
    if (prioritize.length > 0) {
      const placeholders = prioritize.map(() => "?").join(", ");
      const statement = this.db.prepare(`SELECT id, path, lang FROM files WHERE status = 'pending' AND path IN (${placeholders}) LIMIT ?`);
      for (const row of statement.all(...prioritize, limit) as Record<string, unknown>[]) {
        rows.push({ fileId: Number(row.id), path: String(row.path), lang: String(row.lang) });
      }
    }
    if (rows.length < limit) {
      const exclude = rows.map((row) => row.path);
      const placeholders = exclude.map(() => "?").join(", ");
      const statement = this.db.prepare(
        `SELECT id, path, lang FROM files WHERE status = 'pending'${exclude.length > 0 ? ` AND path NOT IN (${placeholders})` : ""} ORDER BY path LIMIT ?`,
      );
      for (const row of statement.all(...exclude, limit - rows.length) as Record<string, unknown>[]) {
        rows.push({ fileId: Number(row.id), path: String(row.path), lang: String(row.lang) });
      }
    }
    return rows;
  }

  fileStatus(id: number): FileStatus | undefined {
    const row = this.db.prepare("SELECT status FROM files WHERE id = ?").get(id) as { status: FileStatus } | undefined;
    return row?.status;
  }

  markFile(id: number, status: FileStatus, error?: string): void {
    this.db
      .prepare("UPDATE files SET status = ?, error = ?, indexed_at = ? WHERE id = ?")
      .run(status, error ?? null, Date.now(), id);
  }

  /** Puts files that failed in an earlier process back in the queue; each process retries them once. */
  requeueFailed(): number {
    return Number(this.db.prepare("UPDATE files SET status = 'pending' WHERE status = 'error'").run().changes);
  }

  /** Replaces everything indexed for one file and reports the row deltas. Caller wraps in a transaction. */
  replaceFileData(fileId: number, data: FileIndexData, contentHash: string | null): Counts {
    const symbolsBefore = (this.db.prepare("SELECT COUNT(*) AS n FROM symbols WHERE file_id = ?").get(fileId) as { n: number }).n;
    const refsBefore = (this.db.prepare("SELECT COUNT(*) AS n FROM refs WHERE file_id = ?").get(fileId) as { n: number }).n;
    const sectionsBefore = (this.db.prepare("SELECT COUNT(*) AS n FROM doc_sections WHERE file_id = ?").get(fileId) as { n: number }).n;
    const deleteSymbols = this.db.prepare("DELETE FROM symbols WHERE file_id = ?");
    const deleteRefs = this.db.prepare("DELETE FROM refs WHERE file_id = ?");
    const deleteTypeUses = this.db.prepare("DELETE FROM type_uses WHERE file_id = ?");
    const deleteImports = this.db.prepare("DELETE FROM imports WHERE file_id = ?");
    const deleteSections = this.db.prepare("DELETE FROM doc_sections WHERE file_id = ?");
    deleteSymbols.run(fileId);
    this.db.prepare("DELETE FROM java_types WHERE file_id = ?").run(fileId);
    deleteRefs.run(fileId);
    deleteTypeUses.run(fileId);
    deleteImports.run(fileId);
    deleteSections.run(fileId);

    const insertSymbol = this.db.prepare(
      `INSERT INTO symbols(file_id, name, name_lower, kind, container, qualified_name, line, col, end_line, end_col, signature, doc, modifiers, has_body)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertType = this.db.prepare("INSERT OR REPLACE INTO java_types(file_id, line, col, declared_type) VALUES(?, ?, ?, ?)");
    for (const symbol of data.symbols) {
      insertSymbol.run(
        fileId,
        symbol.name,
        symbol.name.toLowerCase(),
        symbol.kind,
        symbol.container,
        symbol.qualifiedName,
        symbol.range.start.line,
        symbol.range.start.column,
        symbol.range.end.line,
        symbol.range.end.column,
        symbol.signature,
        symbol.doc ?? null,
        symbol.modifiers.join(","),
        symbol.hasBody === undefined ? null : Number(symbol.hasBody),
      );
      if (symbol.declaredType) insertType.run(fileId, symbol.range.start.line, symbol.range.start.column, symbol.declaredType);
    }

    const insertRef = this.db.prepare(
      `INSERT INTO refs(file_id, name, name_lower, kind, line, col, end_line, end_col, receiver, container)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // Keyed by the lower-cased name: the table's primary key is (file_id, name_lower), so
    // `Foo` and `foo` in one file must merge instead of violating it and rolling back the batch.
    const typeUses = new Map<string, { name: string; count: number }>();
    let insertedRefs = 0;
    for (const ref of data.refs) {
      // Plain type mentions are numerous and only ever asked per name, so they are
      // aggregated per file instead of stored per occurrence.
      if (ref.kind === "type") {
        const key = ref.name.toLowerCase();
        const entry = typeUses.get(key);
        if (entry) entry.count++;
        else typeUses.set(key, { name: ref.name, count: 1 });
        continue;
      }
      insertedRefs++;
      if (ref.localReceiverType !== undefined) insertType.run(fileId, ref.range.start.line, ref.range.start.column, ref.localReceiverType);
      insertRef.run(
        fileId,
        ref.name,
        ref.name.toLowerCase(),
        ref.kind,
        ref.range.start.line,
        ref.range.start.column,
        ref.range.end.line,
        ref.range.end.column,
        ref.receiver,
        ref.container,
      );
    }
    const insertTypeUse = this.db.prepare("INSERT INTO type_uses(file_id, name, name_lower, count) VALUES(?, ?, ?, ?)");
    for (const [nameLower, { name, count }] of typeUses) insertTypeUse.run(fileId, name, nameLower, count);

    // Several imports from the same package share a primary key. Keep every visible name.
    const imported = new Map<string, Set<string>>();
    for (const imp of data.imports) {
      const items = imported.get(imp.module) ?? new Set<string>();
      for (const item of imp.items) items.add(item);
      imported.set(imp.module, items);
    }
    const insertImport = this.db.prepare("INSERT INTO imports(file_id, module, items) VALUES(?, ?, ?)");
    for (const [module, items] of imported) insertImport.run(fileId, module, JSON.stringify([...items]));

    const insertSection = this.db.prepare(
      `INSERT INTO doc_sections(file_id, ordinal, level, title, title_lower, path, path_lower, line, end_line, content_start_line, content, content_lower)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const sections = data.sections ?? [];
    for (let index = 0; index < sections.length; index++) {
      const section = sections[index]!;
      insertSection.run(
        fileId,
        index,
        section.level,
        section.title,
        section.title.toLowerCase(),
        section.path,
        section.path.toLowerCase(),
        section.line,
        section.endLine,
        section.contentStartLine,
        section.content,
        section.content.toLowerCase(),
      );
    }

    this.db.prepare("UPDATE files SET package = ?, content_hash = ?, status = 'indexed', error = NULL, indexed_at = ? WHERE id = ?").run(
      data.package ?? "",
      contentHash,
      Date.now(),
      fileId,
    );
    return {
      symbols: data.symbols.length - Number(symbolsBefore),
      refs: insertedRefs - Number(refsBefore),
      sections: sections.length - Number(sectionsBefore),
    };
  }

  counts(): { files: number; indexed: number; pending: number; failed: number; symbols: number; refs: number; sections: number } {
    const files = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(status = 'indexed') AS indexed,
                SUM(status = 'pending') AS pending,
                SUM(status = 'error') AS failed
         FROM files`,
      )
      .get() as { total: number; indexed: number | null; pending: number | null; failed: number | null };
    const symbols = (this.db.prepare("SELECT COUNT(*) AS n FROM symbols").get() as { n: number }).n;
    const refs = (this.db.prepare("SELECT COUNT(*) AS n FROM refs").get() as { n: number }).n;
    const sections = (this.db.prepare("SELECT COUNT(*) AS n FROM doc_sections").get() as { n: number }).n;
    return {
      files: Number(files.total),
      indexed: Number(files.indexed ?? 0),
      pending: Number(files.pending ?? 0),
      failed: Number(files.failed ?? 0),
      symbols,
      refs,
      sections,
    };
  }

  /** Every section of one documentation file, in document order. */
  docSectionsInFile(fileId: number): DocSectionRow[] {
    return this.mapDocSections(
      this.db.prepare(`${DOC_SECTION_SELECT} WHERE s.file_id = ? ORDER BY s.line, s.ordinal`).all(fileId),
    );
  }

  /**
   * Sections whose title, heading breadcrumb or body contains the given terms
   * (terms must already be lower-cased). `match: "all"` requires every term,
   * `match: "any"` returns sections containing at least one. Optional path
   * prefixes narrow in SQL.
   */
  searchDocSections(termsLower: string[], prefixes: string[] = [], match: "all" | "any" = "all"): DocSectionRow[] {
    if (termsLower.length === 0) return [];
    const conditions = termsLower
      .map(() => "(instr(s.title_lower, ?) > 0 OR instr(s.path_lower, ?) > 0 OR instr(s.content_lower, ?) > 0)")
      .join(match === "any" ? " OR " : " AND ");
    const parameters: string[] = termsLower.flatMap((term) => [term, term, term]);
    let filter = "";
    if (prefixes.length > 0) {
      filter = ` AND (${prefixes.map(() => "(f.path = ? OR f.path LIKE ? ESCAPE '\\')").join(" OR ")})`;
      for (const prefix of prefixes) parameters.push(prefix, `${escapeLike(prefix)}/%`);
    }
    return this.mapDocSections(
      this.db
        .prepare(`${DOC_SECTION_SELECT} WHERE (${conditions})${filter} ORDER BY f.path, s.line, s.ordinal`)
        .all(...parameters),
    );
  }

  symbolsByNameLower(nameLower: string): SymbolRow[] {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.name_lower = ? ORDER BY length(s.name), s.qualified_name`).all(nameLower));
  }

  symbolsByNamePrefix(prefixLower: string, limit: number): SymbolRow[] {
    return this.mapSymbols(
      this.db
        .prepare(`${SYMBOL_SELECT} WHERE s.name_lower >= ? AND s.name_lower < ? ORDER BY s.name_lower, length(s.name), s.qualified_name LIMIT ?`)
        .all(prefixLower, prefixLower + "\uffff", limit),
    );
  }

  symbolsByNameInfix(infixLower: string, limit: number): SymbolRow[] {
    return this.mapSymbols(
      this.db
        .prepare(`${SYMBOL_SELECT} WHERE instr(s.name_lower, ?) > 0 ORDER BY length(s.name), s.qualified_name LIMIT ?`)
        .all(infixLower, limit),
    );
  }

  symbolsInFile(fileId: number): SymbolRow[] {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.file_id = ? ORDER BY s.line, s.col`).all(fileId));
  }

  symbolById(id: number): SymbolRow | undefined {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.id = ?`).all(id))[0];
  }

  symbolsByQualifiedName(qualifiedName: string): SymbolRow[] {
    return this.mapSymbols(this.db.prepare(`${SYMBOL_SELECT} WHERE s.qualified_name = ?`).all(qualifiedName));
  }

  javaTypeAt(position: { fileId: number; line: number; column: number }): string | undefined {
    return this.db.prepare("SELECT declared_type FROM java_types WHERE file_id = ? AND line = ? AND col = ?")
      .get(position.fileId, position.line, position.column)?.declared_type as string | undefined;
  }

  heritageOf(type: SymbolRow): RefRow[] {
    return this.mapRefs(this.db.prepare(
      `${REF_SELECT} WHERE r.file_id = ? AND r.container = ? AND r.kind IN ('extends', 'implements')`,
    ).all(type.fileId, type.qualifiedName));
  }

  refsByName(nameLower: string, kinds: RefKind[]): RefRow[] {
    if (kinds.length === 0) return [];
    const placeholders = kinds.map(() => "?").join(", ");
    return this.mapRefs(
      this.db.prepare(`${REF_SELECT} WHERE r.name_lower = ? AND r.kind IN (${placeholders}) ORDER BY r.file_id, r.line`).all(nameLower, ...kinds),
    );
  }

  refsInFileRange(fileId: number, startLine: number, endLine: number): RefRow[] {
    return this.mapRefs(
      this.db.prepare(`${REF_SELECT} WHERE r.file_id = ? AND r.line >= ? AND r.line <= ? ORDER BY r.line, r.col`).all(fileId, startLine, endLine),
    );
  }

  /** Filter before limiting: overloads may share both a qualified name and a line. */
  outgoingCallSites(symbol: SymbolRow, limit = -1): RefRow[] {
    return this.mapRefs(this.db.prepare(
      `${REF_SELECT} WHERE r.file_id = ? AND r.container = ? AND r.kind IN ('call', 'new')
        AND (r.line, r.col) >= (?, ?) AND (r.line, r.col) < (?, ?)
        ORDER BY r.line, r.col LIMIT ?`,
    ).all(symbol.fileId, symbol.qualifiedName, symbol.line, symbol.column, symbol.endLine, symbol.endColumn, limit));
  }

  refsInFile(fileId: number): RefRow[] {
    return this.mapRefs(this.db.prepare(`${REF_SELECT} WHERE r.file_id = ? ORDER BY r.line, r.col`).all(fileId));
  }

  typeUsesByName(nameLower: string): { fileId: number; file: string; count: number }[] {
    return (this.db
      .prepare("SELECT t.file_id, f.path AS file, t.count FROM type_uses t JOIN files f ON f.id = t.file_id WHERE t.name_lower = ? ORDER BY t.count DESC")
      .all(nameLower) as { file_id: number; file: string; count: number }[]).map((row) => ({ fileId: Number(row.file_id), file: row.file, count: Number(row.count) }));
  }

  importsOfFile(fileId: number): { module: string; items: string[] }[] {
    const rows = this.db.prepare("SELECT module, items FROM imports WHERE file_id = ?").all(fileId) as { module: string; items: string }[];
    return rows.map((row) => {
      let items: string[] = [];
      try {
        const parsed: unknown = JSON.parse(row.items);
        if (Array.isArray(parsed)) items = parsed.filter((item): item is string => typeof item === "string");
      } catch {
        items = [];
      }
      return { module: row.module, items };
    });
  }

  /** Files whose relative path starts with one of the prefixes (posix separators). */
  filePaths(prefixes: string[]): string[] {
    if (prefixes.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT path FROM files WHERE ${prefixes.map(() => "path LIKE ? ESCAPE '\\'").join(" OR ")} ORDER BY path`)
      .all(...prefixes.map((prefix) => `${escapeLike(prefix)}%`)) as { path: string }[];
    return rows.map((row) => row.path);
  }

  private mapSymbols(statements: unknown[]): SymbolRow[] {
    return (statements as Record<string, unknown>[]).map((row) => ({
      id: Number(row.id),
      fileId: Number(row.file_id),
      file: String(row.file),
      name: String(row.name),
      kind: row.kind as SymbolKind,
      container: String(row.container),
      qualifiedName: String(row.qualified_name),
      line: Number(row.line),
      column: Number(row.col),
      endLine: Number(row.end_line),
      endColumn: Number(row.end_col),
      signature: String(row.signature),
      hasBody: row.has_body == null ? undefined : row.has_body === 1,
      doc: (row.doc as string | null) ?? null,
      modifiers: String(row.modifiers).split(",").filter(Boolean),
    }));
  }

  private mapRefs(statements: unknown[]): RefRow[] {
    return (statements as Record<string, unknown>[]).map((row) => ({
      fileId: Number(row.file_id),
      file: String(row.file),
      name: String(row.name),
      kind: row.kind as RefKind,
      line: Number(row.line),
      column: Number(row.col),
      endLine: Number(row.end_line),
      endColumn: Number(row.end_col),
      receiver: String(row.receiver),
      container: String(row.container),
    }));
  }

  private mapDocSections(statements: unknown[]): DocSectionRow[] {
    return (statements as Record<string, unknown>[]).map((row) => ({
      id: Number(row.id),
      fileId: Number(row.file_id),
      file: String(row.file),
      ordinal: Number(row.ordinal),
      level: Number(row.level),
      title: String(row.title),
      path: String(row.path),
      line: Number(row.line),
      endLine: Number(row.end_line),
      contentStartLine: Number(row.content_start_line),
      content: String(row.content),
    }));
  }
}

const SYMBOL_SELECT = `SELECT s.id, s.file_id, f.path AS file, s.name, s.kind, s.container, s.qualified_name, s.line, s.col, s.end_line, s.end_col, s.signature, s.doc, s.modifiers, s.has_body
                       FROM symbols s JOIN files f ON f.id = s.file_id`;
const REF_SELECT = `SELECT r.file_id, f.path AS file, r.name, r.kind, r.line, r.col, r.end_line, r.end_col, r.receiver, r.container
                    FROM refs r JOIN files f ON f.id = r.file_id`;
const DOC_SECTION_SELECT = `SELECT s.id, s.file_id, f.path AS file, s.ordinal, s.level, s.title, s.path, s.line, s.end_line, s.content_start_line, s.content
                            FROM doc_sections s JOIN files f ON f.id = s.file_id`;

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function toStamp(row: Record<string, unknown>): FileStamp {
  return {
    id: Number(row.id),
    path: String(row.path),
    lang: String(row.lang),
    size: Number(row.size),
    mtimeMs: Number(row.mtime_ms),
    contentHash: (row.content_hash as string | null) ?? null,
    status: row.status as FileStatus,
  };
}

