/**
 * The viewer's data API: what the page asks for and what a store answers.
 * Types only, so the page can import them without pulling in Node code.
 *
 *   GET  /api/overview          → Overview   (sidebar: runs and per-run question counts; picks up new log files first)
 *   POST /api/rows  RowQuery    → RowResult  (one question, or a pooled set, in the chosen runs)
 *   GET  /api/record?id=…       → DecisionRecord (the raw call)
 *   POST /api/summary SummaryQuery → SummaryResult (every question, grouped by version or another feature)
 */
import type { DecisionRecord, Row, Source } from './format.ts';

export interface RunSummary {
  run: string;
  /** Answers in this run. */
  n: number;
  models: string[];
}

/** Answers to one question in one run. The page sums these over the runs it has selected. */
export interface QuestionCount {
  run: string;
  question: string;
  type: Row['type'];
  n: number;
  labeled: number;
}

export interface Overview {
  calls: number;
  answers: number;
  labeled: number;
  runs: RunSummary[];
  counts: QuestionCount[];
  /** The first few skipped lines, and how many there were. */
  skipped: { file: string; line: number; reason: string }[];
  skippedCount: number;
}

export interface RowQuery {
  questions: string[];
  /** Leave out for every run. */
  runs?: string[];
}

export interface RowResult {
  rows: Row[];
  /** Definitions of the question versions among the rows (see Row.qv). */
  definitions: Record<string, unknown>;
}

/** Where the viewer's data comes from. MemoryStore (store.ts) and DuckStore (duckdb.ts) implement it. */
export interface Store {
  overview(): Promise<Overview>;
  rows(query: RowQuery): Promise<RowResult>;
  /** Optional: rows() already serialized as JSON, for stores that can produce it faster. */
  rowsJson?(query: RowQuery): Promise<string>;
  record(id: string): Promise<DecisionRecord | undefined>;
  summary(query: SummaryQuery): Promise<SummaryResult>;
  /** Optional: pick up log files added, changed or removed since the store was opened. */
  refresh?(): Promise<{ changed: boolean }>;
  close(): Promise<void>;
}

/** One sidebar filter: a feature (as in featureOf) and the values it lets through; `values` undefined lets every value through. */
export interface FilterSpec {
  key: string;
  values?: string[];
}

/**
 * What the versions page asks for: every answer grouped by one feature (`by`, default `source`) and question,
 * after the filters. `groups` narrows only the facets, so the list of groups keeps its counts.
 */
export interface SummaryQuery {
  by?: string;
  filters?: FilterSpec[];
  groups?: string[];
}

/** Bins of the reliability diagram: 10 equal-width bins of p over [0, 1]. */
export const SUMMARY_BINS = 10;

/** Answers to one question in one group. Counts at each answer's own threshold (0.5 when it has none). */
export interface SummaryCell {
  group: string;
  question: string;
  type: Row['type'];
  n: number;
  /** Answers with a label (y). */
  labeled: number;
  /** Confusion counts over answers with both p and a label; see stats.ts confusion(). */
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  /** Sum of (p − y)² over the same answers: Brier score × count. */
  sq: number;
  /** Per reliability bin: answers, sum of p, answers with y true. */
  bins: { n: number[]; p: number[]; pos: number[] };
}

/** One value of the `by` feature, with what the page shows about it. */
export interface SummaryGroup {
  group: string;
  n: number;
  labeled: number;
  /** How many runs it has, and the first of them in name order. */
  runCount: number;
  runs: string[];
  /** The service version's details when grouping by `source`. */
  source?: Source;
}

export interface SummaryFacet {
  key: string;
  /** Every value in the selected groups, counted among the answers the other filters let through. */
  values: [string, number][];
}

export interface SummaryResult {
  by: string;
  groups: SummaryGroup[];
  cells: SummaryCell[];
  facets: SummaryFacet[];
}
