import { DatabaseSync } from 'node:sqlite';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

type Query = { dirs: string[]; threadId: string; turnId: string; fromMs: number; toMs: number };
type Row = { ts: number; target: string; body: string; exact: number };
type Evidence = { category: string; scope: 'exact turn' | 'same thread'; count: number };
export type LogSummary = { status: 'checked' | 'unavailable'; evidence: Evidence[] };
const patterns: [string, RegExp][] = [
  ['active writer conflict', /already has (?:an active|a live local) writer/i],
  ['unknown turn history item', /dropping turn.scoped item for unknown turn id/i],
  ['task teardown did not finish gracefully', /did not (?:finish|complete) gracefully/i],
  ['native interrupt operation received', /interrupt received: abort current task/i],
  ['native task cancellation started', /aborting running task/i],
  ['native session task unexpected error', /session task returned an unexpected error/i],
  ['native cancellation', /(?:aborting (?:all )?tasks|turn aborted|turn\/interrupt (?:was )?received|abort reason[=: ].*(?:interrupt|replaced)|task.*cancelled)/i],
  ['Auto Review denial limit', /too.?many.?denials|too many (?:consecutive )?denials/i],
  ['native hook blocked command', /(?:command|tool call) blocked by PreToolUse hook/i],
  ['native hook failure', /hook (?:execution )?(?:failed|timed out)|failed to (?:run|execute) hook/i],
  ['provider connection failed', /response stream disconnected|response stream connection failed|websocket.*connection.*(?:lost|failed|closed)|failed to connect to the response/i],
  ['authentication rejected', /refresh_token_invalidated|invalid api key|missing bearer or basic authentication|(?:http(?: status)?|response status)[ :=]+401\b/i],
  ['provider authorization rejected', /(?:http(?: status)?|response status)[ :=]+403\b/i],
  ['provider rate limit', /(?:http(?: status)?|response status)[ :=]+429\b|rate limit exceeded/i],
  ['native runtime panic', /panicked at|fatal runtime error/i],
];

export function summarizeRows(rows: Row[]): Evidence[] {
  const counts = new Map<string, Evidence>();
  for (const row of rows) {
    // Trust only Codex implementation log targets, never model/tool body logs.
    if (!/^codex_(?:core|app_server_protocol|app_server|thread_store|rollout|hooks|state|api|client|exec)(?:::|$)/.test(row.target)) continue;
    const exact = row.exact === 1;
    // Same-thread is not same-turn; skip records explicitly naming another turn.
    if (!exact && /(?:turn[._ ]id|sub[._ ]id|turn id)[=:\s`"']+[0-9a-f]{8}-[0-9a-f-]{27,}/i.test(row.body)) continue;
    for (const [category, pattern] of patterns) {
      if (!pattern.test(row.body)) continue;
      if (!exact && category === 'unknown turn history item') continue;
      const scope = exact ? 'exact turn' : 'same thread';
      const key = category + ':' + scope;
      const value = counts.get(key);
      if (value) value.count++;
      else counts.set(key, { category, scope, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => Number(b.scope === 'exact turn') - Number(a.scope === 'exact turn'));
}
export function readLogs(query: Query): LogSummary {
  const files: string[] = [];
  for (const dir of new Set(query.dirs)) {
    try {
      for (const name of readdirSync(dir).filter(name => /^logs_\d+\.sqlite$/.test(name)).sort().reverse()) {
        const path = join(dir, name);
        if (statSync(path).isFile()) files.push(path);
        if (files.length >= 6) break;
      }
    } catch { /* No native log DB at this location. */ }
    if (files.length >= 6) break;
  }
  let checked = false;
  const evidence: Evidence[] = [];
  for (const path of files) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100');
      const columns = db.prepare('PRAGMA table_info(logs)').all().map(row => row.name);
      const body = columns.includes('feedback_log_body') ? 'feedback_log_body' : columns.includes('message') ? 'message' : undefined;
      if (!body) continue;
      const from = Math.floor(query.fromMs / 1000), to = Math.ceil(query.toMs / 1000);
      // The native interrupt receipt and cancellation traces use INFO/TRACE.
      // Include just those canonical static signatures at lower log levels.
      const relevant = `(level IN ('WARN','ERROR') OR instr(lower(${body}), 'interrupt received: abort current task') > 0 OR instr(lower(${body}), 'aborting running task') > 0)`;
      const sql = `SELECT ts, target, substr(${body}, 1, 8192) AS body, instr(${body}, ?) > 0 AS exact
                   FROM logs WHERE thread_id = ? AND ts BETWEEN ? AND ?
                   AND ${relevant} AND ${body} IS NOT NULL ORDER BY ts DESC LIMIT 120`;
      const rows = db.prepare(sql).all(query.turnId, query.threadId, from, to) as unknown as Row[];
      // A few native warnings have no thread_id; they qualify only if their
      // log message explicitly mentions this exact turn.
      const exactSql = `SELECT ts, target, substr(${body}, 1, 8192) AS body, 1 AS exact FROM logs
                        WHERE thread_id IS NULL AND ts BETWEEN ? AND ? AND ${relevant}
                        AND instr(${body}, ?) > 0 ORDER BY ts DESC LIMIT 40`;
      rows.push(...db.prepare(exactSql).all(from, to, query.turnId) as unknown as Row[]);
      checked = true;
      evidence.push(...summarizeRows(rows));
    } catch { /* Schema, contention, and missing databases never affect chat. */ }
    finally { db?.close(); }
  }
  return { status: checked ? 'checked' : 'unavailable', evidence };
}
if (!isMainThread && parentPort) parentPort.postMessage(readLogs(workerData as Query));
