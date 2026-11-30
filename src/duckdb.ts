/**
 * DuckStore: an index of the log in a DuckDB file.
 *
 * The JSONL files stay the source of truth. On open, the store compares the files under the
 * given paths with what it indexed last time (by size and modification time), drops what changed
 * or disappeared, and reads only new or changed files. Deleting the index file is always safe.
 *
 * Tables (one row per …):
 *   files        indexed file: path, size, mtime
 *   records      call: id, run, the record as JSON (for /api/record)
 *   answers      answered question of a call, with the record's own label
 *   labels       label line
 *   definitions  question version: id → definition as sent
 *   sources      service version: key (Row.src) → source as read by readSource
 *   skipped      line that was neither a record nor a label
 *   rows         answers joined with label lines, with y derived; rebuilt after every change.
 *                Same meaning as Row in format.ts; test/store.test.ts checks both give the same rows.
 */
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { DuckDBInstance, listValue, type DuckDBAppender, type DuckDBConnection } from '@duckdb/node-api';
import {
  SUMMARY_BINS,
  type FilterSpec,
  type Overview,
  type QuestionCount,
  type RowQuery,
  type RowResult,
  type RunSummary,
  type Store,
  type SummaryCell,
  type SummaryQuery,
  type SummaryResult,
} from './api.ts';
import { answerRows, type DecisionRecord, type Source } from './format.ts';
import { jsonlFiles, readLog } from './load.ts';
import { runPattern } from './stats.ts';
import { byName } from './store.ts';
import { DEFAULT_BY, emptyCell, finish } from './summary.ts';

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Builds SQL with numbered parameters. */
class Sql {
  values: unknown[] = [];
  param(v: unknown) {
    this.values.push(v);
    return `$${this.values.length}`;
  }

  /** A feature of a row of `rows`, as featureOf (stats.ts) gives it. */
  feature(key: string): string {
    if (key === 'run' || key === 'question') return key;
    if (key === 'model' || key === 'backend') return `coalesce(${key}, '(none)')`;
    if (key === 'version') return `coalesce(qv, '(no request)')`;
    if (key === 'source') return `coalesce(src, '(unknown)')`;
    if (key.startsWith('tag:')) return `coalesce(json_extract_string(tags, ${this.param(`$.${JSON.stringify(key.slice(4))}`)}), '(none)')`;
    if (key.startsWith('run~')) {
      const { re, group } = runPattern(key);
      if (!re) return `'(none)'`;
      const pattern = this.param(re.source);
      return `CASE WHEN regexp_matches(run, ${pattern}) THEN regexp_extract(run, ${pattern}, ${group}) ELSE '(none)' END`;
    }
    return `''`;
  }

  /** The condition every active filter puts on a row, optionally leaving one out. */
  filters(filters: FilterSpec[], ignore?: string): string {
    const parts = filters
      .filter((g) => g.values && g.key !== ignore)
      .map((g) => (g.values!.length ? `list_contains(${this.param(listValue(g.values!))}, ${this.feature(g.key)})` : 'false'));
    return parts.length ? parts.join(' AND ') : 'true';
  }
}

/** Bump when a table or a derived column changes: the index is then rebuilt from the files. */
const SCHEMA = '2';

const TABLES = `
CREATE TABLE IF NOT EXISTS meta (key VARCHAR PRIMARY KEY, value VARCHAR);
CREATE TABLE IF NOT EXISTS files (path VARCHAR PRIMARY KEY, size BIGINT, mtime DOUBLE);
CREATE TABLE IF NOT EXISTS records (file VARCHAR, line INTEGER, id VARCHAR, run VARCHAR, json VARCHAR);
CREATE TABLE IF NOT EXISTS answers (
  file VARCHAR, line INTEGER, ord INTEGER, id VARCHAR, run VARCHAR, item VARCHAR, question VARCHAR, type VARCHAR,
  p DOUBLE, choice VARCHAR, value DOUBLE, expected VARCHAR, threshold DOUBLE, qv VARCHAR, model VARCHAR,
  backend VARCHAR, ms DOUBLE, tags VARCHAR, src VARCHAR);
CREATE TABLE IF NOT EXISTS labels (file VARCHAR, line INTEGER, item VARCHAR, question VARCHAR, expected VARCHAR);
CREATE TABLE IF NOT EXISTS definitions (qv VARCHAR PRIMARY KEY, json VARCHAR);
CREATE TABLE IF NOT EXISTS sources (key VARCHAR PRIMARY KEY, json VARCHAR);
CREATE TABLE IF NOT EXISTS skipped (file VARCHAR, line INTEGER, reason VARCHAR);
`;

