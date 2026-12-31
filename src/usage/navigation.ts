import { posix, win32 } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { HOST_TOOLS, PREFIXES, turnKey } from "./common.js";

// The only link to the opt-in database is a pseudonymous turn and its recorded callback times.
export type Observations = Map<string, { at: number; outcome: string; scope: string }[]>;
type Row = Record<string, SQLOutputValue>;
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

function pathKey(value: unknown, directory: unknown) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return;
  const base = typeof directory === "string" ? directory : "";
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i;
  if (windows.test(value)) return win32.normalize(value).toLowerCase();
  if (/^[a-z]:|^\\|^\/\//i.test(value)) return;
  if (posix.isAbsolute(value)) return posix.normalize(value);
  if (value.split(/[\\/]/).includes("..")) return;
  if (windows.test(base)) return win32.join(base, value).toLowerCase();
  if (posix.isAbsolute(base)) return posix.join(base, value);
}

// Project only locations and numeric range evidence from tool parts. Never return a serialized
// part, Read content, source, signature, error text or prompt across the SQLite boundary.
// ZCode's text Read prefixes each returned line with its number and a tab. Split inside SQLite
// using an escaped control character, rejecting collisions, gaps, banners and clipped output.
const query = String.raw`
  WITH calls AS MATERIALIZED (
    SELECT t.tool_call_id AS call, t.tool_name AS tool, t.turn_id AS turn, t.started_at AS start,
      t.completed_at AS finish, t.output_bytes AS bytes, s.directory AS dir,
      p.data ->> '$.state.input.limit' AS lim, p.data ->> '$.state.input.offset' AS off,
      p.data ->> '$.state.input.file_path' AS requested,
      p.data ->> '$.state.metadata.readFileState.path' AS actual,
      p.data ->> '$.state.output' AS result,
      count(*) OVER (PARTITION BY t.tool_call_id) AS copies
    FROM part p CROSS JOIN tool_usage t ON t.session_id=p.session_id AND t.tool_call_id=(p.data ->> '$.callID')
      JOIN session s ON s.id=p.session_id
    WHERE p.session_id=? AND t.turn_id IN (SELECT value FROM json_each(?))
      AND t.started_at>=? AND t.completed_at BETWEEN t.started_at AND ?
      AND t.tool_name IN (?,?,?,?,?) AND t.status='completed' AND t.truncated=0
      AND length(CAST(p.data AS BLOB))<=1048576 AND json_valid(p.data)
      AND p.data ->> '$.type'='tool' AND p.data ->> '$.tool'=t.tool_name
      AND p.data ->> '$.state.status'='completed'
      AND coalesce(p.data ->> '$.state.metadata.serialization.truncated',0)=0
  ), numbered AS (
    SELECT c.call, l.key AS idx, substr(l.value,1,instr(l.value,char(9))-1) AS prefix
    FROM calls c JOIN json_each('[' || replace(json_quote(replace(rtrim(c.result,char(10)),char(10),char(1))),'\u0001','","') || ']') l
    WHERE c.tool='Read' AND c.copies=1 AND typeof(c.result)='text'
      AND instr(c.result,char(1))=0 AND instr(c.result,'\u0001')=0
  ), ranges AS (
    SELECT call, min(cast(prefix AS INTEGER)) AS first, max(cast(prefix AS INTEGER)) AS last
    FROM numbered GROUP BY call
    HAVING min(cast(prefix AS INTEGER)-idx)=max(cast(prefix AS INTEGER)-idx)
      AND min(trim(prefix)=printf('%d',cast(prefix AS INTEGER)))=1
  )
  SELECT c.call,c.turn,c.tool,c.start,c.finish,c.bytes,c.dir,c.lim,c.off,c.requested,c.actual,r.first,r.last,
    CASE WHEN c.tool<>'Read' AND json_valid(c.result) THEN json_object(
      'file',c.result ->> '$.file','outline',json_array_length(c.result,'$.outline'),
      'ambiguous',c.result ->> '$.error'='Ambiguous declaration.',
      'source',length(trim(c.result ->> '$.source'))>0,
      'startLine',c.result ->> '$.startLine','endLine',c.result ->> '$.endLine',
      'locations',(SELECT json_group_array(json_object(
        'name',j.value ->> '$.name','kind',j.value ->> '$.kind','file',j.value ->> '$.file',
        'line',j.value ->> '$.line','endLine',j.value ->> '$.endLine','column',j.value ->> '$.column',
        'body',json_type(j.value,'$.hasBody')='true'))
        FROM json_each(CASE WHEN json_type(c.result,'$.candidates')='array' THEN c.result -> '$.candidates'
          ELSE json_array(c.result -> '$.symbol') END) j WHERE j.type='object' AND j.key<8)
    ) END AS info
  FROM calls c LEFT JOIN ranges r ON c.call=r.call WHERE c.copies=1 ORDER BY c.start,c.finish
`;

type Location = { file: string; line: number; column: number; endLine: number; name: string; kind: string; body: number };
type Info = {
  file: string; outline: number; ambiguous: number; source: number; startLine: number; endLine: number; locations: Location[];
};

