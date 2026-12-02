/**
 * Curves and summary numbers for the Analysis view. Pure functions over labeled points (see stats.ts), shared
 * by the page and the tests. "Positive" is a yes label (noul) or a right choice (choice); "accepted" is p >= t.
 */
import type { Row } from './format.ts';
import { auroc, type Point } from './stats.ts';

/** Points sorted by p, highest first. */
function byP(points: Point[]) {
  return [...points].sort((a, b) => b.p - a.p);
}

/** Calls f(t, tp, fp) once per distinct p, highest first, after every row with p >= t is counted. */
function walk(points: Point[], f: (t: number, tp: number, fp: number) => void) {
  const sorted = byP(points);
  let tp = 0, fp = 0;
  for (let i = 0; i < sorted.length; ) {
    const t = sorted[i].p;
    for (; i < sorted.length && sorted[i].p === t; i++) sorted[i].y ? tp++ : fp++;
    f(t, tp, fp);
  }
}

export interface PrPoint {
  t: number;
  recall: number;
  precision: number;
}

/**
 * Precision-recall curve: one point per distinct p, from the highest threshold down. Starts at recall 0 with the
 * precision of the first step, so the curve begins at the left edge. Empty without positives.
 */
export function prCurve(points: Point[]): PrPoint[] {
  const pos = points.filter((d) => d.y).length;
  if (!pos) return [];
  const out: PrPoint[] = [];
  walk(points, (t, tp, fp) => {
    if (!out.length) out.push({ t: Infinity, recall: 0, precision: tp / (tp + fp) });
    out.push({ t, recall: tp / pos, precision: tp / (tp + fp) });
  });
  return out;
}

/**
 * Area under the PR curve as average precision: the precision at each threshold, weighted by how much recall it
 * adds. A random ranking scores about the base rate; a perfect one 1.
 */
export function auprc(points: Point[]) {
  const curve = prCurve(points);
  if (!curve.length) return undefined;
  let area = 0;
  for (let i = 1; i < curve.length; i++) area += (curve[i].recall - curve[i - 1].recall) * curve[i].precision;
  return area;
}

export interface ThresholdMetrics {
  t: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision?: number;
  recall?: number;
  accuracy?: number;
  f1?: number;
  /** Matthews correlation: −1 (always wrong) … 0 (no better than chance) … 1 (always right). */
  mcc?: number;
}

/** The confusion counts at t and the single-number scores built from them. */
export function atThreshold(points: Point[], t: number): ThresholdMetrics {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const { p, y } of points) {
    if (p >= t) y ? tp++ : fp++;
    else y ? fn++ : tn++;
  }
  const n = tp + fp + fn + tn;
  const precision = tp + fp ? tp / (tp + fp) : undefined;
  const recall = tp + fn ? tp / (tp + fn) : undefined;
  const denom = Math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn));
  return {
    t, tp, fp, fn, tn, precision, recall,
    accuracy: n ? (tp + tn) / n : undefined,
    f1: 2 * tp + fp + fn ? (2 * tp) / (2 * tp + fp + fn) : undefined,
    mcc: denom ? (tp * tn - fp * fn) / denom : n ? 0 : undefined,
  };
}

/** atThreshold at every t = 0, 0.01, …, 1. */
export function metricSweep(points: Point[], step = 0.01): ThresholdMetrics[] {
  const out: ThresholdMetrics[] = [];
  for (let i = 0; i <= Math.round(1 / step); i++) out.push(atThreshold(points, Math.round(i * step * 1e6) / 1e6));
  return out;
}

/** The threshold of the sweep with the highest F1 (the lowest such t on ties). */
export function bestF1(points: Point[]) {
  let best: ThresholdMetrics | undefined;
  for (const m of metricSweep(points)) if (m.f1 !== undefined && (!best || m.f1 > best.f1!)) best = m;
  return best;
}

export interface CdfPoint {
  p: number;
  /** Share of the class with a p at or below this one. */
  share: number;
}

/** Empirical cumulative distribution of p for one class, as a step per distinct p. */
export function cdf(values: number[]): CdfPoint[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: CdfPoint[] = [];
  for (let i = 0; i < sorted.length; i++)
    if (i === sorted.length - 1 || sorted[i + 1] !== sorted[i]) out.push({ p: sorted[i], share: (i + 1) / sorted.length });
  return out;
}

/**
 * Kolmogorov–Smirnov statistic: the largest vertical gap between the CDFs of p for negatives and for positives,
 * and where it is. 0 means the two classes get the same p; 1 means every negative is below every positive.
 */
export function ks(points: Point[]) {
  const pos = points.filter((d) => d.y).length;
  const neg = points.length - pos;
  if (!pos || !neg) return undefined;
  const sorted = [...points].sort((a, b) => a.p - b.p);
  let cp = 0, cn = 0, best = { d: 0, at: 0, neg: 0, pos: 0 };
  for (let i = 0; i < sorted.length; ) {
    const p = sorted[i].p;
    for (; i < sorted.length && sorted[i].p === p; i++) sorted[i].y ? cp++ : cn++;
    const d = cn / neg - cp / pos;
    if (Math.abs(d) > Math.abs(best.d)) best = { d, at: p, neg: cn / neg, pos: cp / pos };
  }
  return { ks: Math.abs(best.d), at: best.at, negShare: best.neg, posShare: best.pos };
}

/** Small deterministic random generator (mulberry32), so the same data always gives the same interval. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Interval {
  value: number;
  lo: number;
  hi: number;
  /** Resamples in which the metric was defined (both classes present). */
  samples: number;
}