// Label lines fill in answers whose record has no label; for one item and question the last line wins.
// y follows withExpected() in format.ts.
const BUILD_ROWS = `
CREATE OR REPLACE TABLE rows AS
WITH l AS (
  SELECT item, question, arg_max(expected, file || chr(0) || lpad(line::VARCHAR, 10, '0')) AS expected
  FROM labels GROUP BY item, question
), j AS (
  SELECT a.* EXCLUDE (expected), coalesce(a.expected, l.expected) AS e
  FROM answers a LEFT JOIN l ON a.item = l.item AND a.question = l.question
)
SELECT file, line, ord, id, run, item, question, type, p, choice, value, e AS expected,
  CASE
    WHEN e IS NULL THEN NULL
    WHEN type = 'noul' THEN CASE json_type(e)
      WHEN 'BOOLEAN' THEN e = 'true'
      WHEN 'VARCHAR' THEN CASE
        WHEN lower(trim(e->>'$')) IN ('true', 'yes', '1') THEN true
        WHEN lower(trim(e->>'$')) IN ('false', 'no', '0') THEN false
      END
      ELSE TRY_CAST(e AS DOUBLE) >= 0.5
    END
    WHEN type = 'choice' THEN (CASE WHEN json_type(e) = 'VARCHAR' THEN e->>'$' ELSE e END) = choice
  END AS y,
  threshold, qv, model, backend, ms, tags, src
FROM j`;

export interface SyncReport {
  files: number;
  /** Files read this time (new or changed). */
  read: number;
  /** Files dropped from the index (changed or gone). */
  dropped: number;
  ms: number;
}

/** Appends values in column order. Integers (line numbers, positions) go in as `{ int }`. */
function put(a: DuckDBAppender, ...values: (string | number | { int: number } | undefined)[]) {
  for (const v of values) {
    if (v === undefined || v === null) a.appendNull();
    else if (typeof v === 'number') a.appendDouble(v);
    else if (typeof v === 'object') a.appendInteger(v.int);
    else a.appendVarchar(v);
  }
  a.endRow();
}

async function readAll<T>(db: DuckDBConnection, sql: string, values?: unknown[]): Promise<T[]> {
  const reader = await db.runAndReadAll(sql, values as never);
  return reader.getRowObjectsJS() as T[];
}

