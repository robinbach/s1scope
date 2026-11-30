/**
 * The s1scope log format, version 0. See docs/format.md.
 *
 * A log is a set of JSONL files. Each line is either a decision record (one call to a
 * System One endpoint) or a label line (the expected answer for one question on one item).
 */

/** One answer, normalized. `p` is what thresholds apply to. */
export type Answer =
  | { type: 'noul'; p: number }
  | { type: 'choice'; choice: string; confidence?: number; probabilities?: Record<string, number> }
  | { type: 'score'; value: number; probabilities?: Record<string, number> };

/** Expected answer: true/false for a yes/no question, an option id for a choice, a number for a score. */
export type Expected = boolean | string | number;

export type TagValue = string | number | boolean;

/**
 * The service that produced a record (the application under test, not the model server), at the version it ran.
 * `name` and `commit` identify the version; the other fields describe it.
 */
export interface Source {
  /** The service, e.g. "icoc". */
  name?: string;
  /** Its own version number, e.g. "0.1.2". */
  version?: string;
  /** The commit it ran at: a full or short hash. */
  commit?: string;
  /** ISO time of that commit. */
  commit_date?: string;
  /** First line of the commit message. */
  subject?: string;
  branch?: string;
  /** The working tree had uncommitted changes. */
  dirty?: boolean;
}

export interface DecisionRecord {
  /** Format version. */
  v?: 0;
  /** Unique within the loaded files. Filled from file name and line number when missing. */
  id?: string;
  /** The batch this call belongs to: one eval run, one load test, one day of production traffic. */
  run: string;
  /** ISO time the call was made. */
  ts?: string;
  /** The sample this call was made for. Records with the same item line up across runs. */
  item?: string;
  /** Who served the call, e.g. "typesafe", "ollama", "openrouter". */
  backend?: string;
  /** Endpoint URL, without credentials. */
  endpoint?: string;
  /** Model as requested (may be an alias such as "jev-latest"). */
  model?: string;
  /** Model as reported by the server (e.g. "jev-1.13.0"). */
  model_resolved?: string;
  /** The request body as sent: state (or document), questions, model. */
  request?: { state?: unknown; document?: unknown; questions?: Record<string, unknown>; [key: string]: unknown };
  /** The response body as received. */
  response?: unknown;
  /** Normalized answers. When missing, read from `response`. */
  answers?: Record<string, Answer>;
  /** Expected answers for questions in this call. Label lines can supply them too. */
  labels?: Record<string, Expected>;
  /** The thresholds the calling application uses for each question. */
  thresholds?: Record<string, number>;
  ms?: number;
  status?: number;
  request_id?: string;
  error?: string;
  usage?: { input?: number; output?: number };
  /** Any features to filter or split by: prompt version, sample category, language… */
  tags?: Record<string, TagValue>;
  /** The service that made the call and its version (commit). */
  source?: Source;
}

export interface LabelLine {
  item: string;
  question: string;
  expected: Expected;
}

/** One question of one call: the unit every chart and table works on. */
export interface Row {
  /** Record id. */
  id: string;
  run: string;
  item?: string;
  question: string;
  type: Answer['type'];
  /** noul: P(yes). choice: confidence of the chosen option. score: undefined. */
  p?: number;
  choice?: string;
  value?: number;
  expected?: Expected;
  /** noul: the label as a boolean. choice: whether the chosen option matches the label. */
  y?: boolean;
  threshold?: number;
  /** Version of the question as sent: a short hash of its definition. Missing when the record has no request. */
  qv?: string;
  model?: string;
  backend?: string;
  ms?: number;
  tags: Record<string, TagValue>;
  /** Version of the service that made the call (see sourceKey). Missing when the record has no usable source. */
  src?: string;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

function numberMap(x: unknown): Record<string, number> | undefined {
  if (!isObject(x)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(x)) if (num(v) !== undefined) out[k] = v as number;
  return out;
}

/**
 * Reads one answer from a System One response. Accepts the shapes seen in the wild:
 * `{type:"noul", noul:0.2}`, `{choice, confidence, probabilities}` (with or without `type`),
 * `{type:"score", score|value, probabilities}`. Returns undefined for anything else.
 */
export function readAnswer(raw: unknown): Answer | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.type === 'noul' || 'noul' in raw) {
    const p = num(raw.noul) ?? num(raw.p) ?? num(raw.probability);
    return p === undefined ? undefined : { type: 'noul', p };
  }
  if (raw.type === 'score' || 'score' in raw) {
    const value = num(raw.score) ?? num(raw.value);
    return value === undefined ? undefined : { type: 'score', value, probabilities: numberMap(raw.probabilities) };
  }
  if (typeof raw.choice === 'string') {
    const probabilities = numberMap(raw.probabilities);
    const confidence = num(raw.confidence) ?? probabilities?.[raw.choice];
    return { type: 'choice', choice: raw.choice, confidence, probabilities };
  }
  return undefined;
}

