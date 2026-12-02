import * as Plot from '@observablehq/plot';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pair } from '../src/compare.ts';
import type { Row } from '../src/format.ts';
import { auroc, confusion, featureOf, labeled, reliability, roc, sweep } from '../src/stats.ts';

export interface Colors {
  yes: string;
  no: string;
  none: string;
  ink: string;
  muted: string;
  grid: string;
}
export interface Words {
  yes: string;
  no: string;
  fp: string;
  fn: string;
}

const MAX_GROUPS = 8;

/** Reads the color tokens from CSS so charts follow light/dark mode. */
export function useColors(): Colors {
  const read = (): Colors => {
    const s = getComputedStyle(document.documentElement);
    const v = (name: string) => s.getPropertyValue(name).trim();
    return { yes: v('--series-yes'), no: v('--series-no'), none: v('--series-none'), ink: v('--text-secondary'), muted: v('--text-muted'), grid: v('--grid') };
  };
  const [colors, setColors] = useState(read);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setColors(read());
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return colors;
}

/** Group label per row; groups past the 8 largest fold into "(other)". */
export function grouper(rows: Row[], split: string) {
  if (split === 'none') return () => '';
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(featureOf(r, split), (counts.get(featureOf(r, split)) ?? 0) + 1);
  const keep = new Set([...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_GROUPS).map(([k]) => k));
  return (r: Row) => (keep.has(featureOf(r, split)) ? featureOf(r, split) : '(other)');
}

/** Facet order (largest groups first, "(other)" last) and labels with the shared prefix trimmed. */
function facetScale(groups: string[]) {
  const names = [...new Set(groups)];
  const real = names.filter((g) => g !== '(other)').sort();
  const domain = [...real, ...(names.includes('(other)') ? ['(other)'] : [])];
  let prefix = real.length > 1 ? real[0] : '';
  for (const g of real) while (prefix && !g.startsWith(prefix)) prefix = prefix.slice(0, -1);
  const short = (g: string) => {
    const s = g === '(other)' || !prefix ? g : g.slice(prefix.length) || g;
    return s.length > 22 ? `…${s.slice(-21)}` : s;
  };
  return { domain, label: null, tickFormat: short, axis: 'right' as const };
}

export function usePlot(make: (width: number) => (SVGSVGElement | HTMLElement) | null, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const node = make(width);
    el.replaceChildren(...(node ? [node] : []));
  }, [width, ...deps]);
  return ref;
}

export const common = (colors: Colors) => ({
  style: { color: colors.ink, background: 'transparent', fontSize: '12px', fontFamily: 'inherit' },
  marginLeft: 48,
});

const BIN_EDGES = Array.from({ length: 21 }, (_, i) => i / 20);

export function Histogram({
  rows,
  t,
  split,
  words,
  colors,
  yScale,
}: {
  rows: Row[];
  t: number;
  split: string;
  words: Words;
  colors: Colors;
  yScale: 'linear' | 'sqrt';
}) {
  const data = useMemo(() => {
    const group = grouper(rows, split);
    const rank = (cls: string) => (cls === words.yes ? 0 : cls === words.no ? 1 : 2);
    return rows
      .filter((r) => r.p !== undefined)
      .map((r) => ({ p: Math.min(r.p!, 0.999999), cls: r.y === undefined ? 'no label' : r.y ? words.yes : words.no, group: group(r) }))
      // Stack order follows first appearance: yes at the bottom, then no, then unlabeled.
      .sort((a, b) => rank(a.cls) - rank(b.cls));
  }, [rows, split, words]);
  const groups = new Set(data.map((d) => d.group)).size;
  const ref = usePlot(
    (width) =>
      Plot.plot({
        ...common(colors),
        width,
        height: split === 'none' ? 260 : Math.min(120 * groups + 40, 900),
        x: { domain: [0, 1], label: 'p', grid: false },
        y: { label: 'answers', grid: true, type: yScale },
        fy: split === 'none' ? undefined : facetScale(data.map((d) => d.group)),
        facet: { marginRight: 170 },
        color: {
          domain: [words.yes, words.no, 'no label'],
          range: [colors.yes, colors.no, colors.none],
          legend: true,
        },
        marks: [
          Plot.rectY(
            data,
            Plot.binX(
              { y: 'count' },
              { x: 'p', fill: 'cls', fy: split === 'none' ? undefined : 'group', thresholds: BIN_EDGES, inset: 1, tip: true } as Plot.BinXInputs<Plot.RectYOptions>,
            ),
          ),
          Plot.ruleY([0], { stroke: colors.muted }),
          Plot.ruleX([t], { stroke: colors.ink, strokeWidth: 2, strokeDasharray: '4,3' }),
        ],
      }),
    [data, t, colors, groups, split, yScale],
  );
  return <div ref={ref} className="chart" />;
}

