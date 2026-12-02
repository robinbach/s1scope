import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SummaryCell, SummaryGroup, SummaryQuery, SummaryResult } from '../src/api.ts';
import { brierBaseline, merge, metrics, type Metrics } from '../src/summary.ts';
import { Tile } from './App.tsx';
import { Filters } from './Filters.tsx';
import { Help } from './Help.tsx';
import { pageOf } from './nav.ts';
import type { FilterGroup } from './tags.ts';
import { emptyView, formatView, matcher } from './url.ts';
import { formatVersions, METRICS, parseVersions, type Metric, type VersionsView } from './versionsUrl.ts';

/** Columns of the matrix; more selected versions are listed, newest first, up to this many. */
const MATRIX_COLUMNS = 12;
const RUN_PART = 'run~/(\\d+\\.\\d+\\.\\d+)/';

const fmt = (x: number | undefined, digits = 3) => (x === undefined ? '–' : x.toFixed(digits));
const pct = (x: number | undefined) => (x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);

/** Color for a Brier score by its skill against the baseline: orange at or below the baseline, blue when perfect. */
const skillTone = (brier: number | undefined, base: number | undefined) =>
  brier === undefined || !base ? undefined : tone('accuracy', Math.max(0, 1 - brier / base));

/** A Brier score with its baseline (always answering the base rate) after a slash. */
function BrierValue({ brier, base }: { brier?: number; base?: number }) {
  return (
    <span title={base ? `skill ${pct(brier === undefined ? undefined : 1 - brier / base)}: 1 − Brier / baseline` : undefined}>
      {fmt(brier, 4)}
      <span className="muted brier-base"> / {fmt(base, 4)}</span>
    </span>
  );
}

const METRIC_INFO: Record<Metric, { label: string; better: 'high' | 'low'; show: (x: number | undefined) => string; hint: string }> = {
  accuracy: { label: 'Accuracy', better: 'high', show: pct, hint: 'share of labeled answers decided correctly at their threshold' },
  right: { label: 'Right choice', better: 'high', show: pct, hint: 'choice questions: share of answers that chose the expected option' },
  brier: { label: 'Brier', better: 'low', show: (x) => fmt(x), hint: 'mean (p − y)²; 0 is perfect. Tables show it next to its baseline: always answering the base rate' },
  ece: { label: 'ECE', better: 'low', show: (x) => fmt(x), hint: 'calibration error: how far p is from how often it is right' },
};

/** The value of a metric over some cells. "Right choice" only counts choice questions. */
function valueOf(cells: SummaryCell[], metric: Metric): number | undefined {
  if (metric === 'right') {
    const choice = cells.filter((c) => c.type === 'choice');
    return choice.length ? metrics(merge(choice)).positive : undefined;
  }
  return cells.length ? metrics(merge(cells))[metric] : undefined;
}

/** How good a value is, 0 (bad) to 1 (good), for the matrix colors. */
function goodness(metric: Metric, x: number) {
  if (metric === 'brier') return 1 - Math.min(1, x / 0.25);
  if (metric === 'ece') return 1 - Math.min(1, x / 0.2);
  return x;
}

const tone = (metric: Metric, x: number | undefined) =>
  x === undefined
    ? undefined
    : `color-mix(in srgb, color-mix(in srgb, var(--series-yes) ${Math.round(goodness(metric, x) * 100)}%, var(--series-no)) 28%, transparent)`;

const shortCommit = (c: string) => (/^[0-9a-f]{8,}$/.test(c) ? c.slice(0, 7) : c);
const day = (iso?: string) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : undefined);

