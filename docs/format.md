# Log format, version 0

A log is one or more JSONL files. Every line is one JSON object, and is one of:

- a **decision record**: one call to a System One endpoint (`POST /v1/systemone`), or
- a **label line**: the expected answer for one question on one item.

Files can mix both kinds. `s1scope view` reads every `.jsonl` file under the paths you give it.

## Decision record

Required: `run`, and at least one of `answers`, `response`, `error`.

| field | type | meaning |
|---|---|---|
| `v` | `0` | format version |
| `id` | string | unique id; defaults to `<file>:<line>` |
| `run` | string | the batch: one eval run, one load test, one day of traffic |
| `ts` | string | ISO time of the call |
| `item` | string | the sample the call was made for; the same item lines up across runs |
| `backend` | string | who served it: `typesafe`, `ollama`, `openrouter`, … |
| `endpoint` | string | URL, without credentials |
| `model` | string | model as requested (may be an alias such as `jev-latest`) |
| `model_resolved` | string | model as reported by the server; defaults to `response.model` |
| `request` | object | the request body as sent (`state` or `document`, `questions`, `model`) |
| `response` | object | the response body as received |
| `answers` | object | normalized answers (below); when missing, read from `response.answers` |
| `labels` | object | question id → expected answer |
| `thresholds` | object | question id → the threshold the calling app uses |
| `ms`, `status`, `request_id`, `error` | | latency, HTTP status, server request id, failure text |
| `usage` | `{input, output}` | token counts |
| `tags` | object | any features to filter and split by (string, number or boolean values) |
| `source` | object | the service that made the call and its version (below) |

### Answers

The viewer reads the answer shapes System One servers return:

```json
{"type": "noul", "noul": 0.12}
{"type": "choice", "choice": "hall", "confidence": 0.96, "probabilities": {"hall": 0.96, "front": 0.03}}
{"type": "score", "score": 3, "probabilities": {"1": 0.1, "2": 0.2, "3": 0.7}}
```

`type` may be missing on choice answers. Normalized answers in `answers` use
`{"type":"noul","p":…}`, `{"type":"choice","choice":…,"confidence":…}` and `{"type":"score","value":…}`.

What the threshold applies to:

- yes/no (`noul`): `p` = P(yes). "Accept" means `p ≥ threshold`.
- choice: `p` = confidence of the chosen option. "Trusted" means `p ≥ threshold`; right or wrong comes from the label.
- score: shown as a distribution only (for now).

## Source

`source` says which service made the call (the application under test, not the model server) and at which
version. The Versions page groups answers by it, so every record of one build should carry the same `source`.

```json
"source": {"name": "icoc", "version": "0.1.2", "commit": "3f9c2e1a…", "commit_date": "2026-11-20T14:03:00+08:00",
           "subject": "Tighten the move check", "branch": "main", "dirty": false}
```

| field | type | meaning |
|---|---|---|
| `name` | string | the service |
| `version` | string | its version number |
| `commit` | string | the commit it ran at (full or short hash; compared without case) |
| `commit_date` | string | ISO time of that commit |
| `subject` | string | first line of the commit message |
| `branch` | string | the branch it ran on |
| `dirty` | boolean | the working tree had uncommitted changes |

All fields are optional, but a source names a version only with a `commit` or a `version`. The version is
`<name> <commit>`, with `+dirty` added when `dirty` is true, so a run with local changes is never mixed with the
clean commit. Without a commit it is `<name> <version>`. The other fields are shown next to it. Records without a
usable source count as `(unknown)`. A producer can fill it once per process, for example from
`git rev-parse HEAD`, `git log -1 --format=%cI%n%s`, `git status --porcelain` and its package version.

## Recording from Node

`recordingFetch` in `src/record.ts` wraps `fetch` and appends one decision record per call to a JSONL file:

```ts
import { recordingFetch } from './src/record.ts';

const f = recordingFetch(fetch, { file: 'logs/nightly.jsonl', run: 'nightly 2026-11-09' });
await f.with({ item: 'ticket-007', tags: { lang: 'en' } })('https://api.typesafe.ai/v1/systemone', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ model: 'jev-latest', state, questions }),
});
```

Only calls to `/systemone` URLs are recorded (pass `match` to change that), other calls pass through untouched,
and the `Authorization` header is never written. `with` adds per-call fields: `item`, `tags`, `labels` and `thresholds`.
Pass `source` in the options to write it into every record.

## Label line

```json
{"item": "ticket-007", "question": "urgent", "expected": true}
```

`expected` is `true`/`false` for a yes/no question (also `"yes"`/`"no"`, or a number ≥ 0.5 for yes), an option id for a choice,
a number for a score. A label applies to every record with that `item`, in every run. A label inside a record (`labels`) wins.

## Example record

```json
{"v":0,"run":"nightly 2026-11-09","item":"ticket-007","backend":"typesafe","model":"jev-latest",
 "request":{"state":{"ticket":"…"},"questions":{"urgent":{"type":"noul","instructions":"Is this urgent?"}}},
 "response":{"model":"jev-1.13.0","answers":{"urgent":{"type":"noul","noul":0.82}},"usage":{"input_tokens":310,"output_tokens":22}},
 "thresholds":{"urgent":0.5},"ms":143,"status":200,"tags":{"lang":"en"},
 "source":{"name":"helpdesk","version":"2.4.0","commit":"3f9c2e1","commit_date":"2026-11-08T17:20:00Z"}}
```

## Checking a log

`s1scope check <file-or-folder>` reads a log the way the viewer does and lists the lines it would skip and the
answers it could not use, without starting the viewer. See [Links and CLI](reference.md#command-line).