export function Reliability({ rows, split, colors }: { rows: Row[]; split: string; colors: Colors }) {
  const data = useMemo(() => {
    const group = grouper(rows, split);
    const byGroup = new Map<string, Row[]>();
    for (const r of rows) {
      const g = group(r);
      const list = byGroup.get(g);
      if (list) list.push(r);
      else byGroup.set(g, [r]);
    }
    return [...byGroup].flatMap(([g, rs]) => reliability(labeled(rs)).map((b) => ({ ...b, group: g })));
  }, [rows, split]);
  const groups = new Set(data.map((d) => d.group)).size;
  const ref = usePlot(
    (width) =>
      Plot.plot({
        ...common(colors),
        width,
        height: split === 'none' ? 280 : Math.min(150 * groups + 40, 1400),
        x: { domain: [0, 1], label: 'predicted p (bin mean)' },
        y: { domain: [0, 1], label: 'observed rate', grid: true },
        r: { range: [3, 10] },
        fy: split === 'none' ? undefined : facetScale(data.map((d) => d.group)),
        facet: { marginRight: 170 },
        marks: [
          Plot.line([[0, 0], [1, 1]], { stroke: colors.muted, strokeDasharray: '3,3' }),
          Plot.line(data, { x: 'meanP', y: 'rate', fy: split === 'none' ? undefined : 'group', stroke: colors.yes, strokeWidth: 2 }),
          Plot.dot(data, {
            x: 'meanP',
            y: 'rate',
            r: 'n',
            fy: split === 'none' ? undefined : 'group',
            fill: colors.yes,
            stroke: 'var(--surface-1)',
            strokeWidth: 2,
            tip: true,
            title: (d: (typeof data)[number]) => `p ${d.lo.toFixed(1)}–${d.hi.toFixed(1)}\nmean p ${d.meanP.toFixed(3)}\nobserved ${d.rate.toFixed(3)}\n${d.n} answers`,
          }),
        ],
      }),
    [data, colors, groups, split],
  );
  return <div ref={ref} className="chart" />;
}

export function Sweep({ rows, t, split, words, colors }: { rows: Row[]; t: number; split: string; words: Words; colors: Colors }) {
  const data = useMemo(() => {
    const group = grouper(rows, split);
    const byGroup = new Map<string, Row[]>();
    for (const r of rows) {
      const g = group(r);
      const list = byGroup.get(g);
      if (list) list.push(r);
      else byGroup.set(g, [r]);
    }
    return [...byGroup].flatMap(([g, rs]) =>
      sweep(labeled(rs)).flatMap((s) => [
        { t: s.t, n: s.fp, kind: words.fp, group: g },
        { t: s.t, n: s.fn, kind: words.fn, group: g },
      ]),
    );
  }, [rows, split, words]);
  const groups = new Set(data.map((d) => d.group)).size;
  const fy = split === 'none' ? undefined : 'group';
  const ref = usePlot(
    (width) =>
      Plot.plot({
        ...common(colors),
        width,
        height: split === 'none' ? 280 : Math.min(150 * groups + 40, 1400),
        x: { domain: [0, 1], label: 'threshold' },
        y: { label: 'answers', grid: true },
        fy: split === 'none' ? undefined : facetScale(data.map((d) => d.group)),
        facet: { marginRight: 170 },
        color: { domain: [words.fp, words.fn], range: [colors.no, colors.yes], legend: true },
        marks: [
          Plot.ruleY([0], { stroke: colors.muted }),
          Plot.line(data, { x: 't', y: 'n', stroke: 'kind', fy, strokeWidth: 2 }),
          Plot.ruleX([t], { stroke: colors.ink, strokeWidth: 2, strokeDasharray: '4,3' }),
          Plot.tip(data, Plot.pointerX({ x: 't', y: 'n', fy, stroke: 'kind', title: (d: (typeof data)[number]) => `t ${d.t.toFixed(2)}\n${d.kind}: ${d.n}` })),
        ],
      }),
    [data, t, colors, groups, split],
  );
  return <div ref={ref} className="chart" />;
}