/** How a version shows: a title such as "icoc 0.1.2", a line such as "a1b2c3d · 2026-11-20", and every detail for a tooltip. */
export function versionLabel(g: SummaryGroup) {
  const s = g.source;
  const runs = `${g.runCount} run${g.runCount === 1 ? '' : 's'}${g.runCount ? `: ${g.runs.join(', ')}${g.runCount > g.runs.length ? ', …' : ''}` : ''}`;
  if (!s) return { title: g.group, sub: undefined, tip: `${g.group}\n${runs}` };
  const commit = s.commit ? `${shortCommit(s.commit)}${s.dirty ? '+dirty' : ''}` : undefined;
  const title = [s.name, s.version].filter(Boolean).join(' ') || commit || g.group;
  const sub = [s.version || s.name ? commit : undefined, day(s.commit_date)].filter(Boolean).join(' · ') || undefined;
  const tip = [
    g.group,
    s.subject && `“${s.subject}”`,
    s.commit && `commit ${s.commit}${s.dirty ? ' with uncommitted changes' : ''}`,
    s.commit_date && `committed ${s.commit_date}`,
    s.branch && `branch ${s.branch}`,
    runs,
  ]
    .filter(Boolean)
    .join('\n');
  return { title, sub, tip };
}

const LAST = new Set(['(unknown)', '(none)']);
const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Newest first: by commit date when the versions have one, else by name (so 0.1.10 before 0.1.9); unknown last. */
export function orderGroups(groups: SummaryGroup[]): SummaryGroup[] {
  const date = (g: SummaryGroup) => (g.source?.commit_date ? Date.parse(g.source.commit_date) || 0 : 0);
  return [...groups].sort((a, b) => Number(LAST.has(a.group)) - Number(LAST.has(b.group)) || date(b) - date(a) || byText(b.group, a.group));
}

/** The summary for a query. While a newer one loads, the last result stays on screen. */
function useSummary(query: SummaryQuery) {
  const key = JSON.stringify(query);
  const [state, setState] = useState<{ key: string; result?: SummaryResult; error?: string }>({ key: '' });
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/summary', { method: 'POST', body: key, headers: { 'Content-Type': 'application/json' }, signal: abort.signal })
      .then((r) => (r.ok ? r.json() : r.json().then((e) => Promise.reject(new Error(e.error ?? `HTTP ${r.status}`)))))
      .then((result: SummaryResult) => setState({ key, result }))
      .catch((e: Error) => abort.signal.aborted || setState((s) => ({ ...s, key, error: e.message })));
    return () => abort.abort();
  }, [key]);
  return { result: state.result, error: state.key === key ? state.error : undefined, loading: state.key !== key };
}

/** A link into the dashboard for one question, with this page's filters. */
function dashboardHref(question: string, filters: FilterGroup[], extra: Partial<ReturnType<typeof emptyView>> = {}) {
  return `#${formatView({ ...emptyView(), q: question, filters, ...extra })}`;
}

