/**
 * The versions page's numbers: every answer grouped by one feature (the service version by default) and
 * question. Pure functions, shared by MemoryStore, the page and the tests; DuckStore computes the same in SQL.
 */
import { SUMMARY_BINS, type FilterSpec, type SummaryCell, type SummaryFacet, type SummaryGroup, type SummaryQuery, type SummaryResult } from './api.ts';
import type { Row, Source } from './format.ts';
import { featureOf } from './stats.ts';

export const DEFAULT_BY = 'source';
/** Runs listed per group; the rest are counted. */
export const RUNS_LISTED = 20;

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
/** Sums of floats differ in the last bits with the order they are added in; both stores round them the same way. */
export const roundSum = (x: number) => Math.round(x * 1e6) / 1e6;

/** Features the facets offer: model, backend and every tag, never the grouping feature itself. */
export function facetKeys(rows: Row[], by: string): string[] {
  const tags = new Set<string>();
  for (const r of rows) for (const k in r.tags) tags.add(k);
  return ['model', 'backend', ...[...tags].sort(byText).map((k) => `tag:${k}`)].filter((k) => k !== by);
}

function passes(filters: FilterSpec[], ignore?: string) {
  const active = filters.filter((g) => g.values && g.key !== ignore).map((g) => [g.key, new Set(g.values)] as const);
  return (r: Row) => active.every(([key, allowed]) => allowed.has(featureOf(r, key)));
}

export const emptyCell = (group: string, question: string, type: Row['type']): SummaryCell => ({
  group, question, type, n: 0, labeled: 0, tp: 0, fp: 0, fn: 0, tn: 0, sq: 0,
  bins: { n: Array(SUMMARY_BINS).fill(0), p: Array(SUMMARY_BINS).fill(0), pos: Array(SUMMARY_BINS).fill(0) },
});

/** Adds one answer to a cell. */
function add(c: SummaryCell, r: Row) {
  c.n++;
  if (r.y === undefined) return;
  c.labeled++;
  if (r.p === undefined) return;
  const t = r.threshold ?? 0.5;
  if (r.p >= t) r.y ? c.tp++ : c.fp++;
  else r.y ? c.fn++ : c.tn++;
  c.sq += (r.p - (r.y ? 1 : 0)) ** 2;
  const b = Math.min(SUMMARY_BINS - 1, Math.max(0, Math.floor(r.p * SUMMARY_BINS)));
  c.bins.n[b]++;
  c.bins.p[b] += r.p;
  if (r.y) c.bins.pos[b]++;
}

/** Puts a result in the order both stores return it, with float sums rounded. */
export function finish(result: SummaryResult): SummaryResult {
  for (const c of result.cells) {
    c.sq = roundSum(c.sq);
    c.bins.p = c.bins.p.map(roundSum);
  }
  result.cells.sort((a, b) => byText(a.group, b.group) || byText(a.question, b.question) || byText(a.type, b.type));
  result.groups.sort((a, b) => byText(a.group, b.group));
  for (const g of result.groups) g.runs = g.runs.sort(byText).slice(0, RUNS_LISTED);
  for (const f of result.facets) f.values.sort(([a], [b]) => byText(a, b));
  return result;
}

