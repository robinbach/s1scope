/**
 * What the Versions page shows, as the address: `#versions?<parameters>`, so any view can be linked to.
 *
 *   by=source                  what a version is (default: the service version, see docs/format.md#source);
 *                              any feature: model, run, tag:<name>, run~/<regex>/
 *   g=<version>&g=<version>    the versions shown (default: every version)
 *   view=compare&a=…&b=…       compare two versions question by question (default: overview)
 *   metric=brier               what the matrix and the comparison show: accuracy (default), right, brier, ece
 *   q=/^move/                  questions whose name matches (text or /regex/)
 *   top=10                     only the questions with the most labeled answers
 *   sort=ece                   the question table's order
 *   filter=tag:lang=en         sidebar filters, as on the dashboard (see url.ts)
 *
 * Everything is optional; values the data does not have fall back to the defaults.
 */
import { DEFAULT_BY } from '../src/summary.ts';
import { versionsHash } from './nav.ts';
import { formatFilters, parseFilters, type FilterGroup } from './tags.ts';

export const METRICS = ['accuracy', 'right', 'brier', 'ece'] as const;
export type Metric = (typeof METRICS)[number];

export interface VersionsView {
  by: string;
  /** Versions shown; empty means all of them. */
  g: string[];
  view: 'overview' | 'compare';
  a?: string;
  b?: string;
  metric: Metric;
  q: string;
  top?: number;
  sort?: string;
  filters: FilterGroup[];
}

export const emptyVersionsView = (): VersionsView => ({ by: DEFAULT_BY, g: [], view: 'overview', metric: 'accuracy', q: '', filters: [] });

export function parseVersions(hash: string): VersionsView {
  const h = hash.replace(/^#/, '');
  const at = h.indexOf('?');
  // A `+` is a plus, as in a regular expression typed into a link; spaces come as %20 (see formatVersions).
  const p = new URLSearchParams(at < 0 ? '' : h.slice(at + 1).replace(/\+/g, '%2B'));
  const top = Number(p.get('top'));
  const metric = p.get('metric') as Metric;
  return {
    by: p.get('by') || DEFAULT_BY,
    g: p.getAll('g'),
    view: p.get('view') === 'compare' ? 'compare' : 'overview',
    a: p.get('a') ?? undefined,
    b: p.get('b') ?? undefined,
    metric: METRICS.includes(metric) ? metric : 'accuracy',
    q: p.get('q') ?? '',
    top: Number.isInteger(top) && top > 0 ? top : undefined,
    sort: p.get('sort') ?? undefined,
    filters: parseFilters(p.getAll('filter')),
  };
}

/** The inverse of parseVersions, without the `#`; leaves out defaults so links stay short. */
export function formatVersions(v: VersionsView): string {
  const p = new URLSearchParams();
  if (v.by !== DEFAULT_BY) p.set('by', v.by);
  for (const g of v.g) p.append('g', g);
  if (v.view !== 'overview') p.set('view', v.view);
  if (v.a !== undefined) p.set('a', v.a);
  if (v.b !== undefined) p.set('b', v.b);
  if (v.metric !== 'accuracy') p.set('metric', v.metric);
  if (v.q) p.set('q', v.q);
  if (v.top) p.set('top', String(v.top));
  if (v.sort) p.set('sort', v.sort);
  for (const f of formatFilters(v.filters)) p.append('filter', f);
  // Keep / : = ~ readable; a space is %20, never +, which parseVersions reads as a plus.
  const text = p.toString().replace(/\+/g, '%20').replace(/%2F/gi, '/').replace(/%3A/gi, ':').replace(/%3D/gi, '=').replace(/%7E/gi, '~');
  return text ? `${versionsHash}?${text}` : versionsHash;
}
