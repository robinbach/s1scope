# Reading the dashboard

The dashboard answers one question at a time: if the app acts on this question's answer at threshold `t`,
how many wrong answers get through, how many right ones get stopped, and can the probabilities be taken at
face value?

## Picking what to look at

**Runs.** The sidebar lists every run in the logs. Runs are grouped by the first word of their name
(`nightly 2026-11-09` and `nightly 2026-11-10` form the group `nightly`); a group's checkbox selects all of
its runs, and groups with more than five runs start folded. Every number on the page counts only the selected runs.

**Questions.** Each question shows its type (`noul` for yes/no, `choice`, `score`) and two counts:
answers, and answers with a label. Questions with labels are listed first.

**Filter and pool.** The filter matches question ids as plain text (case-insensitive) or as a
`/regular expression/`. With a filter set, *Pool all matching* treats every matching question of the most
common type as one question, for example all the per-category questions of one prompt.

**Filters.** The filters narrow the answers of the question on screen by `model`, `backend`, `version`,
`question` (when pooled) or any tag, as `tag:<name>`: the same features as [Split by](#split-by). Tags belong to
single calls (see [the log format](format.md)), so filters work on answers, not on runs. Pick a feature from the
list to add it; its values appear as checkboxes, each with how many answers it has. A new filter starts with
every value ticked, which filters nothing. Ticked values of one feature are alternatives; two features narrow
each other, so `tag:variant` v0 or v1 *and* `model` jev-1.13 keeps both variants' answers from that model. Each
value's count is taken after the other filters. Answers without a tag have the value `(none)`. *×* removes a
filter. The filters stay when you pick another question (one on a tag that question's answers lack is left
aside); the question list's counts ignore them.

## The two kinds of question

What `p` means and what the threshold does depends on the question type:

| type | `p` | at or above `t` | "right" means |
| --- | --- | --- | --- |
| yes/no (`noul`) | P(yes) | the app accepts: treats the answer as yes | the label is yes |
| choice | confidence of the chosen option | the app trusts the choice | the chosen option equals the label |

Score questions are listed but only counted for now; their charts are not built yet.

## Threshold

The slider and the number box set `t` from 0 to 1. When the logs record the threshold the calling app uses
(`thresholds` in a record), the most common one is the starting value, and *app threshold* jumps back to it.
Every tile, chart and table below follows `t`.

## Tiles

The tiles need labels. Without any, the page shows the distribution only.

For a yes/no question:

| tile | counts |
| --- | --- |
| False accept | label no, `p ≥ t`: the app says yes when it should not |
| False reject | label yes, `p < t`: the app says no when it should say yes |
| Precision | of the answers with `p ≥ t`, the share whose label is yes |
| Recall | of the answers whose label is yes, the share with `p ≥ t` |

For a choice question:

| tile | counts |
| --- | --- |
| Wrong but trusted | wrong choice with confidence `≥ t` |
| Right but not trusted | right choice with confidence `< t` |
| Trusted | share of answers with confidence `≥ t` |
| Accuracy when trusted | of the trusted answers, the share that are right |

Three tiles do not depend on `t`. Brier and ECE say whether `p` means what it says; AUROC says how well it ranks:

- **Brier / baseline**: the Brier score is the mean of `(p − y)²`, with `y` = 1 for yes (or a right choice)
  and 0 otherwise. 0 is perfect; lower is better. On its own the number says little, because it depends on how
  common yes is. The tile puts it next to a baseline: the score of a model that knows only the base rate `π`
  (the share of yes) and answers `π` every time, which is `π(1 − π)`. With balanced labels that is 0.25; with
  2% yes it is only 0.0196, so a Brier of 0.02 there is no better than knowing nothing. The hover text gives the
  **skill score**, `1 − Brier / baseline`: 0 means no better than the baseline, 1 is perfect, below 0 is worse.
- **AUROC**: how well `p` ranks expected yes above expected no, from 0.5 (random) to 1. See
  [ROC curve and confusion matrix](#roc-curve-and-confusion-matrix).
- **ECE** (expected calibration error): split the answers into ten bins of `p` (0–0.1, 0.1–0.2, …), take
  the gap between the mean `p` and the observed rate in each bin, and average the gaps weighted by bin size.
  An ECE of 0.05 means that, on average, the stated probability is 5 points away from how often it comes true.

## Charts

**Distribution of p.** A histogram of `p`, stacked by label: expected yes (or right) at the bottom,
expected no (or wrong) above it, unlabeled answers on top. The dashed line is `t`. A good model piles the
two colors at opposite ends; overlap around `t` is where the errors come from. *Bar height: square root*
makes small bars visible next to large ones.

**Reliability.** Predicted `p` (the mean in each of the ten bins) against the observed rate in that bin.
Points on the dashed diagonal are calibrated. Points below it mean the model is overconfident there;
points above it, underconfident. Dot size is the number of answers in the bin.

**Threshold sweep.** The two error counts at every threshold from 0 to 1 in steps of 0.01. Raising `t`
trades false accepts (falling) for false rejects (rising); the dashed line is the current `t`. Use it to see
how much one kind of error costs in the other.

## ROC curve and confusion matrix

**Confusion matrix.** At threshold `t` every labeled answer falls in one of four cells:

| | accepted (`p ≥ t`) | rejected (`p < t`) |
| --- | --- | --- |
| expected yes | TP: true positive | FN: false negative (false reject) |
| expected no | FP: false positive (false accept) | TN: true negative |

For a choice question the rows are right and wrong choices and the columns trusted and not trusted. The rates
next to the matrix are read off it:

| rate | also called | formula | asks |
| --- | --- | --- | --- |
| TPR | recall, sensitivity | TP / (TP + FN) | of the real yeses, how many get through? |
| FPR | fall-out | FP / (FP + TN) | of the real noes, how many slip through? |
| TNR | specificity | TN / (TN + FP) | of the real noes, how many are stopped? (1 − FPR) |
| Precision | PPV | TP / (TP + FP) | of what gets through, how much is right? |
| Accuracy | | (TP + TN) / all | how many answers land on the right side? |
| F1 | | 2·P·R / (P + R) | one number balancing precision and recall |
| Base rate | prevalence | (TP + FN) / all | how common is yes in the first place? |

Moving the slider moves answers between the columns: a lower `t` accepts more, so TP and FP grow together.

**ROC curve.** Each threshold gives one pair (FPR, TPR). The ROC curve draws that pair for every threshold,
from the highest (nothing accepted, bottom left) to the lowest (everything accepted, top right). The dot is
the current `t`; click anywhere on the curve to move `t` there. A model that ranks answers no better than a
coin sits on the dashed diagonal. The further the curve bows toward the top left, the better yes and no
answers are separated.

**AUROC** is the area under the curve (shaded), also shown as a tile. It equals the chance that a randomly
picked expected-yes answer gets a higher `p` than a randomly picked expected-no one (ties count half). 0.5 is
random, 1 is a perfect ranking. AUROC does not depend on `t` and does not care whether `p` is calibrated: it
only measures the ordering.

AUROC can look excellent on rare positives. With 1 yes for every 60 noes, an FPR of 2% is already more false
accepts than all the true yeses together, while the curve barely leaves the left edge. Check precision (or the
counts in the matrix) before trusting a high AUROC on an unbalanced question.

With *Split by* set, the groups are drawn as separate curves on one chart instead of in rows, each with its
AUROC in the legend, so two versions or runs can be compared directly. Groups with only one class have no curve.

## Split by

*Split by* draws each chart once per group: by run, model, backend, question, question version, or any tag
recorded with the calls (`tag:lang`, …). The eight largest groups get their own row; the rest are drawn
together as `(other)`.

## Question versions

Each answer is tied to the question exactly as it was sent: the question's definition is fingerprinted
(an 8-character hash of its JSON), so a change in wording, options or instructions makes a new version.
*Question as sent* shows each version's text, its answer count and the runs that used it. When there is
more than one version, split by `version` before trusting pooled numbers.

## The tables

Below the charts:

- **Errors at t**: labeled answers on the wrong side of the threshold, the most confident mistakes first.
- **Near threshold (±0.10)**: answers whose `p` is within 0.1 of `t`, closest first. These flip when `t` moves a little.
- **All**: every answer with a `p`.

Click a row to open the call: run, item, model as resolved by the server, backend, time, latency, status,
tags, the answer, the question as sent, the state, every answer in the call, and the raw request and
response. Escape closes it.

## Sharing a view

Everything above lives in the page address, so the address always reproduces the current view.
*Copy link* in the top bar copies it. The parameters are listed in [Links and CLI](reference.md).