/**
 * Bootstrap 95% interval of a metric: draw the answers again with replacement, `rounds` times, recompute the
 * metric each time and take the 2.5th and 97.5th percentile. Wide intervals mean the number could easily have
 * come out differently with other samples.
 */
export function bootstrap(points: Point[], metric: (pts: Point[]) => number | undefined, rounds = 200, seed = 1): Interval | undefined {
  const value = metric(points);
  if (value === undefined) return undefined;
  const rand = random(seed);
  const values: number[] = [];
  const draw: Point[] = new Array(points.length);
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < points.length; i++) draw[i] = points[Math.floor(rand() * points.length)];
    const v = metric(draw);
    if (v !== undefined) values.push(v);
  }
  if (!values.length) return undefined;
  values.sort((a, b) => a - b);
  const q = (f: number) => values[Math.min(values.length - 1, Math.max(0, Math.round(f * (values.length - 1))))];
  return { value, lo: q(0.025), hi: q(0.975), samples: values.length };
}

export const aurocInterval = (points: Point[], rounds?: number) => bootstrap(points, auroc, rounds);
export const auprcInterval = (points: Point[], rounds?: number) => bootstrap(points, auprc, rounds);

export interface CoveragePoint {
  t: number;
  /** Share of answers accepted (p >= t). */
  coverage: number;
  /** Share of accepted answers that are wrong: 1 − precision. */
  risk: number;
}

/** Risk–coverage curve: accepting fewer, more confident answers lowers the error among those accepted. */
export function riskCoverage(points: Point[]): CoveragePoint[] {
  const out: CoveragePoint[] = [];
  walk(points, (t, tp, fp) => out.push({ t, coverage: (tp + fp) / points.length, risk: fp / (tp + fp) }));
  return out;
}

export interface GainPoint {
  t: number;
  /** Share of all answers taken, highest p first. */
  taken: number;
  /** Share of all positives among them. */
  gain: number;
  /** gain / taken: how many times better than picking at random. */
  lift: number;
}

/** Cumulative gain and lift: take the answers with the highest p first and count the positives found. */
export function gains(points: Point[]): GainPoint[] {
  const pos = points.filter((d) => d.y).length;
  if (!pos) return [];
  const out: GainPoint[] = [{ t: Infinity, taken: 0, gain: 0, lift: NaN }];
  walk(points, (t, tp, fp) => {
    const taken = (tp + fp) / points.length;
    out.push({ t, taken, gain: tp / pos, lift: tp / pos / taken });
  });
  return out;
}

/**
 * Expected cost per answer at every threshold when a false positive costs `costFp` and a false negative `costFn`.
 * Only the ratio of the two costs moves the best threshold.
 */
export function costCurve(points: Point[], costFp: number, costFn: number, step = 0.01) {
  return metricSweep(points, step).map((m) => ({ t: m.t, cost: points.length ? (m.fp * costFp + m.fn * costFn) / points.length : 0, fp: m.fp, fn: m.fn }));
}

export interface ItemSpread {
  key: string;
  item: string;
  question: string;
  n: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  /** Answers on both sides of t: the same input gets a different decision on different calls. */
  flips: boolean;
  y?: boolean;
}

/**
 * How much p varies when the same item is asked the same question more than once (across runs or repeats).
 * Only items with two or more answers count. Sorted by spread, widest first.
 */
export function stability(rows: Row[], t: number): ItemSpread[] {
  const byItem = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.p === undefined || r.item === undefined) continue;
    const key = `${r.item}\u0000${r.question}`;
    const list = byItem.get(key);
    if (list) list.push(r);
    else byItem.set(key, [r]);
  }
  const out: ItemSpread[] = [];
  for (const [key, list] of byItem) {
    if (list.length < 2) continue;
    const ps = list.map((r) => r.p!);
    const mean = ps.reduce((s, p) => s + p, 0) / ps.length;
    const sd = Math.sqrt(ps.reduce((s, p) => s + (p - mean) ** 2, 0) / ps.length);
    const above = ps.filter((p) => p >= t).length;
    out.push({
      key, item: list[0].item!, question: list[0].question, n: ps.length, mean, sd,
      min: Math.min(...ps), max: Math.max(...ps), flips: above > 0 && above < ps.length, y: list[0].y,
    });
  }
  return out.sort((a, b) => b.sd - a.sd || b.max - b.min - (a.max - a.min));
}

/** Choice questions: how often each expected option was answered as each option. */
export function choiceMatrix(rows: Row[]) {
  const counts = new Map<string, number>();
  const expected = new Set<string>();
  const chosen = new Set<string>();
  for (const r of rows) {
    if (r.type !== 'choice' || r.choice === undefined || typeof r.expected !== 'string') continue;
    expected.add(r.expected);
    chosen.add(r.choice);
    const k = `${r.expected}\u0000${r.choice}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const cells = [...counts].map(([k, n]) => {
    const [e, c] = k.split('\u0000');
    return { expected: e, chosen: c, n };
  });
  const rowTotal = new Map<string, number>();
  for (const c of cells) rowTotal.set(c.expected, (rowTotal.get(c.expected) ?? 0) + c.n);
  return {
    expected: [...expected].sort(),
    chosen: [...chosen].sort(),
    cells: cells.map((c) => ({ ...c, share: c.n / rowTotal.get(c.expected)! })),
  };
}

/** Percentile (0–1) of numbers by nearest rank; undefined when empty. */
export function percentile(values: number[], q: number) {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}