/** Every version's performance over all questions and per question, and two versions side by side. */
export function Versions() {
  const [view, setViewState] = useState<VersionsView>(() => parseVersions(location.hash));
  const set = (patch: Partial<VersionsView>) => setViewState((v) => ({ ...v, ...patch }));

  // A link pasted into this tab. (The page's own updates use replaceState, which fires no hashchange.)
  useEffect(() => {
    const onHash = () => pageOf(location.hash) === 'versions' && setViewState(parseVersions(location.hash));
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    const hash = formatVersions(view);
    if (hash !== location.hash.slice(1)) history.replaceState(null, '', `#${hash}`);
  }, [view]);

  const by = view.by;
  const { result, error, loading } = useSummary({ by, filters: view.filters, ...(view.g.length ? { groups: view.g } : {}) });
  // A result for another grouping is no use while the new one loads.
  const data = result?.by === by ? result : undefined;

  const groups = useMemo(() => orderGroups(data?.groups ?? []), [data]);
  const known = new Set(groups.map((g) => g.group));
  const picked = view.g.filter((g) => known.has(g));
  const selected = view.g.length ? groups.filter((g) => view.g.includes(g.group)) : groups;
  const missing = view.g.filter((g) => !known.has(g));

  const facetKeys = data?.facets.map((f) => f.key) ?? [];
  const filterValues = useMemo(() => new Map((data?.facets ?? []).map((f) => [f.key, f.values] as const)), [data]);

  // Cells by group, and the questions of the selected versions with their totals.
  const cellsOf = useMemo(() => {
    const m = new Map<string, SummaryCell[]>();
    for (const c of data?.cells ?? []) (m.get(c.group) ?? m.set(c.group, []).get(c.group)!).push(c);
    return m;
  }, [data]);
  const match = matcher(view.q);
  // Comparing can pick any two versions, so it looks at the questions of all of them.
  const scope = view.view === 'compare' ? groups : selected;
  const questions = useMemo(() => {
    const sel = new Set(scope.map((g) => g.group));
    const m = new Map<string, SummaryCell[]>();
    for (const c of data?.cells ?? []) if (sel.has(c.group) && match(c.question)) (m.get(c.question) ?? m.set(c.question, []).get(c.question)!).push(c);
    const list = [...m].map(([question, cells]) => ({ question, type: cells[0].type, cells, total: merge(cells) }));
    list.sort((a, b) => b.total.labeled - a.total.labeled || b.total.n - a.total.n || byText(a.question, b.question));
    return view.top ? list.slice(0, view.top) : list;
  }, [data, scope, view.q, view.top]);
  const shownQuestions = new Set(questions.map((q) => q.question));
  const cellsIn = (group: string) => (cellsOf.get(group) ?? []).filter((c) => shownQuestions.has(c.question));

  const setBy = (next: string) => set({ by: next, g: [], a: undefined, b: undefined, filters: view.filters.filter((f) => f.key !== next) });
  const toggleGroup = (group: string, on: boolean) => {
    const current = new Set(view.g.length ? picked : groups.map((g) => g.group));
    on ? current.add(group) : current.delete(group);
    set({ g: current.size === groups.length ? [] : groups.map((g) => g.group).filter((g) => current.has(g)) });
  };

  return (
    <div className="layout">
      <aside>
        <section className="vp-groups">
          <h2>
            Versions
            <span className="muted">
              {selected.length}/{groups.length}
            </span>
            <button className="link" onClick={() => set({ g: [] })}>
              all
            </button>
            <Help guide="versions" section="picking-versions" />
          </h2>
          <ByPicker by={by} setBy={setBy} tagKeys={facetKeys.filter((k) => k.startsWith('tag:'))} />
          <div className="runlist">
            {groups.map((g) => {
              const label = versionLabel(g);
              const on = !view.g.length || view.g.includes(g.group);
              return (
                <label key={g.group} className="check vp-group" title={label.tip}>
                  <input type="checkbox" checked={on} onChange={(e) => toggleGroup(g.group, e.target.checked)} />
                  <span className="grow vp-label">
                    <span className="vp-title">{label.title}</span>
                    {label.sub && <span className="muted vp-sub mono">{label.sub}</span>}
                  </span>
                  <span className="muted num" title="answers · labeled">
                    {g.n.toLocaleString()}
                    {g.labeled ? ` · ${g.labeled.toLocaleString()}` : ''}
                  </span>
                </label>
              );
            })}
            {data && !groups.length && <p className="muted">No answers pass the filters.</p>}
          </div>
        </section>
        <Filters
          keys={facetKeys}
          groups={view.filters}
          setGroups={(filters) => set({ filters })}
          values={filterValues}
          empty={data ? undefined : 'loading…'}
          help={{ guide: 'versions', section: 'picking-versions' }}
        />
        <section className="questions">
          <h2>Questions</h2>
          <input className="filter" placeholder="filter, or /regex/" value={view.q} onChange={(e) => set({ q: e.target.value })} />
          <select className="filter" value={view.top ?? ''} onChange={(e) => set({ top: Number(e.target.value) || undefined })} aria-label="main questions">
            <option value="">every question</option>
            {[5, 10, 20, 50].map((n) => (
              <option key={n} value={n}>
                main questions: top {n} by labeled answers
              </option>
            ))}
          </select>
        </section>
      </aside>
      <main>
        {missing.length > 0 && (
          <p className="linknote">
            From the link: {missing.length} version{missing.length === 1 ? '' : 's'} not in the data ({missing.join(', ')}).{' '}
            <button className="link" onClick={() => set({ g: picked })}>
              dismiss
            </button>
          </p>
        )}
        {loading && data && <div className="loading-bar" aria-label="Loading" />}
        {error ? (
          <div className="empty">Could not load the summary: {error}</div>
        ) : !data ? (
          <div className="empty">Loading…</div>
        ) : !groups.length ? (
          <div className="empty">No answers pass the filters.</div>
        ) : (
          <div className="view">
            <div className="viewhead">
              <div className="modes" role="tablist">
                {(['overview', 'compare'] as const).map((m) => (
                  <button key={m} role="tab" aria-selected={view.view === m} className={view.view === m ? 'tab active' : 'tab'} onClick={() => set({ view: m })}>
                    {m === 'overview' ? 'Overview' : 'Compare two'}
                  </button>
                ))}
              </div>
              <div className="controls">
                <label>
                  Metric
                  <select value={view.metric} onChange={(e) => set({ metric: e.target.value as Metric })}>
                    {METRICS.map((m) => (
                      <option key={m} value={m} title={METRIC_INFO[m].hint}>
                        {METRIC_INFO[m].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
            {view.view === 'compare' ? (
              <CompareVersions view={view} set={set} groups={groups} cellsIn={cellsIn} questions={questions} />
            ) : (
              <Overview view={view} set={set} selected={selected} cellsIn={cellsIn} questions={questions} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}

/** What a version is: the service version, another feature, or a part of the run name. */
function ByPicker({ by, setBy, tagKeys }: { by: string; setBy: (b: string) => void; tagKeys: string[] }) {
  const runPart = by.startsWith('run~');
  const [pattern, setPattern] = useState(runPart ? by.slice(4) : RUN_PART.slice(4));
  const options = ['source', 'model', 'backend', 'run', ...tagKeys.filter((k) => k !== by), ...(by.startsWith('tag:') ? [by] : [])];
  const label = (k: string) => (k === 'source' ? 'service version (commit)' : k === 'run' ? 'run' : k);
  return (
    <div className="vp-by">
      <select
        className="filter"
        aria-label="what a version is"
        value={runPart ? 'run~' : by}
        onChange={(e) => setBy(e.target.value === 'run~' ? `run~${pattern}` : e.target.value)}
      >
        {[...new Set(options)].map((k) => (
          <option key={k} value={k}>
            by {label(k)}
          </option>
        ))}
        <option value="run~">by part of the run name…</option>
      </select>
      {runPart && (
        <input
          className="filter mono"
          aria-label="part of the run name, as /regex/"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          onBlur={() => pattern !== by.slice(4) && setBy(`run~${pattern}`)}
          onKeyDown={(e) => e.key === 'Enter' && setBy(`run~${pattern}`)}
          title="A regular expression on the run name; its first capture group (or the whole match) is the version"
        />
      )}
    </div>
  );
}

type QuestionInfo = { question: string; type: SummaryCell['type']; cells: SummaryCell[]; total: SummaryCell };

function Overview({
  view,
  set,
  selected,
  cellsIn,
  questions,
}: {
  view: VersionsView;
  set: (p: Partial<VersionsView>) => void;
  selected: SummaryGroup[];
  cellsIn: (group: string) => SummaryCell[];
  questions: QuestionInfo[];
}) {
  if (!selected.length) return <div className="empty">No versions selected.</div>;
  if (selected.length === 1) return <OneVersion view={view} set={set} group={selected[0]} cells={cellsIn(selected[0].group)} questions={questions} />;
  const columns = selected.slice(0, MATRIX_COLUMNS);
  const info = METRIC_INFO[view.metric];
  return (
    <>
      <figure>
        <figcaption>
          All questions, per version
          <Help guide="versions" section="overview" />
        </figcaption>
        <VersionTable groups={selected} cellsIn={cellsIn} only={(g) => set({ g: [g] })} />
      </figure>
      <figure>
        <figcaption>
          {info.label} per question and version <span className="muted">({info.hint})</span>
          {selected.length > columns.length && <span className="muted"> · the {columns.length} newest of {selected.length} selected versions</span>}
        </figcaption>
        <div className="vp-scroll">
          <table className="vp-matrix">
            <thead>
              <tr>
                <th>question</th>
                {columns.map((g) => {
                  const l = versionLabel(g);
                  return (
                    <th key={g.group} title={l.tip} className="vp-col">
                      <div>{l.title}</div>
                      {l.sub && <div className="muted vp-sub mono">{l.sub}</div>}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              <MatrixRow label={<b>All shown questions</b>} metric={view.metric} columns={columns} cellsFor={(g) => cellsIn(g)} />
              {questions.map((q) => (
                <MatrixRow
                  key={q.question}
                  label={
                    <>
                      <span className="mono">{q.question}</span> <span className="badge">{q.type}</span>
                    </>
                  }
                  metric={view.metric}
                  columns={columns}
                  cellsFor={(g) => q.cells.filter((c) => c.group === g)}
                  href={(g) => dashboardHref(q.question, [...view.filters, { key: view.by, values: [g] }])}
                />
              ))}
            </tbody>
          </table>
        </div>
        {!questions.length && <p className="muted">No question matches.</p>}
      </figure>
    </>
  );
}

function MatrixRow({
  label,
  metric,
  columns,
  cellsFor,
  href,
}: {
  label: ReactNode;
  metric: Metric;
  columns: SummaryGroup[];
  cellsFor: (group: string) => SummaryCell[];
  href?: (group: string) => string;
}) {
  return (
    <tr className="vp-row">
      <td className="clip">{label}</td>
      {columns.map((g) => {
        const cells = cellsFor(g.group);
        const x = valueOf(cells, metric);
        const total = cells.length ? merge(cells) : undefined;
        const text = (
          <>
            <span>{METRIC_INFO[metric].show(x)}</span>
            {total && <span className="muted vp-sub">{total.labeled ? total.labeled.toLocaleString() : total.n ? `${total.n} unl.` : ''}</span>}
          </>
        );
        return (
          <td key={g.group} className="vp-cell num" style={{ background: tone(metric, x) }} title={total ? `${total.n} answers, ${total.labeled} labeled` : 'no answers'}>
            {href && total ? (
              <a href={href(g.group)} title="Open this question for this version on the dashboard">
                {text}
              </a>
            ) : (
              text
            )}
          </td>
        );
      })}
    </tr>
  );
}

/** One line per version: totals over the questions shown. */
function VersionTable({ groups, cellsIn, only }: { groups: SummaryGroup[]; cellsIn: (g: string) => SummaryCell[]; only: (g: string) => void }) {
  return (
    <table className="vp-versions">
      <thead>
        <tr>
          <th>version</th>
          <th className="num">answers</th>
          <th className="num">labeled</th>
          <th className="num">questions</th>
          <th className="num">{METRIC_INFO.accuracy.label}</th>
          <th className="num">{METRIC_INFO.right.label}</th>
          <th className="num">{METRIC_INFO.brier.label}</th>
          <th className="num">{METRIC_INFO.ece.label}</th>
          <th className="num">runs</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => {
          const cells = cellsIn(g.group);
          const m = cells.length ? metrics(merge(cells)) : undefined;
          const l = versionLabel(g);
          return (
            <tr key={g.group} title={`${l.tip}\n\nClick to show only this version`} onClick={() => only(g.group)}>
              <td>
                <div>{l.title}</div>
                {l.sub && <div className="muted vp-sub mono">{l.sub}</div>}
              </td>
              <td className="num">{(m?.n ?? 0).toLocaleString()}</td>
              <td className="num">{(m?.labeled ?? 0).toLocaleString()}</td>
              <td className="num">{new Set(cells.map((c) => c.question)).size}</td>
              <td className="num">{pct(m?.accuracy)}</td>
              <td className="num">{pct(valueOf(cells, 'right'))}</td>
              <td className="num">
                <BrierValue brier={m?.brier} base={brierBaseline(cells)} />
              </td>
              <td className="num">{fmt(m?.ece)}</td>
              <td className="num">{g.runCount}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const SORTS = ['labeled', 'question', 'accuracy', 'precision', 'recall', 'brier', 'ece'] as const;

/** One version: totals as tiles, then every question with its metrics. */
function OneVersion({
  view,
  set,
  group,
  cells,
  questions,
}: {
  view: VersionsView;
  set: (p: Partial<VersionsView>) => void;
  group: SummaryGroup;
  cells: SummaryCell[];
  questions: QuestionInfo[];
}) {
  const l = versionLabel(group);
  const all = metrics(merge(cells));
  const sort = SORTS.includes(view.sort as (typeof SORTS)[number]) ? (view.sort as (typeof SORTS)[number]) : 'labeled';
  const rows = useMemo(() => {
    const list = questions.map((q) => ({ q, m: metrics(merge(q.cells.filter((c) => c.group === group.group))) }));
    if (sort === 'question') return list.sort((a, b) => byText(a.q.question, b.q.question));
    if (sort === 'labeled') return list;
    // Worst first: low accuracy, precision, recall; high Brier and ECE. Questions without the number go last.
    const dir = sort === 'brier' || sort === 'ece' ? -1 : 1;
    return list.sort((a, b) => {
      const x = a.m[sort as keyof Metrics] as number | undefined;
      const y = b.m[sort as keyof Metrics] as number | undefined;
      return x === undefined ? 1 : y === undefined ? -1 : dir * (x - y);
    });
  }, [questions, group.group, sort]);
  return (
    <>
      <div className="vp-head" title={l.tip}>
        <h2>{l.title}</h2>
        <span className="muted mono">{group.group !== l.title ? group.group : ''}</span>
        {group.source?.subject && <span className="muted">“{group.source.subject}”</span>}
      </div>
      <div className="tiles">
        <Tile label="Accuracy" value={pct(all.accuracy)} hint={`${all.scored.toLocaleString()} labeled answers with a probability`} />
        <Tile label="Right choice" value={pct(valueOf(cells, 'right'))} hint="choice questions" />
        <Tile label="Brier / baseline" value={<BrierValue brier={all.brier} base={brierBaseline(cells)} />} hint="lower is better · baseline = each question always answering its base rate" />
        <Tile label="ECE" value={fmt(all.ece)} hint="lower is better" />
        <Tile label="Answers" value={all.n.toLocaleString()} hint={`${all.labeled.toLocaleString()} labeled · ${questions.length} questions · ${group.runCount} runs`} />
      </div>
      <figure>
        <figcaption>
          Per question <span className="muted">· click a question to open it on the dashboard</span>
          <Help guide="versions" section="overview" />
        </figcaption>
        <table className="vp-questions">
          <thead>
            <tr>
              {SORTS.map((s) => (
                <th key={s} className={s === 'question' ? undefined : 'num'}>
                  <button className={s === sort ? 'link active' : 'link'} onClick={() => set({ sort: s === 'labeled' ? undefined : s })} title="sort by this column">
                    {s}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ q, m }) => (
              <tr key={q.question} onClick={() => (location.hash = dashboardHref(q.question, [...view.filters, { key: view.by, values: [group.group] }]))}>
                <td className="num">
                  {m.labeled.toLocaleString()}
                  <span className="muted"> / {m.n.toLocaleString()}</span>
                </td>
                <td className="clip">
                  <a className="mono" href={dashboardHref(q.question, [...view.filters, { key: view.by, values: [group.group] }])} onClick={(e) => e.stopPropagation()}>
                    {q.question}
                  </a>{' '}
                  <span className="badge">{q.type}</span>
                </td>
                <td className="num" style={{ background: tone('accuracy', m.accuracy) }}>
                  {pct(m.accuracy)}
                </td>
                <td className="num">{pct(m.precision)}</td>
                <td className="num">{pct(m.recall)}</td>
                <td className="num" style={{ background: skillTone(m.brier, m.brierBase) }}>
                  <BrierValue brier={m.brier} base={m.brierBase} />
                </td>
                <td className="num" style={{ background: tone('ece', m.ece) }}>
                  {fmt(m.ece)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!questions.length && <p className="muted">No question matches.</p>}
      </figure>
    </>
  );
}

/** Two versions, question by question: the metric in each and the change, worst change first. */
function CompareVersions({
  view,
  set,
  groups,
  cellsIn,
  questions,
}: {
  view: VersionsView;
  set: (p: Partial<VersionsView>) => void;
  groups: SummaryGroup[];
  cellsIn: (group: string) => SummaryCell[];
  questions: QuestionInfo[];
}) {
  const names = groups.map((g) => g.group);
  const pool = (view.g.length ? groups.filter((g) => view.g.includes(g.group)) : groups).map((g) => g.group);
  // Default: the newest version as B against the one before it.
  const b = view.b !== undefined && names.includes(view.b) ? view.b : pool[0];
  const a = view.a !== undefined && names.includes(view.a) ? view.a : (pool.find((g) => g !== b) ?? names.find((g) => g !== b));
  const info = METRIC_INFO[view.metric];
  const sign = info.better === 'high' ? 1 : -1;
  const rows = useMemo(() => {
    const list = questions.map((q) => {
      const ca = q.cells.filter((c) => c.group === a);
      const cb = q.cells.filter((c) => c.group === b);
      const xa = valueOf(ca, view.metric);
      const xb = valueOf(cb, view.metric);
      return { q, ca, cb, xa, xb, d: xa !== undefined && xb !== undefined ? xb - xa : undefined };
    });
    // Worst change first; questions only one side has after those that both have.
    return list.sort((x, y) => (x.d === undefined ? 1 : y.d === undefined ? -1 : sign * (x.d - y.d)));
  }, [questions, a, b, view.metric, sign]);
  if (!a || !b || a === b) return <div className="empty">Comparing needs two versions.</div>;
  const la = versionLabel(groups.find((g) => g.group === a)!);
  const lb = versionLabel(groups.find((g) => g.group === b)!);
  const totalA = valueOf(cellsIn(a), view.metric);
  const totalB = valueOf(cellsIn(b), view.metric);
  const side = (which: 'a' | 'b', value: string) => (
    <label className="side">
      {which.toUpperCase()}
      <select value={value} onChange={(e) => set({ [which]: e.target.value })}>
        {groups.map((g) => {
          const l = versionLabel(g);
          return (
            <option key={g.group} value={g.group}>
              {l.title}
              {l.sub ? ` · ${l.sub}` : ''}
            </option>
          );
        })}
      </select>
    </label>
  );
  const delta = (d: number | undefined) =>
    d === undefined ? '–' : `${d > 0 ? '+' : ''}${info.show === pct ? `${(d * 100).toFixed(1)} pt` : d.toFixed(3)}`;
  const changeClass = (d: number | undefined) => (d === undefined || Math.abs(d) < 1e-9 ? undefined : sign * d > 0 ? 'ok' : 'bad');
  return (
    <>
      <div className="controls">
        {side('a', a)}
        <button className="link" onClick={() => set({ a: b, b: a })} title="swap A and B">
          ⇄
        </button>
        {side('b', b)}
        <Help guide="versions" section="comparing-two-versions" />
      </div>
      <div className="tiles">
        <Tile label={`${info.label} A`} value={info.show(totalA)} hint={la.sub ? `${la.title} · ${la.sub}` : la.title} />
        <Tile label={`${info.label} B`} value={info.show(totalB)} hint={lb.sub ? `${lb.title} · ${lb.sub}` : lb.title} />
        <Tile
          label="Change"
          value={delta(totalA !== undefined && totalB !== undefined ? totalB - totalA : undefined)}
          hint={`over the ${questions.length} questions shown`}
        />
      </div>
      <figure>
        <figcaption>
          {info.label} per question, worst change first <span className="muted">· click a question to compare it sample by sample</span>
        </figcaption>
        <table className="vp-compare">
          <thead>
            <tr>
              <th>question</th>
              <th className="num">labeled A</th>
              <th className="num">labeled B</th>
              <th className="num">A</th>
              <th className="num">B</th>
              <th className="num">change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ q, ca, cb, xa, xb, d }) => {
              const href = dashboardHref(q.question, view.filters, { view: 'compare', by: view.by, a, b });
              return (
                <tr key={q.question} onClick={() => (location.hash = href)}>
                  <td className="clip">
                    <a className="mono" href={href} onClick={(e) => e.stopPropagation()}>
                      {q.question}
                    </a>{' '}
                    <span className="badge">{q.type}</span>
                  </td>
                  <td className="num">{ca.length ? merge(ca).labeled.toLocaleString() : '–'}</td>
                  <td className="num">{cb.length ? merge(cb).labeled.toLocaleString() : '–'}</td>
                  <td className="num">{info.show(xa)}</td>
                  <td className="num">{info.show(xb)}</td>
                  <td className={`num ${changeClass(d) ?? ''}`}>{delta(d)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!questions.length && <p className="muted">No question matches.</p>}
      </figure>
    </>
  );
}

