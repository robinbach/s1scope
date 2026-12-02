import * as Plot from '@observablehq/plot';
import { useMemo, useState, type ReactNode } from 'react';
import {
  atThreshold, auprc, auprcInterval, aurocInterval, bestF1, cdf, choiceMatrix, costCurve, gains, ks, metricSweep,
  percentile, prCurve, riskCoverage, stability,
} from '../src/curves.ts';
import type { Row } from '../src/format.ts';
import { auroc, labeled } from '../src/stats.ts';
import { byGroup, common, usePlot, type Colors } from './charts.tsx';
import { Help } from './Help.tsx';

const fmt = (x: number | undefined, d = 3) => (x === undefined || Number.isNaN(x) ? '–' : x.toFixed(d));
const pct = (x: number | undefined) => (x === undefined || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(1)}%`);
const fmtT = (t: number) => (Number.isFinite(t) ? t.toFixed(2) : '∞');

interface Props {
  rows: Row[];
  t: number;
  split: string;
  type: Row['type'];
  colors: Colors;
  setT: (t: number) => void;
  onOpen: (r: Row) => void;
}

/** Labeled points per group; one group named "all" without a split. Groups with no labeled answers are left out. */
function useGroups(rows: Row[], split: string) {
  return useMemo(
    () =>
      byGroup(rows, split)
        .map(([g, rs]) => ({ name: split === 'none' ? 'all' : g, rows: rs, points: labeled(rs) }))
        .filter((g) => g.points.length),
    [rows, split],
  );
}

function Fig({ title, help, children, wide }: { title: ReactNode; help: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className={wide ? 'wide' : undefined}>
      <figcaption>
        {title} <Help guide="analysis" section={help} />
      </figcaption>
      {children}
    </figure>
  );
}

/** A click on a plot whose pointer holds a datum with a finite `t` moves the threshold there. */
function pickable(svg: SVGSVGElement | HTMLElement, setT: (t: number) => void) {
  svg.addEventListener('click', () => {
    const v = (svg as unknown as { value?: { t?: number } }).value;
    if (v && typeof v.t === 'number' && Number.isFinite(v.t)) setT(v.t);
  });
  return svg;
}

export function AnalysisView({ rows, t, split, type, colors, setT, onOpen }: Props) {
  const groups = useGroups(rows, split);
  const pooled = useMemo(() => labeled(rows), [rows]);
  const hasBoth = pooled.some((d) => d.y) && pooled.some((d) => !d.y);
  const words = type === 'noul' ? { pos: 'expected yes', neg: 'expected no' } : { pos: 'right', neg: 'wrong' };

  return (
    <div className="analysis">
      {!pooled.length ? (
        <p className="muted note">No labels for this question: these charts need labels. The latency chart below works without them.</p>
      ) : (
        <>
          {!hasBoth && <p className="muted note">Only one kind of label here ({pooled[0].y ? words.pos : words.neg}): curves that compare the two are empty.</p>}
          <h3>Ranking: does p put the {words.pos} answers first?</h3>
          <div className="pair">
            <Fig title={`PR curve: precision vs recall${split !== 'none' ? `, one curve per ${split}` : ''} (click to pick a threshold)`} help="pr-curve-and-auprc">
              <PrChart groups={groups} t={t} colors={colors} setT={setT} />
            </Fig>
            <Fig title="Cumulative gain: share of positives found, taking the highest p first" help="gain-and-lift">
              <GainChart groups={groups} colors={colors} setT={setT} />
            </Fig>
          </div>
          <div className="pair">
            <Fig title="Separation: cumulative share of each class below p, and the KS gap" help="separation-and-ks">
              <CdfChart points={pooled} t={t} colors={colors} words={words} />
            </Fig>
            <Fig title={type === 'choice' ? 'Risk–coverage: trust fewer answers, how many of the trusted are wrong?' : 'Risk–coverage: accept fewer answers, how many of the accepted are wrong?'} help="risk-coverage">
              <RiskCoverageChart groups={groups} t={t} colors={colors} setT={setT} />
            </Fig>
          </div>

          <h3>Choosing the threshold</h3>
          <div className="pair">
            <Fig title="Scores at every threshold: F1, MCC, accuracy, precision, recall" help="scores-at-every-threshold">
              <ScoreSweep points={pooled} t={t} colors={colors} setT={setT} />
            </Fig>
            <Fig title="Expected cost per answer at every threshold" help="cost-curve">
              <CostChart points={pooled} t={t} colors={colors} setT={setT} type={type} />
            </Fig>
          </div>

          <h3>How sure are the numbers, and how do groups differ?</h3>
          <div className="pair">
            <Fig title={`AUROC and AUPRC with 95% bootstrap intervals${split !== 'none' ? `, per ${split}` : ''}`} help="bootstrap-intervals">
              <Intervals groups={groups} colors={colors} />
            </Fig>
            <Fig title={split === 'none' ? 'Metrics per group' : `Metrics per ${split} at t = ${t.toFixed(2)}`} help="metrics-per-group">
              {split === 'none' ? (
                <p className="muted note">Pick a feature in Split by (a tag, run, model or version) to compare its groups here.</p>
              ) : (
                <GroupMetrics groups={groups} t={t} colors={colors} />
              )}
            </Fig>
          </div>

          {type === 'choice' && (
            <>
              <h3>Which options get confused?</h3>
              <Fig title="Expected option (rows) against chosen option (columns), share of each row" help="choice-confusion" wide>
                <ChoiceHeatmap rows={rows} colors={colors} />
              </Fig>
            </>
          )}
        </>
      )}

      <h3>Repeats and speed</h3>
      <div className="pair">
        <Fig title="Stability: spread of p for the same item asked more than once" help="stability">
          <Stability rows={rows} t={t} colors={colors} onOpen={onOpen} />
        </Fig>
        <Fig title={`Latency per call${split !== 'none' ? `, per ${split}` : ''}`} help="latency">
          <Latency rows={rows} split={split} colors={colors} />
        </Fig>
      </div>
    </div>
  );
}

type Group = ReturnType<typeof useGroups>[number];

function PrChart({ groups, t, colors, setT }: { groups: Group[]; t: number; colors: Colors; setT: (t: number) => void }) {
  const curves = useMemo(
    () =>
      groups
        .map((g) => {
          const area = auprc(g.points);
          const base = g.points.filter((d) => d.y).length / g.points.length;
          const m = atThreshold(g.points, t);
          const key = area === undefined ? g.name : `${g.name} · AUPRC ${area.toFixed(3)} (random ${base.toFixed(3)})`;
          return { key, area, base, curve: prCurve(g.points), at: { recall: m.recall ?? 0, precision: m.precision ?? 1 } };
        })
        .filter((c) => c.curve.length),
    [groups, t],
  );
  const single = curves.length === 1;
  const ref = usePlot(
    (width) => {
      if (!curves.length) return null;
      const size = Math.min(width, 520);
      const line = curves.flatMap((c) => c.curve.map((d) => ({ ...d, key: c.key })));
      return pickable(
        Plot.plot({
          ...common(colors),
          width: size,
          height: size,
          x: { domain: [0, 1], label: 'recall (TPR)', grid: true },
          y: { domain: [0, 1], label: 'precision', grid: true },
          color: single ? undefined : { domain: curves.map((c) => c.key), legend: true },
          marks: [
            // A random ranking keeps precision at the base rate whatever the recall.
            Plot.ruleY(curves, { y: 'base', stroke: single ? colors.muted : 'key', strokeDasharray: '3,3' }),
            ...(single
              ? [
                  Plot.line([...line, { t: -Infinity, recall: 1, precision: 0, key: '' }, { t: -Infinity, recall: 0, precision: 0, key: '' }], {
                    x: 'recall', y: 'precision', fill: colors.yes, fillOpacity: 0.15, stroke: null, curve: 'step-before',
                  }),
                  Plot.line(line, { x: 'recall', y: 'precision', stroke: colors.yes, strokeWidth: 2, curve: 'step-before' }),
                  Plot.text([curves[0]], { x: 0.05, y: 0.12, textAnchor: 'start', text: (c: (typeof curves)[number]) => `AUPRC ${c.area!.toFixed(3)} · random = base rate ${c.base.toFixed(3)}`, fill: colors.yes, fontSize: 13, fontWeight: 600 }),
                ]
              : [Plot.line(line, { x: 'recall', y: 'precision', stroke: 'key', z: 'key', strokeWidth: 2, curve: 'step-before' })]),
            Plot.dot(curves.map((c) => ({ ...c.at, key: c.key })), { x: 'recall', y: 'precision', r: 5, fill: single ? colors.yes : 'key', stroke: 'var(--surface-1)', strokeWidth: 2 }),
            Plot.tip(line, Plot.pointer({ x: 'recall', y: 'precision', title: (d: (typeof line)[number]) => `${single ? '' : `${d.key}\n`}threshold ${fmtT(d.t)}\nrecall ${d.recall.toFixed(3)}\nprecision ${d.precision.toFixed(3)}` })),
          ],
        }),
        setT,
      );
    },
    [curves, colors, single],
  );
  return <div ref={ref} className="chart" data-testid="pr" />;
}

function GainChart({ groups, colors, setT }: { groups: Group[]; colors: Colors; setT: (t: number) => void }) {
  const curves = useMemo(
    () =>
      groups
        .map((g) => ({ key: g.name, base: g.points.filter((d) => d.y).length / g.points.length, curve: gains(g.points) }))
        .filter((c) => c.curve.length),
    [groups],
  );
  const single = curves.length === 1;
  const ref = usePlot(
    (width) => {
      if (!curves.length) return null;
      const size = Math.min(width, 520);
      const line = curves.flatMap((c) => c.curve.map((d) => ({ ...d, key: c.key })));
      // The best possible ranking finds every positive first: it reaches 1 at taken = base rate.
      const perfect = single ? [{ taken: 0, gain: 0 }, { taken: curves[0].base, gain: 1 }, { taken: 1, gain: 1 }] : [];
      return pickable(
        Plot.plot({
          ...common(colors),
          width: size,
          height: size,
          x: { domain: [0, 1], label: 'share of answers taken, highest p first', grid: true },
          y: { domain: [0, 1], label: 'share of positives found (gain)', grid: true },
          color: single ? undefined : { domain: curves.map((c) => c.key), legend: true },
          marks: [
            Plot.line([[0, 0], [1, 1]], { stroke: colors.muted, strokeDasharray: '3,3' }),
            Plot.line(perfect, { x: 'taken', y: 'gain', stroke: colors.none, strokeDasharray: '1,3' }),
            Plot.line(line, { x: 'taken', y: 'gain', stroke: single ? colors.yes : 'key', z: 'key', strokeWidth: 2 }),
            Plot.tip(
              line,
              Plot.pointer({
                x: 'taken',
                y: 'gain',
                title: (d: (typeof line)[number]) =>
                  `${single ? '' : `${d.key}\n`}threshold ${fmtT(d.t)}\ntaken ${pct(d.taken)}\nfound ${pct(d.gain)} of positives\nlift ${Number.isFinite(d.lift) ? d.lift.toFixed(1) : '–'}× random`,
              }),
            ),
          ],
        }),
        setT,
      );
    },
    [curves, colors, single],
  );
  return (
    <>
      <div ref={ref} className="chart" data-testid="gain" />
      <p className="muted small">Dashed: random (gain = share taken). Dotted: a perfect ranking. Lift is gain ÷ share taken.</p>
    </>
  );
}

function CdfChart({ points, t, colors, words }: { points: ReturnType<typeof labeled>; t: number; colors: Colors; words: { pos: string; neg: string } }) {
  const data = useMemo(() => {
    const pos = cdf(points.filter((d) => d.y).map((d) => d.p)).map((d) => ({ ...d, cls: words.pos }));
    const neg = cdf(points.filter((d) => !d.y).map((d) => d.p)).map((d) => ({ ...d, cls: words.neg }));
    // Start each step line at p = 0 with share 0.
    const start = (cls: string, list: unknown[]) => (list.length ? [{ p: 0, share: 0, cls }] : []);
    return { lines: [...start(words.neg, neg), ...neg, ...start(words.pos, pos), ...pos], ks: ks(points) };
  }, [points, words]);
  const ref = usePlot(
    (width) =>
      Plot.plot({
        ...common(colors),
        width,
        height: 300,
        x: { domain: [0, 1], label: 'p' },
        y: { domain: [0, 1], label: 'share of the class with p at or below', grid: true },
        color: { domain: [words.pos, words.neg], range: [colors.yes, colors.no], legend: true },
        marks: [
          Plot.line(data.lines, { x: 'p', y: 'share', stroke: 'cls', z: 'cls', curve: 'step-after', strokeWidth: 2 }),
          Plot.ruleX([t], { stroke: colors.ink, strokeWidth: 1, strokeDasharray: '4,3' }),
          ...(data.ks
            ? [
                Plot.ruleX([data.ks], { x: 'at', y1: 'posShare', y2: 'negShare', stroke: colors.ink, strokeWidth: 3 }),
                Plot.text([data.ks], { x: 'at', y: (d: { negShare: number; posShare: number }) => (d.negShare + d.posShare) / 2, text: (d: { ks: number }) => `KS ${d.ks.toFixed(3)}`, dx: 8, textAnchor: 'start', fill: colors.ink, fontWeight: 600 }),
              ]
            : []),
          Plot.tip(data.lines, Plot.pointerX({ x: 'p', y: 'share', stroke: 'cls', title: (d: { p: number; share: number; cls: string }) => `${d.cls}\n${pct(d.share)} have p ≤ ${d.p.toFixed(2)}` })),
        ],
      }),
    [data, t, colors, words],
  );
  return (
    <>
      <div ref={ref} className="chart" data-testid="cdf" />
      {data.ks && (
        <p className="muted small">
          KS = {data.ks.ks.toFixed(3)} at p = {data.ks.at.toFixed(2)}: there, {pct(data.ks.negShare)} of the {words.neg} answers but only {pct(data.ks.posShare)} of the {words.pos} ones are at or below.
        </p>
      )}
    </>
  );
}

function RiskCoverageChart({ groups, t, colors, setT }: { groups: Group[]; t: number; colors: Colors; setT: (t: number) => void }) {
  const curves = useMemo(
    () =>
      groups.map((g) => {
        const m = atThreshold(g.points, t);
        const n = g.points.length;
        return { key: g.name, curve: riskCoverage(g.points), at: { coverage: (m.tp + m.fp) / n, risk: m.tp + m.fp ? m.fp / (m.tp + m.fp) : 0 } };
      }),
    [groups, t],
  );
  const single = curves.length === 1;
  const ref = usePlot(
    (width) => {
      if (!curves.length) return null;
      const line = curves.flatMap((c) => c.curve.map((d) => ({ ...d, key: c.key })));
      return pickable(
        Plot.plot({
          ...common(colors),
          width,
          height: 300,
          x: { domain: [0, 1], label: 'coverage: share accepted' },
          y: { label: 'risk: share of accepted that are wrong', grid: true, tickFormat: '%' },
          color: single ? undefined : { domain: curves.map((c) => c.key), legend: true },
          marks: [
            Plot.ruleY([0], { stroke: colors.muted }),
            Plot.line(line, { x: 'coverage', y: 'risk', stroke: single ? colors.no : 'key', z: 'key', strokeWidth: 2 }),
            Plot.dot(curves.map((c) => ({ ...c.at, key: c.key })), { x: 'coverage', y: 'risk', r: 5, fill: single ? colors.no : 'key', stroke: 'var(--surface-1)', strokeWidth: 2 }),
            Plot.tip(line, Plot.pointer({ x: 'coverage', y: 'risk', title: (d: (typeof line)[number]) => `${single ? '' : `${d.key}\n`}threshold ${fmtT(d.t)}\naccepted ${pct(d.coverage)}\nwrong among them ${pct(d.risk)}` })),
          ],
        }),
        setT,
      );
    },
    [curves, colors, single],
  );
  return <div ref={ref} className="chart" data-testid="risk" />;
}

const SCORES = ['F1', 'MCC', 'accuracy', 'precision', 'recall'] as const;

function ScoreSweep({ points, t, colors, setT }: { points: ReturnType<typeof labeled>; t: number; colors: Colors; setT: (t: number) => void }) {
  const { data, best } = useMemo(() => {
    const sweep = metricSweep(points);
    const data = sweep.flatMap((m) =>
      (
        [
          ['F1', m.f1],
          ['MCC', m.mcc],
          ['accuracy', m.accuracy],
          ['precision', m.precision],
          ['recall', m.recall],
        ] as const
      )
        .filter(([, v]) => v !== undefined)
        .map(([score, v]) => ({ t: m.t, score, v: v! })),
    );
    return { data, best: bestF1(points) };
  }, [points]);
  const ref = usePlot(
    (width) =>
      pickable(
        Plot.plot({
          ...common(colors),
          width,
          height: 300,
          x: { domain: [0, 1], label: 'threshold' },
          y: { domain: [-0.1, 1], label: 'score', grid: true },
          color: { domain: [...SCORES], legend: true },
          marks: [
            Plot.ruleY([0], { stroke: colors.muted }),
            Plot.line(data, { x: 't', y: 'v', stroke: 'score', strokeWidth: (d: { score: string }) => (d.score === 'F1' || d.score === 'MCC' ? 2.5 : 1.2) }),
            Plot.ruleX([t], { stroke: colors.ink, strokeWidth: 2, strokeDasharray: '4,3' }),
            ...(best ? [Plot.dot([best], { x: 't', y: 'f1', r: 5, stroke: colors.ink, fill: 'var(--surface-1)', strokeWidth: 2 })] : []),
            Plot.tip(data, Plot.pointerX({ x: 't', y: 'v', stroke: 'score', title: (d: { t: number; score: string; v: number }) => `t ${d.t.toFixed(2)}\n${d.score} ${d.v.toFixed(3)}` })),
          ],
        }),
        setT,
      ),
    [data, best, t, colors],
  );
  const now = atThreshold(points, t);
  return (
    <>
      <div ref={ref} className="chart" data-testid="scores" />
      <p className="muted small">
        At t = {t.toFixed(2)}: F1 {fmt(now.f1)}, MCC {fmt(now.mcc)}.{' '}
        {best && (
          <>
            Highest F1 {fmt(best.f1)} at t = {best.t.toFixed(2)} (open dot){' '}
            <button className="link" onClick={() => setT(best.t)} disabled={best.t === t}>
              use it
            </button>
          </>
        )}
      </p>
    </>
  );
}

function CostChart({ points, t, colors, setT, type }: { points: ReturnType<typeof labeled>; t: number; colors: Colors; setT: (t: number) => void; type: Row['type'] }) {
  const [costFp, setCostFp] = useState(1);
  const [costFn, setCostFn] = useState(1);
  const curve = useMemo(() => costCurve(points, costFp, costFn), [points, costFp, costFn]);
  const best = curve.reduce((b, c) => (c.cost < b.cost ? c : b), curve[0]);
  const now = curve.reduce((b, c) => (Math.abs(c.t - t) < Math.abs(b.t - t) ? c : b), curve[0]);
  const ref = usePlot(
    (width) =>
      pickable(
        Plot.plot({
          ...common(colors),
          width,
          height: 260,
          x: { domain: [0, 1], label: 'threshold' },
          y: { label: 'cost per answer', grid: true, zero: true },
          marks: [
            Plot.line(curve, { x: 't', y: 'cost', stroke: colors.yes, strokeWidth: 2 }),
            Plot.ruleX([t], { stroke: colors.ink, strokeWidth: 2, strokeDasharray: '4,3' }),
            Plot.dot([best], { x: 't', y: 'cost', r: 5, stroke: colors.ink, fill: 'var(--surface-1)', strokeWidth: 2 }),
            Plot.tip(curve, Plot.pointerX({ x: 't', y: 'cost', title: (d: (typeof curve)[number]) => `t ${d.t.toFixed(2)}\ncost ${d.cost.toFixed(4)} per answer\n${d.fp} FP · ${d.fn} FN` })),
          ],
        }),
        setT,
      ),
    [curve, best, t, colors],
  );
  const input = (label: string, value: number, set: (v: number) => void) => (
    <label>
      <span>{label}</span>
      <input type="number" min={0} step={0.5} value={value} onChange={(e) => set(Math.max(0, Number(e.target.value) || 0))} />
    </label>
  );
  return (
    <>
      <div className="controls costs">
        {input(type === 'choice' ? 'cost of trusting a wrong one' : 'cost of a false accept (FP)', costFp, setCostFp)}
        {input(type === 'choice' ? 'cost of doubting a right one' : 'cost of a false reject (FN)', costFn, setCostFn)}
      </div>
      <div ref={ref} className="chart" data-testid="cost" />
      <p className="muted small">
        At t = {t.toFixed(2)}: {fmt(now.cost, 4)} per answer. Cheapest: {fmt(best.cost, 4)} at t = {best.t.toFixed(2)} (open dot){' '}
        <button className="link" onClick={() => setT(best.t)} disabled={best.t === t}>
          use it
        </button>
      </p>
    </>
  );
}

function Intervals({ groups, colors }: { groups: Group[]; colors: Colors }) {
  const data = useMemo(() => {
    const rounds = (n: number) => (n > 20000 ? 50 : n > 5000 ? 100 : 200);
    return groups.flatMap((g) =>
      (
        [
          ['AUROC', aurocInterval(g.points, rounds(g.points.length))],
          ['AUPRC', auprcInterval(g.points, rounds(g.points.length))],
        ] as const
      )
        .filter(([, iv]) => iv)
        .map(([metric, iv]) => ({ group: g.name, metric, ...iv!, pos: g.points.filter((d) => d.y).length, n: g.points.length })),
    );
  }, [groups]);
  const names = [...new Set(data.map((d) => d.group))];
  const plot = (metric: 'AUROC' | 'AUPRC') => (width: number) => {
    const rows = data.filter((d) => d.metric === metric);
    if (!rows.length) return null;
    return Plot.plot({
      ...common(colors),
      marginLeft: 150,
      width,
      height: 40 + names.length * 24,
      x: { label: `${metric} with 95% interval`, grid: true, nice: true },
      y: { domain: names, label: null, tickFormat: (s: string) => (s.length > 22 ? `…${s.slice(-21)}` : s) },
      marks: [
        Plot.ruleY(rows, { y: 'group', x1: 'lo', x2: 'hi', stroke: colors.yes, strokeWidth: 4, strokeOpacity: 0.45 }),
        Plot.dot(rows, { y: 'group', x: 'value', r: 4, fill: colors.yes }),
        Plot.tip(rows, Plot.pointerY({ y: 'group', x: 'value', title: (d: (typeof data)[number]) => `${d.group}\n${d.metric} ${d.value.toFixed(3)}\n95%: ${d.lo.toFixed(3)} – ${d.hi.toFixed(3)}\n${d.pos} positives of ${d.n}` })),
      ],
    });
  };
  const refRoc = usePlot(plot('AUROC'), [data, colors]);
  const refPr = usePlot(plot('AUPRC'), [data, colors]);
  return (
    <>
      <div ref={refRoc} className="chart" data-testid="intervals" />
      <div ref={refPr} className="chart" />
      <table className="mini">
        <thead>
          <tr>
            <th>group</th>
            <th>metric</th>
            <th className="num">value</th>
            <th className="num">95% interval</th>
            <th className="num">positives / answers</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={`${d.group}-${d.metric}`}>
              <td className="clip">{d.group}</td>
              <td>{d.metric}</td>
              <td className="num">{d.value.toFixed(3)}</td>
              <td className="num">
                {d.lo.toFixed(3)} – {d.hi.toFixed(3)}
              </td>
              <td className="num">
                {d.pos} / {d.n}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const GROUP_METRICS = ['AUROC', 'AUPRC', 'precision', 'recall', 'F1'] as const;

function GroupMetrics({ groups, t, colors }: { groups: Group[]; t: number; colors: Colors }) {
  const data = useMemo(
    () =>
      groups.flatMap((g) => {
        const m = atThreshold(g.points, t);
        const values: Record<(typeof GROUP_METRICS)[number], number | undefined> = {
          AUROC: auroc(g.points),
          AUPRC: auprc(g.points),
          precision: m.precision,
          recall: m.recall,
          F1: m.f1,
        };
        return GROUP_METRICS.filter((k) => values[k] !== undefined).map((metric) => ({ group: g.name, metric, v: values[metric]!, n: g.points.length }));
      }),
    [groups, t],
  );
  const names = [...new Set(data.map((d) => d.group))];
  const ref = usePlot(
    (width) =>
      data.length
        ? Plot.plot({
            ...common(colors),
            marginLeft: 150,
            width,
            height: 40 + GROUP_METRICS.length * (names.length * 16 + 14),
            marginRight: 80,
            // Room right of 1 for the value labels, before the metric names of the facets.
            x: { domain: [0, 1.15], ticks: [0, 0.25, 0.5, 0.75, 1], label: 'value', grid: true },
            y: { domain: names, label: null, tickFormat: (s: string) => (s.length > 22 ? `…${s.slice(-21)}` : s) },
            fy: { domain: [...GROUP_METRICS], label: null },
            color: { domain: names },
            marks: [
              Plot.barX(data, { fy: 'metric', y: 'group', x: 'v', fill: 'group', inset: 1 }),
              Plot.text(data, { fy: 'metric', y: 'group', x: 'v', text: (d: { v: number }) => d.v.toFixed(3), dx: 4, textAnchor: 'start', fill: colors.ink, fontSize: 10 }),
              Plot.tip(data, Plot.pointerY({ fy: 'metric', y: 'group', x: 'v', title: (d: (typeof data)[number]) => `${d.group}\n${d.metric} ${d.v.toFixed(3)}\n${d.n} labeled answers` })),
            ],
          })
        : null,
    [data, colors],
  );
  return (
    <>
      <div ref={ref} className="chart" data-testid="group-metrics" />
      <p className="muted small">AUROC and AUPRC do not depend on t; precision, recall and F1 are at t. Small groups move a lot: check the intervals beside this.</p>
    </>
  );
}

function ChoiceHeatmap({ rows, colors }: { rows: Row[]; colors: Colors }) {
  const m = useMemo(() => choiceMatrix(rows), [rows]);
  const ref = usePlot(
    (width) =>
      m.cells.length
        ? Plot.plot({
            ...common(colors),
            marginLeft: 110,
            marginTop: 70,
            marginBottom: 10,
            width: Math.min(width, 120 + m.chosen.length * 70),
            height: 90 + m.expected.length * 34,
            x: { domain: m.chosen, label: 'chosen', axis: 'top', tickRotate: -30 },
            y: { domain: m.expected, label: 'expected' },
            color: { type: 'linear', domain: [0, 1], range: ['transparent', colors.yes] },
            marks: [
              Plot.cell(m.cells, { x: 'chosen', y: 'expected', fill: 'share', inset: 1 }),
              Plot.cell(m.cells.filter((c) => c.expected !== c.chosen), { x: 'chosen', y: 'expected', stroke: colors.no, strokeWidth: 1.5, inset: 1.5 }),
              Plot.text(m.cells, { x: 'chosen', y: 'expected', text: (d: { n: number }) => String(d.n), fill: (d: { share: number }) => (d.share > 0.5 ? 'white' : colors.ink), fontSize: 11 }),
              Plot.tip(m.cells, Plot.pointer({ x: 'chosen', y: 'expected', title: (d: (typeof m.cells)[number]) => `expected ${d.expected}\nchosen ${d.chosen}\n${d.n} answers, ${pct(d.share)} of this row` })),
            ],
          })
        : null,
    [m, colors],
  );
  return m.cells.length ? (
    <>
      <div ref={ref} className="chart" data-testid="choice-matrix" />
      <p className="muted small">The diagonal is right. Cells off it (outlined) are mix-ups; color is the share of the row, the number the count.</p>
    </>
  ) : (
    <p className="muted note">No answers with an expected option.</p>
  );
}

function Stability({ rows, t, colors, onOpen }: { rows: Row[]; t: number; colors: Colors; onOpen: (r: Row) => void }) {
  const spreads = useMemo(() => stability(rows, t), [rows, t]);
  const flips = spreads.filter((s) => s.flips).length;
  const ref = usePlot(
    (width) =>
      spreads.length
        ? Plot.plot({
            ...common(colors),
            width,
            height: 220,
            x: { label: 'standard deviation of p for one item', domain: [0, Math.max(0.05, ...spreads.map((s) => s.sd))] },
            y: { label: 'items', grid: true, type: 'sqrt' },
            color: { domain: ['decision flips at t', 'same decision'], range: [colors.no, colors.yes], legend: true },
            marks: [
              Plot.rectY(spreads, Plot.binX({ y: 'count' }, { x: 'sd', fill: (d: (typeof spreads)[number]) => (d.flips ? 'decision flips at t' : 'same decision'), thresholds: 30, inset: 1, tip: true } as Plot.BinXInputs<Plot.RectYOptions>)),
              Plot.ruleY([0], { stroke: colors.muted }),
            ],
          })
        : null,
    [spreads, colors],
  );
  if (!spreads.length) return <p className="muted note">No item here was asked more than once (same item and question in several runs or repeats).</p>;
  const sds = spreads.map((s) => s.sd);
  const open = (s: (typeof spreads)[number]) => {
    const r = rows.find((r) => r.item === s.item && r.question === s.question && r.p === s.max);
    if (r) onOpen(r);
  };
  return (
    <>
      <p className="muted small">
        {spreads.length} items asked {Math.min(...spreads.map((s) => s.n))}–{Math.max(...spreads.map((s) => s.n))} times. Median spread {fmt(percentile(sds, 0.5))}, largest {fmt(sds[0])}.{' '}
        <b>{flips}</b> items ({pct(flips / spreads.length)}) get a different decision at t = {t.toFixed(2)} on different calls.
      </p>
      <div ref={ref} className="chart" data-testid="stability" />
      <table className="mini clickable">
        <thead>
          <tr>
            <th>item</th>
            <th className="num">calls</th>
            <th className="num">p min – max</th>
            <th className="num">sd</th>
            <th>label</th>
          </tr>
        </thead>
        <tbody>
          {spreads.slice(0, 8).map((s) => (
            <tr key={s.key} onClick={() => open(s)} className={s.flips ? 'flip' : undefined}>
              <td className="clip mono" title={s.item}>
                {s.item}
              </td>
              <td className="num">{s.n}</td>
              <td className="num">
                {s.min.toFixed(2)} – {s.max.toFixed(2)}
              </td>
              <td className="num">{s.sd.toFixed(3)}</td>
              <td>{s.y === undefined ? '–' : s.y ? 'yes/right' : 'no/wrong'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Latency({ rows, split, colors }: { rows: Row[]; split: string; colors: Colors }) {
  const { data, stats } = useMemo(() => {
    // One call can answer several questions; count each call once.
    const seen = new Set<string>();
    const calls = rows.filter((r) => r.ms !== undefined && !seen.has(r.id) && seen.add(r.id));
    const groups = byGroup(calls, split).map(([g, rs]) => ({ name: split === 'none' ? 'all' : g, ms: rs.map((r) => r.ms!) }));
    return {
      data: groups.flatMap((g) => g.ms.map((ms) => ({ ms, group: g.name }))),
      stats: groups.map((g) => ({ name: g.name, n: g.ms.length, p50: percentile(g.ms, 0.5), p95: percentile(g.ms, 0.95), p99: percentile(g.ms, 0.99) })),
    };
  }, [rows, split]);
  const single = stats.length <= 1;
  const all = stats.length === 1 ? stats[0] : undefined;
  // Leave the slowest 0.5% out of the histogram so a few outliers do not squeeze it.
  const cut = useMemo(() => (percentile(data.map((d) => d.ms), 0.995) ?? 0) * 1.05, [data]);
  const shown = useMemo(() => data.filter((d) => d.ms <= cut), [data, cut]);
  const ref = usePlot(
    (width) =>
      data.length
        ? Plot.plot({
            ...common(colors),
            width,
            height: 240,
            x: { label: 'ms', domain: [0, cut] },
            y: { label: 'calls', grid: true },
            color: single ? undefined : { domain: stats.map((s) => s.name), legend: true },
            marks: [
              Plot.rectY(
                shown,
                Plot.binX({ y: 'count' }, { x: 'ms', fill: single ? colors.yes : 'group', mixBlendMode: single ? undefined : 'multiply', fillOpacity: single ? 1 : 0.5, thresholds: 40, inset: 0.5, tip: true } as Plot.BinXInputs<Plot.RectYOptions>),
              ),
              Plot.ruleY([0], { stroke: colors.muted }),
              ...(all
                ? (['p50', 'p95', 'p99'] as const).map((k) =>
                    Plot.ruleX([all[k]!], { stroke: colors.ink, strokeDasharray: k === 'p50' ? '' : '4,3' }),
                  )
                : []),
            ],
          })
        : null,
    [shown, cut, stats, colors, single],
  );
  if (!data.length) return <p className="muted note">No latency (ms) in these calls.</p>;
  return (
    <>
      <div ref={ref} className="chart" data-testid="latency" />
      <table className="mini">
        <thead>
          <tr>
            <th>group</th>
            <th className="num">calls</th>
            <th className="num">p50</th>
            <th className="num">p95</th>
            <th className="num">p99</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => (
            <tr key={s.name}>
              <td className="clip">{s.name}</td>
              <td className="num">{s.n}</td>
              <td className="num">{s.p50} ms</td>
              <td className="num">{s.p95} ms</td>
              <td className="num">{s.p99} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
