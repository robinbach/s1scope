import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row } from '../src/format.ts';
import { auroc, brier, brierBaseline, confusion, ece, featureOf, reliability, roc, sweep, usualThreshold } from '../src/stats.ts';

const pts = [
  { p: 0.9, y: true },
  { p: 0.8, y: false },
  { p: 0.3, y: true },
  { p: 0.1, y: false },
];

test('confusion at a threshold', () => {
  const c = confusion(pts, 0.5);
  assert.deepEqual([c.tp, c.fp, c.fn, c.tn], [1, 1, 1, 1]);
  assert.equal(c.precision, 0.5);
  assert.equal(c.coverage, 0.5);
  // p equal to the threshold counts as accepted.
  assert.equal(confusion([{ p: 0.5, y: true }], 0.5).tp, 1);
});

test('reliability bins, ECE and Brier', () => {
  const bins = reliability(pts, 10);
  assert.equal(bins.length, 4);
  assert.deepEqual(bins.map((b) => b.n), [1, 1, 1, 1]);
  const perfect = [
    { p: 1, y: true },
    { p: 0, y: false },
  ];
  assert.equal(ece(perfect), 0);
  assert.equal(brier(perfect), 0);
  assert.equal(brier([{ p: 0.5, y: true }]), 0.25);
  assert.equal(ece([]), undefined);
  // Base rate 1/4: always answering 0.25 scores 0.25 · 0.75.
  assert.equal(brierBaseline([{ p: 0, y: true }, { p: 0, y: false }, { p: 0, y: false }, { p: 0, y: false }]), 0.1875);
  assert.equal(brierBaseline(pts), 0.25);
  assert.equal(brierBaseline([]), undefined);
});

test('sweep covers 0..1', () => {
  const s = sweep(pts);
  assert.equal(s.length, 101);
  assert.equal(s[0].t, 0);
  assert.equal(s.at(-1)!.t, 1);
  assert.equal(s[0].fp, 2);
  assert.equal(s.at(-1)!.fn, 2);
});

test('usual threshold and features', () => {
  const row = (threshold?: number): Row => ({ id: 'x', run: 'r', question: 'q', type: 'noul', p: 0.5, threshold, tags: { lang: 'en' } });
  assert.equal(usualThreshold([row(0.3), row(0.6), row(0.6)]), 0.6);
  assert.equal(usualThreshold([row()]), undefined);
  assert.equal(featureOf(row(), 'tag:lang'), 'en');
  assert.equal(featureOf(row(), 'tag:missing'), '(none)');
  assert.equal(featureOf(row(), 'model'), '(none)');
  assert.equal(featureOf(row(), 'source'), '(unknown)');
  assert.equal(featureOf({ ...row(), src: 'icoc a1' }, 'source'), 'icoc a1');
  const run = (name: string): Row => ({ ...row(), run: name });
  assert.equal(featureOf(run('matrix 0.0.79 2026-10-20'), 'run~/(\\d+\\.\\d+\\.\\d+)/'), '0.0.79');
  assert.equal(featureOf(run('matrix 0.0.79'), 'run~/matrix/'), 'matrix');
  assert.equal(featureOf(run('persona x'), 'run~/(\\d+\\.\\d+)/'), '(none)');
  assert.equal(featureOf(run('x'), 'run~/(/'), '(none)');
});

test('ROC curve and AUROC', () => {
  const curve = roc(pts);
  assert.deepEqual(curve[0], { t: Infinity, fpr: 0, tpr: 0 });
  assert.deepEqual(curve.at(-1), { t: 0.1, fpr: 1, tpr: 1 });
  assert.deepEqual(curve.map((c) => [c.fpr, c.tpr]), [[0, 0], [0, 0.5], [0.5, 0.5], [0.5, 1], [1, 1]]);
  // 3 of the 4 positive/negative pairs are ordered right.
  assert.equal(auroc(pts), 0.75);
  assert.equal(auroc([{ p: 0.9, y: true }, { p: 0.1, y: false }]), 1);
  // Ties count half: equal p for both classes is a coin flip.
  assert.equal(auroc([{ p: 0.5, y: true }, { p: 0.5, y: false }]), 0.5);
  assert.equal(auroc([{ p: 0.5, y: true }]), undefined);
  assert.deepEqual(roc([]), []);
});

test('Brier baseline over several questions uses each question\'s own base rate', async () => {
  const { brierBaseline: cellsBaseline, emptyCell, metrics } = await import('../src/summary.ts');
  // q1: 1 yes of 4 (π = 0.25), q2: 2 of 4 (π = 0.5).
  const q1 = { ...emptyCell('g', 'q1', 'noul'), tp: 1, tn: 3 };
  const q2 = { ...emptyCell('g', 'q2', 'noul'), tp: 1, fn: 1, tn: 2 };
  assert.equal(metrics(q1).brierBase, 0.1875);
  assert.equal(cellsBaseline([q1, q2]), (0.1875 + 0.25) / 2);
  assert.equal(cellsBaseline([]), undefined);
});