async function sync(db: DuckDBConnection, targets: string[]): Promise<SyncReport> {
  const started = performance.now();
  // Record ids default to the file path relative to the working directory, so a new one means a new index.
  const key = `${SCHEMA}|${process.cwd()}`;
  const [meta] = await readAll<{ value: string }>(db, `SELECT value FROM meta WHERE key = 'schema'`).catch(() => []);
  if (meta?.value !== key) {
    for (const t of ['meta', 'files', 'records', 'answers', 'labels', 'definitions', 'sources', 'skipped', 'rows'])
      await db.run(`DROP TABLE IF EXISTS ${t}`);
    await db.run(TABLES);
    await db.run(`INSERT INTO meta VALUES ('schema', $1)`, [key]);
  }

  const current = new Map<string, { size: number; mtime: number }>();
  for (const target of targets)
    for (const file of await jsonlFiles(target)) {
      const s = await stat(file);
      current.set(file, { size: s.size, mtime: s.mtimeMs });
    }
  const known = new Map(
    (await readAll<{ path: string; size: number; mtime: number }>(db, 'SELECT path, size::DOUBLE AS size, mtime FROM files')).map(
      (f) => [f.path, f],
    ),
  );
  const same = (p: string) => {
    const a = known.get(p);
    const b = current.get(p);
    return !!a && !!b && a.size === b.size && a.mtime === b.mtime;
  };
  const toRead = [...current.keys()].filter((p) => !same(p)).sort();
  const toDrop = [...known.keys()].filter((p) => !same(p));
  const report = { files: current.size, read: toRead.length, dropped: toDrop.length, ms: 0 };
  const hasRows = (await readAll(db, `SELECT 1 FROM information_schema.tables WHERE table_name = 'rows'`)).length > 0;
  if (!toRead.length && !toDrop.length && hasRows) {
    report.ms = performance.now() - started;
    return report;
  }

  // Also clear files being read: a run that stopped halfway leaves rows without a files entry.
  const clear = listValue([...new Set([...toDrop, ...toRead])]);
  for (const t of ['records', 'answers', 'labels', 'skipped']) await db.run(`DELETE FROM ${t} WHERE list_contains($1, file)`, [clear]);
  await db.run(`DELETE FROM files WHERE list_contains($1, path)`, [clear]);

  const ids = new Set((await readAll<{ id: string }>(db, 'SELECT id FROM records')).map((r) => r.id));
  const versions = new Set((await readAll<{ qv: string }>(db, 'SELECT qv FROM definitions')).map((r) => r.qv));
  const sourceKeys = new Set((await readAll<{ key: string }>(db, 'SELECT key FROM sources')).map((r) => r.key));
  const app = {
    records: await db.createAppender('records'),
    answers: await db.createAppender('answers'),
    labels: await db.createAppender('labels'),
    definitions: await db.createAppender('definitions'),
    sources: await db.createAppender('sources'),
    skipped: await db.createAppender('skipped'),
    files: await db.createAppender('files'),
  };
  for (const file of toRead) {
    await readLog(file, {
      record(record, line) {
        if (ids.has(record.id)) {
          put(app.skipped, file, { int: line }, `duplicate id ${record.id}`);
          return;
        }
        ids.add(record.id);
        put(app.records, file, { int: line }, record.id, record.run, JSON.stringify(record));
        const definitions = new Map<string, unknown>();
        const sources = new Map<string, Source>();
        answerRows(record, definitions, sources).forEach((r, ord) => {
          const expected = r.expected === undefined ? undefined : JSON.stringify(r.expected);
          put(
            app.answers,
            file, { int: line }, { int: ord }, r.id, r.run, r.item, r.question, r.type, r.p, r.choice, r.value,
            expected, r.threshold, r.qv, r.model, r.backend, r.ms, JSON.stringify(r.tags), r.src,
          );
        });
        for (const [qv, def] of definitions)
          if (!versions.has(qv)) {
            versions.add(qv);
            put(app.definitions, qv, JSON.stringify(def));
          }
        for (const [key, src] of sources)
          if (!sourceKeys.has(key)) {
            sourceKeys.add(key);
            put(app.sources, key, JSON.stringify(src));
          }
      },
      label(l, line) {
        put(app.labels, file, { int: line }, l.item, l.question, JSON.stringify(l.expected));
      },
      skip(line, reason) {
        put(app.skipped, file, { int: line }, reason);
      },
    });
    const s = current.get(file)!;
    app.files.appendVarchar(file);
    app.files.appendBigInt(BigInt(s.size));
    app.files.appendDouble(s.mtime);
    app.files.endRow();
  }
  for (const a of Object.values(app)) a.closeSync();
  await db.run(BUILD_ROWS);
  await db.run('CHECKPOINT');
  report.ms = performance.now() - started;
  return report;
}

// The rows table as the API returns it. DuckDB writes the JSON itself, which is several times faster
// than building objects in JS; json_merge_patch onto {} drops NULL fields, so unset fields are left out as in Row.
const ROW_FIELDS = ['id', 'run', 'item', 'question', 'type', 'p', 'choice', 'value', 'expected', 'y', 'threshold', 'qv', 'model', 'backend', 'ms', 'tags', 'src'];
const ROW_OBJECT = `json_object(${ROW_FIELDS.map((f) => `'${f}', ${f === 'expected' || f === 'tags' ? `${f}::JSON` : f}`).join(', ')})`;
const ROWS_JSON = (runs: boolean) => `
SELECT coalesce('[' || string_agg(json_merge_patch('{}', ${ROW_OBJECT})::VARCHAR, ',' ORDER BY file, line, ord) || ']', '[]') AS rows,
       coalesce(list(DISTINCT qv) FILTER (WHERE qv IS NOT NULL), []) AS versions
FROM rows WHERE list_contains($1, question) ${runs ? 'AND list_contains($2, run)' : ''}`;

