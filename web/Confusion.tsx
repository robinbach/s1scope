import { confusion, type Point } from '../src/stats.ts';
import { Help } from './Help.tsx';

const pct = (v: number | undefined) => (v === undefined ? '–' : `${(v * 100).toFixed(1)}%`);
const ratio = (a: number, b: number) => (b ? a / b : undefined);

/**
 * The 2×2 confusion matrix at threshold t, with the rates read off it. For a choice question "positive" is a
 * right choice and "accepted" is trusted (confidence ≥ t).
 */
export function Confusion({ points, t, type }: { points: Point[]; t: number; type: 'noul' | 'choice' }) {
  const c = confusion(points, t);
  const pos = c.tp + c.fn;
  const neg = c.fp + c.tn;
  const words =
    type === 'noul'
      ? { pos: 'expected yes', neg: 'expected no', acc: 'p ≥ t (accept)', rej: 'p < t (reject)' }
      : { pos: 'right choice', neg: 'wrong choice', acc: 'conf ≥ t (trust)', rej: 'conf < t (not trusted)' };
  const precision = ratio(c.tp, c.tp + c.fp);
  const recall = ratio(c.tp, pos);
  const f1 = precision !== undefined && recall !== undefined && precision + recall ? (2 * precision * recall) / (precision + recall) : undefined;
  const rates: [string, string, number | undefined, string][] = [
    ['TPR', 'recall, sensitivity', recall, 'TP / (TP + FN)'],
    ['FPR', 'fall-out', ratio(c.fp, neg), 'FP / (FP + TN)'],
    ['TNR', 'specificity', ratio(c.tn, neg), 'TN / (TN + FP)'],
    ['Precision', 'PPV', precision, 'TP / (TP + FP)'],
    ['Accuracy', '', ratio(c.tp + c.tn, c.n), '(TP + TN) / all'],
    ['F1', '', f1, '2·P·R / (P + R)'],
    ['Base rate', 'prevalence', ratio(pos, c.n), '(TP + FN) / all'],
  ];
  const cell = (label: string, n: number, kind: 'ok' | 'bad') => (
    <td className={`cm-cell cm-${kind}`} title={`${label}: ${n} of ${c.n}`}>
      <span className="cm-name">{label}</span>
      <span className="cm-n">{n}</span>
      <span className="cm-share">{pct(ratio(n, c.n))}</span>
    </td>
  );
  return (
    <div className="confusion" data-testid="confusion">
      <table className="cm">
        <thead>
          <tr>
            <th />
            <th>{words.acc}</th>
            <th>{words.rej}</th>
            <th>total</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>{words.pos}</th>
            {cell('TP', c.tp, 'ok')}
            {cell('FN', c.fn, 'bad')}
            <td className="cm-total">{pos}</td>
          </tr>
          <tr>
            <th>{words.neg}</th>
            {cell('FP', c.fp, 'bad')}
            {cell('TN', c.tn, 'ok')}
            <td className="cm-total">{neg}</td>
          </tr>
          <tr>
            <th>total</th>
            <td className="cm-total">{c.tp + c.fp}</td>
            <td className="cm-total">{c.fn + c.tn}</td>
            <td className="cm-total">{c.n}</td>
          </tr>
        </tbody>
      </table>
      <table className="rates">
        <tbody>
          {rates.map(([name, alias, v, formula]) => (
            <tr key={name}>
              <th>
                {name}
                {alias && <span className="muted"> · {alias}</span>}
              </th>
              <td className="num">{pct(v)}</td>
              <td className="muted mono">{formula}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Move the threshold to see the counts shift between columns: TPR and FPR are the dot on the ROC curve.{' '}
        <Help guide="dashboard" section="roc-curve-and-confusion-matrix" />
      </p>
    </div>
  );
}
