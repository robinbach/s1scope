import { useState } from 'react';
import { Help } from './Help.tsx';
import { toggleValue, type FilterGroup } from './tags.ts';
import { matcher } from './url.ts';

/** Show at most this many values of one feature; a box narrows longer lists. */
const FILTER_VALUES_SHOWN = 50;

/**
 * Sidebar filters: pick a feature (model, backend, version, tag:<name>, …) from the list to add it, then tick
 * the values to keep. The page supplies the features it can filter by and, for each added one, its values with
 * their counts taken after the other filters. The Dashboard and the Versions page share it.
 */
export function Filters({
  keys,
  groups,
  setGroups,
  values,
  empty,
  help,
}: {
  keys: string[];
  groups: FilterGroup[];
  setGroups: (g: FilterGroup[]) => void;
  /** Values and counts of each added feature the data has. */
  values: Map<string, [string, number][]>;
  /** Why nothing can be filtered yet, when there is no data; undefined once there is. */
  empty?: string;
  help: { guide: string; section: string };
}) {
  const addable = keys.filter((k) => !groups.some((g) => g.key === k));
  const update = (key: string, next: FilterGroup | undefined) =>
    setGroups(next ? groups.map((g) => (g.key === key ? next : g)) : groups.filter((g) => g.key !== key));
  return (
    <section className="tags">
      <h2>
        Filters
        <Help guide={help.guide} section={help.section} />
      </h2>
      <select
        className="filter"
        value=""
        disabled={!!empty || !addable.length}
        onChange={(e) => e.target.value && setGroups([...groups, { key: e.target.value }])}
        aria-label="add a filter"
      >
        <option value="">{empty ?? (addable.length ? '+ filter by…' : 'every feature is added')}</option>
        {(empty ? [] : addable).map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
      <div className="taglist">
        {groups.map((g) => (
          <FilterGroupBox
            key={g.key}
            values={values.get(g.key) ?? []}
            group={g}
            known={keys.includes(g.key)}
            hasData={!empty}
            update={(next) => update(g.key, next)}
          />
        ))}
      </div>
    </section>
  );
}

function FilterGroupBox({
  values,
  group,
  known,
  hasData,
  update,
}: {
  values: [string, number][];
  group: FilterGroup;
  known: boolean;
  hasData: boolean;
  update: (next: FilterGroup | undefined) => void;
}) {
  const [find, setFind] = useState('');
  const all = values.map(([v]) => v);
  const on = (v: string) => !group.values || group.values.includes(v);
  const ticked = all.filter(on).length;
  const match = matcher(find);
  const listed = values.filter(([v]) => match(v));
  return (
    <div className="taggroup">
      <div className="taghead">
        <span className="grow mono" title={group.key}>
          {group.key}
        </span>
        <span className="muted num">{group.values ? `${ticked}/${all.length}` : 'all'}</span>
        <button className="link" disabled={!group.values} onClick={() => update({ key: group.key })}>
          all
        </button>
        <button className="link" disabled={!!group.values && !group.values.length} onClick={() => update({ key: group.key, values: [] })}>
          none
        </button>
        <button className="remove" title={`remove the ${group.key} filter`} aria-label={`remove the ${group.key} filter`} onClick={() => update(undefined)}>
          ×
        </button>
      </div>
      {all.length > 8 && <input className="filter" placeholder="find a value, or /regex/" value={find} onChange={(e) => setFind(e.target.value)} />}
      {listed.slice(0, FILTER_VALUES_SHOWN).map(([v, n]) => (
        <label key={v} className="check sub">
          <input type="checkbox" checked={on(v)} onChange={(e) => update(toggleValue(group, all, v, e.target.checked))} />
          <span className="grow" title={v}>
            {v}
          </span>
          <span className="muted num">{n.toLocaleString()}</span>
        </label>
      ))}
      {listed.length > FILTER_VALUES_SHOWN && <p className="muted sub">{listed.length - FILTER_VALUES_SHOWN} more; narrow them with the box above.</p>}
      {!known && hasData && <p className="muted sub">These answers do not have it; the filter is left aside.</p>}
    </div>
  );
}