/** The summary from rows in memory. */
export function summarizeRows(rows: Row[], sources: Map<string, Source>, query: SummaryQuery): SummaryResult {
  const by = query.by || DEFAULT_BY;
  const filters = query.filters ?? [];
  const keep = passes(filters);
  const cells = new Map<string, SummaryCell>();
  const groups = new Map<string, SummaryGroup & { runSet: Set<string> }>();
  for (const r of rows) {
    if (!keep(r)) continue;
    const g = featureOf(r, by);
    const key = `${g}\u0000${r.question}\u0000${r.type}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = emptyCell(g, r.question, r.type)));
    add(c, r);
    let info = groups.get(g);
    if (!info) groups.set(g, (info = { group: g, n: 0, labeled: 0, runCount: 0, runs: [], runSet: new Set() }));
    info.n++;
    if (r.y !== undefined) info.labeled++;
    info.runSet.add(r.run);
  }
  const groupList = [...groups.values()].map(({ runSet, ...g }): SummaryGroup => {
    const out: SummaryGroup = { ...g, runCount: runSet.size, runs: [...runSet] };
    const source = by === 'source' ? sources.get(g.group) : undefined;
    if (source) out.source = source;
    return out;
  });

  const picked = query.groups ? new Set(query.groups) : undefined;
  const inGroups = picked ? rows.filter((r) => picked.has(featureOf(r, by))) : rows;
  const facets: SummaryFacet[] = facetKeys(inGroups, by).map((key) => {
    const counts = new Map<string, number>();
    const others = passes(filters, key);
    for (const r of inGroups) {
      const v = featureOf(r, key);
      counts.set(v, (counts.get(v) ?? 0) + (others(r) ? 1 : 0));
    }
    return { key, values: [...counts] };
  });
  return finish({ by, groups: groupList, cells: [...cells.values()], facets });
}

/** What a cell (or several, merged) says, ready to show. */
export interface Metrics {
  n: number;
  labeled: number;
  /** Answers with p and a label: what the rates below are over. */
  scored: number;
  /** Share decided correctly at the threshold. */
  accuracy?: number;
  /** Share with y true: for choice questions, the share of right choices. */
  positive?: number;
  precision?: number;
  recall?: number;
  brier?: number;
  /** Brier score of always answering the base rate: positive · (1 − positive). See brierBaseline for several questions. */
  brierBase?: number;
  ece?: number;
}

export function merge(cells: SummaryCell[]): SummaryCell {
  const m = emptyCell('', '', cells[0]?.type ?? 'noul');
  for (const c of cells) {
    for (const k of ['n', 'labeled', 'tp', 'fp', 'fn', 'tn', 'sq'] as const) m[k] += c[k];
    for (let i = 0; i < SUMMARY_BINS; i++) {
      m.bins.n[i] += c.bins.n[i];
      m.bins.p[i] += c.bins.p[i];
      m.bins.pos[i] += c.bins.pos[i];
    }
  }
  return m;
}

/**
 * Brier baseline over cells of several questions: each question answered with its own base rate, weighted by its
 * labeled answers. Pooling the questions first would mix base rates and overstate the baseline.
 */
export function brierBaseline(cells: SummaryCell[]): number | undefined {
  const byQuestion = new Map<string, SummaryCell[]>();
  for (const c of cells) byQuestion.set(c.question, [...(byQuestion.get(c.question) ?? []), c]);
  let sum = 0, scored = 0;
  for (const list of byQuestion.values()) {
    const m = metrics(merge(list));
    if (m.brierBase === undefined) continue;
    sum += m.brierBase * m.scored;
    scored += m.scored;
  }
  return scored ? sum / scored : undefined;
}

export function metrics(c: SummaryCell): Metrics {
  const scored = c.tp + c.fp + c.fn + c.tn;
  const out: Metrics = { n: c.n, labeled: c.labeled, scored };
  if (!scored) return out;
  out.accuracy = (c.tp + c.tn) / scored;
  out.positive = (c.tp + c.fn) / scored;
  if (c.tp + c.fp) out.precision = c.tp / (c.tp + c.fp);
  if (c.tp + c.fn) out.recall = c.tp / (c.tp + c.fn);
  out.brier = c.sq / scored;
  out.brierBase = out.positive * (1 - out.positive);
  let ece = 0;
  for (let i = 0; i < SUMMARY_BINS; i++)
    if (c.bins.n[i]) ece += (c.bins.n[i] / scored) * Math.abs(c.bins.pos[i] / c.bins.n[i] - c.bins.p[i] / c.bins.n[i]);
  out.ece = ece;
  return out;
}
