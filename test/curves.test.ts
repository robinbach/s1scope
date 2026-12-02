import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  atThreshold, auprc, aurocInterval, bestF1, bootstrap, cdf, choiceMatrix, costCurve, gains, ks, metricSweep,
  percentile, prCurve, riskCoverage, stability,
} from '../src/curves.ts';
import type { Row } from '../src/format.ts';

const pts = [
  { p: 0.9, y: true },
  { p: 0.8, y: false },
  { p: 0.3, y: true },
  { p: 0.1, y: false },
];
const close = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('PR curve and average precision', () => {
  const curve = prCurve(pts);
  assert.deepEqual(curve.map((c) => [c.recall, c.precision]), [[0, 1], [0.5, 1], [0.5, 0.5], [1, 2 / 3], [1, 0.5]]);
  // AP = 0.5 · 1 + 0.5 · 2/3
  close(auprc(pts), 0.5 + 1 / 3);
  assert.equal(auprc([{ p: 0.9, y: true }, { p: 0.1, y: false }]), 1);
  assert.equal(auprc([{ p: 0.5, y: false }]), undefined);
});

test('scores at a threshold: F1 and MCC', () => {
  const m = atThreshold(pts, 0.5);
  assert.deepEqual([m.tp, m.fp, m.fn, m.tn], [1, 1, 1, 1]);
  assert.equal(m.f1, 0.5);
  assert.equal(m.mcc, 0);
  assert.equal(atThreshold([{ p: 0.9, y: true }, { p: 0.1, y: false }], 0.5).mcc, 1);
  assert.equal(atThreshold([{ p: 0.1, y: true }, { p: 0.9, y: false }], 0.5).mcc, -1);
  assert.equal(metricSweep(pts).length, 101);
  // Best F1: accept 0.9 and 0.3 and 0.8 (t in (0.1, 0.3]) gives 2·2 / (4 + 1) = 0.8.
  const best = bestF1(pts)!;
  close(best.f1, 0.8);
  assert.equal(best.t, 0.11);
});

test('CDF and KS', () => {
  assert.deepEqual(cdf([0.2, 0.1, 0.2, 0.5]), [{ p: 0.1, share: 0.25 }, { p: 0.2, share: 0.75 }, { p: 0.5, share: 1 }]);
  assert.equal(ks([{ p: 0.9, y: true }, { p: 0.1, y: false }])!.ks, 1);
  assert.equal(ks(pts)!.ks, 0.5);
  assert.equal(ks([{ p: 0.5, y: true }]), undefined);
});

test('bootstrap intervals are deterministic and contain the value', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ p: (i % 100) / 100, y: i % 100 > 40 + (i % 7) }));
  const a = aurocInterval(many)!;
  assert.deepEqual(a, aurocInterval(many));
  assert.ok(a.lo <= a.value && a.value <= a.hi, JSON.stringify(a));
  assert.ok(a.hi - a.lo > 0);
  assert.equal(bootstrap([], () => undefined), undefined);
});

test('risk–coverage, gains and cost', () => {
  const rc = riskCoverage(pts);
  assert.deepEqual(rc.map((r) => [r.coverage, r.risk]), [[0.25, 0], [0.5, 0.5], [0.75, 1 / 3], [1, 0.5]]);
  const g = gains(pts);
  assert.deepEqual(g.slice(1).map((r) => [r.taken, r.gain]), [[0.25, 0.5], [0.5, 0.5], [0.75, 1], [1, 1]]);
  assert.equal(g[1].lift, 2);
  const c = costCurve(pts, 1, 5);
  // At t = 0 everything is accepted: two false positives, cost 2 / 4.
  assert.equal(c[0].cost, 0.5);
  // At t = 1 nothing is: two false negatives at 5 each.
  assert.equal(c.at(-1)!.cost, 2.5);
});

test('stability groups repeated answers to the same item and question', () => {
  const row = (item: string, p: number): Row => ({ id: `${item}-${p}`, run: 'r', item, question: 'q', type: 'noul', p, y: true, tags: {} });
  const s = stability([row('a', 0.4), row('a', 0.6), row('b', 0.9), row('b', 0.9), row('c', 0.2)], 0.5);
  assert.equal(s.length, 2);
  assert.equal(s[0].item, 'a');
  close(s[0].sd, 0.1);
  assert.equal(s[0].flips, true);
  assert.equal(s[1].flips, false);
});

test('choice matrix and percentiles', () => {
  const row = (expected: string, choice: string): Row => ({ id: `${expected}${choice}${Math.random()}`, run: 'r', question: 'q', type: 'choice', p: 1, choice, expected, tags: {} });
  const m = choiceMatrix([row('a', 'a'), row('a', 'b'), row('a', 'a'), row('b', 'b')]);
  assert.deepEqual(m.expected, ['a', 'b']);
  const ab = m.cells.find((c) => c.expected === 'a' && c.chosen === 'b')!;
  assert.equal(ab.n, 1);
  close(ab.share, 1 / 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 0.5), 3);
  assert.equal(percentile([], 0.5), undefined);
});