/** Rows by group label (see grouper), largest groups first. */
export function byGroup(rows: Row[], split: string) {
  const group = grouper(rows, split);
  const out = new Map<string, Row[]>();
  for (const r of rows) {
    const g = group(r);
    const list = out.get(g);
    if (list) list.push(r);
    else out.set(g, [r]);
  }
  return [...out].sort((a, b) => (a[0] === '(other)' ? 1 : b[0] === '(other)' ? -1 : b[1].length - a[1].length));
}

const fmtT = (t: number) => (Number.isFinite(t) ? t.toFixed(2) : '∞');

/**
 * ROC curve: true positive rate against false positive rate at every threshold. With a split, the groups are
 * drawn on top of each other (not in facets) so their curves can be compared; each legend entry carries its AUROC.
 * The dot on each curve is the current threshold. Clicking the chart picks the threshold under the pointer.
 */
export function Roc({
  rows,
  t,
  split,
  colors,
  onPick,
}: {
  rows: Row[];
  t: number;
  split: string;
  colors: Colors;
  onPick?: (t: number) => void;
}) {
  const curves = useMemo(
    () =>
      byGroup(rows, split)
        .map(([g, rs]) => {
          const pts = labeled(rs);
          const area = auroc(pts);
          const c = confusion(pts, t);
          const name = split === 'none' ? 'all' : g;
          return {
            name,
            key: area === undefined ? name : `${name} · AUROC ${area.toFixed(3)}`,
            area,
            curve: roc(pts),
            at: { fpr: c.fp + c.tn ? c.fp / (c.fp + c.tn) : 0, tpr: c.tp + c.fn ? c.tp / (c.tp + c.fn) : 0 },
          };
        })
        .filter((c) => c.curve.length),
    [rows, split, t],
  );
  const single = curves.length === 1;
  const ref = usePlot(
    (width) => {
      if (!curves.length) return null;
      const size = Math.min(width, 520);
      const line = curves.flatMap((c) => c.curve.map((d) => ({ ...d, key: c.key })));
      const dots = curves.map((c) => ({ ...c.at, key: c.key }));
      const svg = Plot.plot({
        ...common(colors),
        width: size,
        height: size,
        x: { domain: [0, 1], label: 'false positive rate (FPR)', grid: true },
        y: { domain: [0, 1], label: 'true positive rate (TPR, recall)', grid: true },
        color: single ? undefined : { domain: curves.map((c) => c.key), legend: true },
        marks: [
          // A model that guesses at random sits on the diagonal: AUROC 0.5.
          Plot.line([[0, 0], [1, 1]], { stroke: colors.muted, strokeDasharray: '3,3' }),
          Plot.text([[0.6, 0.6]], { text: () => 'random · 0.5', fill: colors.muted, rotate: -45, dy: -6 }),
          ...(single
            ? [
                // The area under the curve as one closed shape: along the curve, then down the right edge and back.
                Plot.line([...line, { t: -Infinity, fpr: 1, tpr: 0, key: '' }], { x: 'fpr', y: 'tpr', fill: colors.yes, fillOpacity: 0.15, stroke: null }),
                Plot.line(line, { x: 'fpr', y: 'tpr', stroke: colors.yes, strokeWidth: 2 }),
                Plot.text([curves[0]], {
                  x: 0.62,
                  y: 0.25,
                  text: (c: (typeof curves)[number]) => `AUROC ${c.area!.toFixed(3)}`,
                  fill: colors.yes,
                  fontSize: 14,
                  fontWeight: 600,
                }),
                Plot.dot(dots, { x: 'fpr', y: 'tpr', r: 6, fill: colors.yes, stroke: 'var(--surface-1)', strokeWidth: 2 }),
              ]
            : [
                Plot.line(line, { x: 'fpr', y: 'tpr', stroke: 'key', z: 'key', strokeWidth: 2 }),
                Plot.dot(dots, { x: 'fpr', y: 'tpr', r: 5, fill: 'key', stroke: 'var(--surface-1)', strokeWidth: 2 }),
              ]),
          Plot.tip(
            line,
            Plot.pointer({
              x: 'fpr',
              y: 'tpr',
              title: (d: (typeof line)[number]) =>
                `${single ? '' : `${d.key}\n`}threshold ${fmtT(d.t)}\nFPR ${d.fpr.toFixed(3)}\nTPR ${d.tpr.toFixed(3)}${onPick ? '\nclick to use this threshold' : ''}`,
            }),
          ),
        ],
      });
      if (onPick)
        svg.addEventListener('click', () => {
          const v = (svg as unknown as { value?: RocPointWithKey }).value;
          if (v && Number.isFinite(v.t)) onPick(v.t);
        });
      return svg;
    },
    [curves, colors, single],
  );
  return <div ref={ref} className="chart" data-testid="roc" />;
}
type RocPointWithKey = { t: number; fpr: number; tpr: number; key: string };