export class DuckStore implements Store {
  /** Every call waits for the one before it, so a sync never runs alongside a query. */
  private queue: Promise<unknown> = Promise.resolve();
  private syncedAt = performance.now();

  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly db: DuckDBConnection,
    private readonly targets: string[],
    /** The last sync that read or dropped files (the first one at open). */
    public report: SyncReport,
  ) {}

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Picks up files added, changed or removed since the last sync. Cheap when nothing changed (one stat per
   * file); calls within `minGapMs` of the last sync are skipped.
   */
  refresh(minGapMs = 1000): Promise<{ changed: boolean; report?: SyncReport }> {
    return this.exclusive(async () => {
      if (performance.now() - this.syncedAt < minGapMs) return { changed: false };
      const report = await sync(this.db, this.targets);
      this.syncedAt = performance.now();
      const changed = report.read > 0 || report.dropped > 0;
      if (changed) this.report = report;
      return { changed, report };
    });
  }

  /** Opens (or creates) the index at `file` and brings it up to date with the logs under `targets`. */
  static async open(file: string, targets: string[]) {
    if (file !== ':memory:') await mkdir(path.dirname(file), { recursive: true });
    const instance = await DuckDBInstance.create(file);
    const db = await instance.connect();
    try {
      return new DuckStore(instance, db, targets, await sync(db, targets));
    } catch (e) {
      db.closeSync();
      instance.closeSync();
      throw e;
    }
  }

  overview(): Promise<Overview> {
    return this.exclusive(() => this.overviewNow());
  }

  private async overviewNow(): Promise<Overview> {
    const [totals] = await readAll<{ calls: number; answers: number; labeled: number; skippedCount: number }>(
      this.db,
      `SELECT (SELECT count(*) FROM records)::INTEGER AS calls, (SELECT count(*) FROM rows)::INTEGER AS answers,
              (SELECT count(y) FROM rows)::INTEGER AS labeled, (SELECT count(*) FROM skipped)::INTEGER AS skippedCount`,
    );
    const runs = await readAll<RunSummary>(
      this.db,
      `SELECT run, count(*)::INTEGER AS n, coalesce(list(DISTINCT model) FILTER (WHERE model IS NOT NULL), []) AS models
       FROM rows GROUP BY run`,
    );
    const counts = await readAll<QuestionCount>(
      this.db,
      `SELECT run, question, type, count(*)::INTEGER AS n, count(y)::INTEGER AS labeled FROM rows GROUP BY run, question, type`,
    );
    const skipped = await readAll<Overview['skipped'][number]>(this.db, 'SELECT file, line, reason FROM skipped ORDER BY file, line LIMIT 50');
    for (const r of runs) r.models.sort();
    runs.sort((a, b) => byName(a.run, b.run));
    counts.sort((a, b) => byName(a.run, b.run) || byName(a.question, b.question) || byName(a.type, b.type));
    return { ...totals, runs, counts, skipped };
  }

  async rows(query: RowQuery): Promise<RowResult> {
    return JSON.parse(await this.rowsJson(query));
  }

  /** rows(), already serialized: what the server sends. */
  rowsJson(query: RowQuery): Promise<string> {
    return this.exclusive(() => this.rowsJsonNow(query));
  }

  private async rowsJsonNow({ questions, runs }: RowQuery): Promise<string> {
    if (!questions.length || (runs && !runs.length)) return '{"rows":[],"definitions":{}}';
    const values = [listValue(questions), ...(runs ? [listValue(runs)] : [])];
    const [found] = await readAll<{ rows: string; versions: string[] }>(this.db, ROWS_JSON(!!runs), values);
    const definitions: string[] = [];
    if (found.versions.length)
      for (const d of await readAll<{ qv: string; json: string }>(this.db, 'SELECT qv, json FROM definitions WHERE list_contains($1, qv) ORDER BY qv', [
        listValue(found.versions),
      ]))
        definitions.push(`${JSON.stringify(d.qv)}:${d.json}`);
    return `{"rows":${found.rows},"definitions":{${definitions.join(',')}}}`;
  }

  record(id: string): Promise<DecisionRecord | undefined> {
    return this.exclusive(() => this.recordNow(id));
  }

  private async recordNow(id: string): Promise<DecisionRecord | undefined> {
    const [r] = await readAll<{ json: string }>(this.db, 'SELECT json FROM records WHERE id = $1 LIMIT 1', [id]);
    return r && JSON.parse(r.json);
  }

  summary(query: SummaryQuery): Promise<SummaryResult> {
    return this.exclusive(() => this.summaryNow(query));
  }

  private async summaryNow(query: SummaryQuery): Promise<SummaryResult> {
    const by = query.by || DEFAULT_BY;
    const filters = query.filters ?? [];
    // Each query numbers its own parameters, so each builds its own copy of the filtered rows.
    const base = () => {
      const q = new Sql();
      const sql = `WITH f AS (SELECT ${q.feature(by)} AS g, question, type, p, y, coalesce(threshold, 0.5) AS t, run
                              FROM rows WHERE ${q.filters(filters)})`;
      return { q, sql };
    };

    let { q, sql } = base();
    const counted = await readAll<Omit<SummaryCell, 'bins' | 'group'> & { g: string }>(
      this.db,
      `${sql} SELECT g, question, type, count(*)::INTEGER AS n, count(y)::INTEGER AS labeled,
         count(*) FILTER (WHERE p IS NOT NULL AND y AND p >= t)::INTEGER AS tp,
         count(*) FILTER (WHERE p IS NOT NULL AND NOT y AND p >= t)::INTEGER AS fp,
         count(*) FILTER (WHERE p IS NOT NULL AND y AND p < t)::INTEGER AS fn,
         count(*) FILTER (WHERE p IS NOT NULL AND NOT y AND p < t)::INTEGER AS tn,
         coalesce(sum(pow(p - y::INTEGER, 2)) FILTER (WHERE p IS NOT NULL AND y IS NOT NULL), 0)::DOUBLE AS sq
       FROM f GROUP BY ALL`,
      q.values,
    );
    const cells = new Map<string, SummaryCell>();
    const keyOf = (g: string, question: string, type: string) => `${g}\u0000${question}\u0000${type}`;
    for (const { g, ...c } of counted) {
      const cell = emptyCell(g, c.question, c.type);
      cells.set(keyOf(g, c.question, c.type), { ...cell, ...c, group: g, bins: cell.bins });
    }

    ({ q, sql } = base());
    const bins = await readAll<{ g: string; question: string; type: string; b: number; n: number; sp: number; pos: number }>(
      this.db,
      `${sql} SELECT g, question, type, least(${SUMMARY_BINS - 1}, greatest(0, floor(p * ${SUMMARY_BINS})))::INTEGER AS b,
         count(*)::INTEGER AS n, sum(p)::DOUBLE AS sp, count(*) FILTER (WHERE y)::INTEGER AS pos
       FROM f WHERE p IS NOT NULL AND y IS NOT NULL GROUP BY ALL`,
      q.values,
    );
    for (const b of bins) {
      const c = cells.get(keyOf(b.g, b.question, b.type))!;
      c.bins.n[b.b] = b.n;
      c.bins.p[b.b] = b.sp;
      c.bins.pos[b.b] = b.pos;
    }

    ({ q, sql } = base());
    const groups = await readAll<{ g: string; n: number; labeled: number; runCount: number; runs: string[] }>(
      this.db,
      `${sql} SELECT g, count(*)::INTEGER AS n, count(y)::INTEGER AS labeled, count(DISTINCT run)::INTEGER AS runCount,
         list(DISTINCT run) AS runs FROM f GROUP BY g`,
      q.values,
    );
    const sources = new Map<string, Source>();
    if (by === 'source' && groups.length)
      for (const s of await readAll<{ key: string; json: string }>(this.db, 'SELECT key, json FROM sources WHERE list_contains($1, key)', [
        listValue(groups.map((g) => g.g)),
      ]))
        sources.set(s.key, JSON.parse(s.json));

    // Facets: within the selected groups only.
    const scope = (s: Sql) =>
      query.groups ? (query.groups.length ? `list_contains(${s.param(listValue(query.groups))}, ${s.feature(by)})` : 'false') : 'true';
    const tq = new Sql();
    const tags = await readAll<{ k: string }>(this.db, `SELECT DISTINCT unnest(json_keys(tags::JSON)) AS k FROM rows WHERE ${scope(tq)}`, tq.values);
    const keys = ['model', 'backend', ...tags.map((t) => t.k).sort(byText).map((k) => `tag:${k}`)].filter((k) => k !== by);
    const facets: SummaryResult['facets'] = [];
    for (const key of keys) {
      const fq = new Sql();
      const v = fq.feature(key);
      const where = scope(fq);
      const others = fq.filters(filters, key);
      const values = await readAll<{ v: string; c: number }>(
        this.db,
        `SELECT ${v} AS v, count(*) FILTER (WHERE ${others})::INTEGER AS c FROM rows WHERE ${where} GROUP BY ALL`,
        fq.values,
      );
      facets.push({ key, values: values.map((x) => [x.v, x.c]) });
    }

    return finish({
      by,
      groups: groups.map(({ g, ...rest }) => {
        const source = sources.get(g);
        return { group: g, ...rest, ...(source ? { source } : {}) };
      }),
      cells: [...cells.values()],
      facets,
    });
  }

  close() {
    return this.exclusive(async () => {
      this.db.closeSync();
      this.instance.closeSync();
    });
  }
}