function volume() {
  return { calls: 0, measured: 0, bytes: null as number | null };
}

function countRead(target: ReturnType<typeof volume>, bytes: unknown) {
  target.calls++;
  if (typeof bytes === "number" && bytes >= 0) {
    target.measured++;
    target.bytes = (target.bytes ?? 0) + bytes;
  }
}

export function navigationUsage(db: DatabaseSync, from: number, now: number, sessions: Map<string, string[]>,
    salt: string, observations: Observations) {
  const stats = {
    ambiguous: 0, candidates: 0, retried: 0, withBody: 0, covered: 0, overlapping: 0,
    outlines: 0, sameFile: 0, limited: 0, verifiedReads: 0, unreadable: 0,
    afterOutline: volume(), coveringReads: volume(),
  };
  const statement = db.prepare(query);
  const names = PREFIXES.flatMap(p => [p + "read_symbol", p + "get_file_structure"]);
  for (const [session, turns] of sessions) {
    const byTurn = new Map<string, Row[]>();
    for (const row of statement.iterate(session, JSON.stringify(turns), from, now, "Read", ...names)) {
      const turn = String(row.turn);
      const rows = byTurn.get(turn) ?? [];
      rows.push(row);
      byTurn.set(turn, rows);
    }
    for (const [turn, rows] of byTurn) {
      const events = observations.get(turnKey(salt, session, turn)!)!.slice();
      const ambiguities: { finish: number; scope: string; targets: Location[]; retried: boolean; overlap: boolean; covered: boolean }[] = [];
      const outlines: { finish: number; path: string; read: boolean }[] = [];
      for (const row of rows) {
        const start = Number(row.start), finish = Number(row.finish);
        if (row.tool === "Read") {
          const path = pathKey(row.actual ?? row.requested, row.dir);
          const { first, last, off, lim } = row;
          if (!path || (row.requested != null && pathKey(row.requested, row.dir) !== path) ||
              !positive(first) || !positive(last) || last < first || (off != null && off !== first) ||
              (lim != null && (!positive(lim) || last - first + 1 > lim))) {
            stats.unreadable++;
            continue;
          }
          stats.verifiedReads++;
          let follows = false, covers = false;
          for (const outline of outlines) {
            if (start <= outline.finish || outline.path !== path) continue;
            follows = true;
            if (outline.read) continue;
            outline.read = true;
            stats.sameFile++;
            if (positive(lim)) stats.limited++;
          }
          if (follows) countRead(stats.afterOutline, row.bytes);
          for (const a of ambiguities) {
            if (start <= a.finish) continue;
            for (const target of a.targets) {
              if (!target.body || target.file !== path || first > target.endLine || last < target.line) continue;
              if (!a.overlap) stats.overlapping++;
              a.overlap = true;
              if (first > target.line || last < target.endLine) continue;
              covers = true;
              if (!a.covered) stats.covered++;
              a.covered = true;
            }
          }
          if (covers) countRead(stats.coveringReads, row.bytes);
          continue;
        }
        if (typeof row.info !== "string") continue;
        const info: Info = JSON.parse(row.info);
        const structure = HOST_TOOLS.get(String(row.tool)) === "get_file_structure";
        const outcome = structure ? "hit" : info.ambiguous ? "ambiguous" : info.source ? "source" : null;
        // A callback is evidence for at most one host call, including parallel same-tool calls.
        const matches = events.filter(e => e.outcome === outcome && e.at >= start && e.at <= finish);
        if (!matches.length || matches.some(e => e.scope !== matches[0].scope)) continue;
        const { scope } = matches[0];
        events.splice(events.indexOf(matches[0]), 1);
        if (structure) {
          const path = pathKey(info.file, row.dir);
          if (!path || !positive(info.outline)) continue;
          outlines.push({ path, finish, read: false });
          stats.outlines++;
          continue;
        }
        const targets = info.locations.flatMap(item => {
          const file = pathKey(item.file, row.dir);
          return file && positive(item.line) && positive(item.endLine) && item.endLine >= item.line &&
            positive(item.column) && typeof item.name === "string" && typeof item.kind === "string" ? [{ ...item, file }] : [];
        });
        if (info.ambiguous) {
          stats.ambiguous++;
          if (!targets.length) continue;
          stats.candidates++;
          if (targets.some(t => t.body)) stats.withBody++;
          ambiguities.push({ finish, scope, targets, retried: false, covered: false, overlap: false });
        } else if (info.source && targets.length === 1) {
          const s = targets[0];
          if (s.line !== info.startLine || !positive(info.endLine) || info.endLine < s.line || info.endLine > s.endLine) continue;
          for (const a of ambiguities) {
            if (a.retried || scope !== a.scope || start <= a.finish) continue;
            if (a.targets.some(t => t.file === s.file && t.line === s.line && t.column === s.column &&
                t.endLine === s.endLine && t.name === s.name && t.kind === s.kind)) {
              a.retried = true;
              stats.retried++;
            }
          }
        }
      }
    }
  }
  return stats;
}