/** One dot per lined-up sample: p on side A against p on side B. */
export function PairScatter({
  pairs,
  t,
  labels,
  colors,
  onPick,
}: {
  pairs: Pair[];
  t: number;
  labels: { a: string; b: string };
  colors: Colors;
  onPick?: (p: Pair) => void;
}) {
  // Draw unchanged samples first so flips stay on top.
  const order: Record<Pair['change'], number> = { unlabeled: 0, same: 1, better: 2, worse: 3 };
  const data = useMemo(() => [...pairs].sort((x, y) => order[x.change] - order[y.change]), [pairs]);
  const ref = usePlot(
    (width) => {
      const size = Math.min(width, 520);
      const svg = Plot.plot({
        ...common(colors),
        width: size,
        height: size,
        x: { domain: [0, 1], label: `p · ${labels.a}` },
        y: { domain: [0, 1], label: `p · ${labels.b}`, grid: true },
        color: {
          domain: ['worse', 'better', 'same', 'unlabeled'],
          range: [colors.no, colors.yes, colors.none, colors.none],
          legend: true,
        },
        marks: [
          Plot.line([[0, 0], [1, 1]], { stroke: colors.muted, strokeDasharray: '3,3' }),
          Plot.ruleX([t], { stroke: colors.ink, strokeDasharray: '2,3' }),
          Plot.ruleY([t], { stroke: colors.ink, strokeDasharray: '2,3' }),
          Plot.dot(data, {
            x: (d: Pair) => d.a.p,
            y: (d: Pair) => d.b.p,
            fill: 'change',
            r: (d: Pair) => (d.change === 'worse' || d.change === 'better' ? 4 : 2.5),
            fillOpacity: (d: Pair) => (d.change === 'worse' || d.change === 'better' ? 0.9 : 0.45),
            tip: true,
            title: (d: Pair) =>
              `${d.item}\n${d.question}\nexpected ${d.expected ?? '–'}\n${labels.a}: ${d.a.p.toFixed(2)}${d.a.choices.length ? ` (${d.a.choices.join(', ')})` : ''}\n${labels.b}: ${d.b.p.toFixed(2)}${d.b.choices.length ? ` (${d.b.choices.join(', ')})` : ''}`,
          }),
        ],
      });
      if (onPick)
        svg.addEventListener('click', () => {
          const v = (svg as unknown as { value?: Pair }).value;
          if (v) onPick(v);
        });
      return svg;
    },
    [data, colors, t, labels.a, labels.b],
  );
  return <div ref={ref} className="chart" />;
}