/** Answers of a record: the normalized `answers` field, else read from `response.answers`. */
export function answersOf(record: DecisionRecord): Record<string, Answer> {
  if (record.answers) return record.answers;
  const raw = isObject(record.response) ? record.response.answers : undefined;
  const out: Record<string, Answer> = {};
  if (isObject(raw))
    for (const [q, a] of Object.entries(raw)) {
      const answer = readAnswer(a);
      if (answer) out[q] = answer;
    }
  return out;
}

/** The model the server reported, falling back to the one requested. */
export function modelOf(record: DecisionRecord) {
  const reported = isObject(record.response) && typeof record.response.model === 'string' ? record.response.model : undefined;
  return record.model_resolved ?? reported ?? record.model;
}

export function isLabelLine(x: unknown): x is LabelLine {
  return isObject(x) && typeof x.item === 'string' && typeof x.question === 'string' && 'expected' in x && !('run' in x);
}

export function isDecisionRecord(x: unknown): x is DecisionRecord {
  return isObject(x) && typeof x.run === 'string' && ('answers' in x || 'response' in x || 'error' in x);
}

const SOURCE_TEXT = ['name', 'version', 'commit', 'commit_date', 'subject', 'branch'] as const;

/** The record's source with only the known fields of the right type, or undefined when none is left. */
export function readSource(raw: unknown): Source | undefined {
  if (!isObject(raw)) return undefined;
  const out: Source = {};
  for (const k of SOURCE_TEXT) if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim();
  if (typeof raw.dirty === 'boolean') out.dirty = raw.dirty;
  if (out.commit) out.commit = out.commit.toLowerCase();
  return out.commit || out.version ? out : undefined;
}

/**
 * The version a source names, as one string: `<name> <commit>` (plus `+dirty` for uncommitted changes), or
 * `<name> <version>` when no commit was logged. Undefined without a commit or a version.
 */
export function sourceKey(raw: unknown): string | undefined {
  const s = readSource(raw);
  if (!s) return undefined;
  const name = s.name ? `${s.name} ` : '';
  return s.commit ? `${name}${s.commit}${s.dirty ? '+dirty' : ''}` : `${name}${s.version}`;
}

/** JSON with object keys sorted, so equal definitions give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** Short, stable version id of a question definition (FNV-1a, 32 bit, hex). */
export function questionVersion(definition: unknown): string {
  const text = canonicalJson(definition);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export const labelKey = (item: string, question: string) => `${item}\u0000${question}`;

/** Expected label as a yes/no, or undefined when it can't be read as one. */
function asBool(expected: Expected): boolean | undefined {
  if (typeof expected === 'boolean') return expected;
  if (typeof expected === 'number') return expected >= 0.5;
  const s = expected.trim().toLowerCase();
  if (['true', 'yes', '1'].includes(s)) return true;
  if (['false', 'no', '0'].includes(s)) return false;
  return undefined;
}

/** Sets a row's expected answer and derives `y` from it (in place). */
export function withExpected(row: Row, expected: Expected | undefined): Row {
  row.expected = expected;
  delete row.y;
  if (expected === undefined) return row;
  if (row.type === 'noul') {
    const y = asBool(expected);
    if (y !== undefined) row.y = y;
  } else if (row.type === 'choice') row.y = String(expected) === row.choice;
  return row;
}

/**
 * One row per answered question of one record, with the record's own labels only.
 * When `definitions` is given, it collects each question version's definition (version id → definition);
 * `sources` likewise collects each source version (key → source as read by readSource).
 */
export function answerRows(record: DecisionRecord, definitions?: Map<string, unknown>, sources?: Map<string, Source>): Row[] {
  const rows: Row[] = [];
  const model = modelOf(record);
  const src = sourceKey(record.source);
  if (src && sources && !sources.has(src)) sources.set(src, readSource(record.source)!);
  const sent = isObject(record.request?.questions) ? record.request.questions : undefined;
  for (const [question, answer] of Object.entries(answersOf(record))) {
    const definition = sent?.[question];
    const qv = definition === undefined ? undefined : questionVersion(definition);
    if (qv && definitions && !definitions.has(qv)) definitions.set(qv, definition);
    const row: Row = {
      id: record.id!,
      run: record.run,
      item: record.item,
      question,
      type: answer.type,
      threshold: record.thresholds?.[question],
      qv,
      model,
      backend: record.backend,
      ms: record.ms,
      tags: record.tags ?? {},
    };
    if (src) row.src = src;
    if (answer.type === 'noul') row.p = answer.p;
    else if (answer.type === 'choice') {
      row.p = answer.confidence;
      row.choice = answer.choice;
    } else row.value = answer.value;
    rows.push(withExpected(row, record.labels?.[question]));
  }
  return rows;
}

/**
 * Flattens records into one row per question, joining labels (record labels win over label lines).
 * `definitions` and `sources` collect question and source versions, as in answerRows.
 */
export function toRows(
  records: DecisionRecord[],
  labels: Map<string, Expected> = new Map(),
  definitions?: Map<string, unknown>,
  sources?: Map<string, Source>,
): Row[] {
  const rows: Row[] = [];
  for (const record of records)
    for (const row of answerRows(record, definitions, sources)) {
      if (row.expected === undefined && row.item !== undefined) withExpected(row, labels.get(labelKey(row.item, row.question)));
      rows.push(row);
    }
  return rows;
}
