/**
 * Metrics over rows. Pure functions, shared by the page and the tests.
 *
 * Every row with a probability `p` and a label `y` is treated the same way:
 * - noul: the call "accepts" (says yes) when p >= t; y is the expected yes/no.
 * - choice: the call is "accepted" (trusted) when its confidence p >= t; y says whether the choice was right.
 */
import type { Row } from './format.ts';

export interface Point {
  p: number;
  y: boolean;
}

export const labeled = (rows: Row[]): Point[] =>
  rows.filter((r) => r.p !== undefined && r.y !== undefined).map((r) => ({ p: r.p!, y: r.y! }));

/** Confusion counts at threshold t. For choice rows: tp = right & trusted, fp = wrong & trusted, fn = right & not trusted. */
export function confusion(points: Point[], t: number) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const { p, y } of points) {
    if (p >= t) y ? tp++ : fp++;
    else y ? fn++ : tn++;
  }
  const n = points.length;
  return {
    n, tp, fp, fn, tn,
    precision: tp + fp ? tp / (tp + fp) : undefined,
    recall: tp + fn ? tp / (tp + fn) : undefined,
    /** Share of rows at or above the threshold. */
    coverage: n ? (tp + fp) / n : undefined,
  };
}

export interface Bin {
  lo: number;
  hi: number;
  n: number;
  /** Mean predicted probability in the bin. */
  meanP: number;
  /** Observed share of positives in the bin. */
  rate: number;
}

/** Equal-width reliability bins over [0, 1]; empty bins are left out. */
export function reliability(points: Point[], bins = 10): Bin[] {
  const acc = Array.from({ length: bins }, (_, i) => ({ lo: i / bins, hi: (i + 1) / bins, n: 0, sumP: 0, pos: 0 }));
  for (const { p, y } of points) {
    const b = acc[Math.min(bins - 1, Math.max(0, Math.floor(p * bins)))];
    b.n++;
    b.sumP += p;
    if (y) b.pos++;
  }
  return acc.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, meanP: b.sumP / b.n, rate: b.pos / b.n }));
}

/** Expected calibration error: bin-size-weighted mean |rate − meanP|. */
export function ece(points: Point[], bins = 10) {
  if (!points.length) return undefined;
  return reliability(points, bins).reduce((s, b) => s + (b.n / points.length) * Math.abs(b.rate - b.meanP), 0);
}

/**
 * The Brier score of a model that knows only the base rate π and answers π every time: π(1 − π). A Brier
 * score is only good or bad next to this; 0.25 (always 0.5) is the baseline for balanced labels only.
 */
export function brierBaseline(points: Point[]) {
  if (!points.length) return undefined;
  const rate = points.filter((d) => d.y).length / points.length;
  return rate * (1 - rate);
}

export function brier(points: Point[]) {
  if (!points.length) return undefined;
  return points.reduce((s, { p, y }) => s + (p - (y ? 1 : 0)) ** 2, 0) / points.length;
}

/** Confusion counts at every threshold 0, 0.01, …, 1. */
export function sweep(points: Point[], step = 0.01) {
  const out: ({ t: number } & ReturnType<typeof confusion>)[] = [];
  for (let i = 0; i <= Math.round(1 / step); i++) {
    const t = Math.round(i * step * 1e6) / 1e6;
    out.push({ t, ...confusion(points, t) });
  }
  return out;
}

export interface RocPoint {
  /** Threshold: rows with p >= t are accepted. Infinity for the start of the curve (nothing accepted). */
  t: number;
  /** False positive rate: FP / (FP + TN). */
  fpr: number;
  /** True positive rate (recall): TP / (TP + FN). */
  tpr: number;
}

/**
 * The ROC curve: one point per distinct p, from the highest threshold (nothing accepted, (0, 0)) down to the
 * lowest (everything accepted, (1, 1)). Rows with equal p move together, so ties give a diagonal step.
 * Empty when either class is missing, since one of the rates is then undefined.
 */
export function roc(points: Point[]): RocPoint[] {
  const pos = points.filter((d) => d.y).length;
  const neg = points.length - pos;
  if (!pos || !neg) return [];
  const sorted = [...points].sort((a, b) => b.p - a.p);
  const out: RocPoint[] = [{ t: Infinity, fpr: 0, tpr: 0 }];
  let tp = 0, fp = 0;
  for (let i = 0; i < sorted.length; ) {
    const t = sorted[i].p;
    for (; i < sorted.length && sorted[i].p === t; i++) sorted[i].y ? tp++ : fp++;
    out.push({ t, fpr: fp / neg, tpr: tp / pos });
  }
  return out;
}

/**
 * Area under the ROC curve (trapezoids, so ties count half). Equals the chance that a random positive gets a
 * higher p than a random negative. 0.5 is a coin flip, 1 a perfect ranking.
 */
export function auroc(points: Point[]) {
  const curve = roc(points);
  if (!curve.length) return undefined;
  let area = 0;
  for (let i = 1; i < curve.length; i++) area += ((curve[i].fpr - curve[i - 1].fpr) * (curve[i].tpr + curve[i - 1].tpr)) / 2;
  return area;
}

/** The threshold most rows use, or undefined when no row carries one. */
export function usualThreshold(rows: Row[]) {
  const counts = new Map<number, number>();
  for (const r of rows) if (r.threshold !== undefined) counts.set(r.threshold, (counts.get(r.threshold) ?? 0) + 1);
  let best: number | undefined, bestN = 0;
  for (const [t, n] of counts) if (n > bestN) [best, bestN] = [t, n];
  return best;
}

const runPatterns = new Map<string, { re?: RegExp; group: number }>();

/**
 * A `run~/<regex>/` feature: the regular expression and which group to take (the first capture group, or the
 * whole match when it has none). An invalid expression matches nothing.
 */
export function runPattern(feature: string) {
  let p = runPatterns.get(feature);
  if (!p) {
    const text = feature.slice(4);
    const source = text.length > 2 && text.startsWith('/') && text.endsWith('/') ? text.slice(1, -1) : text;
    try {
      const re = new RegExp(source);
      p = { re, group: new RegExp(`${source}|`).exec('')!.length > 1 ? 1 : 0 };
    } catch {
      p = { group: 0 };
    }
    runPatterns.set(feature, p);
  }
  return p;
}

/**
 * Feature value of a row for splitting: "run", "model", "backend", "question", "version" (question as sent),
 * "source" (service version), "tag:<name>", or "run~/<regex>/" (part of the run name, see runPattern).
 */
export function featureOf(row: Row, feature: string): string {
  if (feature === 'run') return row.run;
  if (feature === 'source') return row.src ?? '(unknown)';
  if (feature === 'model') return row.model ?? '(none)';
  if (feature === 'backend') return row.backend ?? '(none)';
  if (feature === 'question') return row.question;
  if (feature === 'version') return row.qv ?? '(no request)';
  if (feature.startsWith('tag:')) {
    const v = row.tags[feature.slice(4)];
    return v === undefined ? '(none)' : String(v);
  }
  if (feature.startsWith('run~')) {
    const { re, group } = runPattern(feature);
    const m = re?.exec(row.run);
    return m?.[group] ?? '(none)';
  }
  return '';
}
