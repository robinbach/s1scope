# Versions

The Versions page shows how each version of the service under test does on every question at once: the
overall numbers per version, a question-by-version matrix, and two versions side by side. Open it from the top
bar. Where the dashboard looks closely at one question, this page shows which versions and questions to look at.

## Picking versions

**What a version is.** By default a version is the service version a record names in its `source`: the
service and the commit it ran at (see [the log format](format.md#source)). Records without a source count as
`(unknown)`. The list above the versions can group by something else instead: `model`, `backend`, `run`, any
tag, or a part of the run name, given as a `/regular expression/` whose first capture group is the version
(`/(\d+\.\d+\.\d+)/` turns `matrix 0.0.79 2026-10-20` into `0.0.79`).

**The list.** Each version shows its service name and version number, the short commit and the commit date,
with answers and labeled answers on the right. Hover for the full hash, the commit message, the branch and the
runs in it. Versions are listed newest first by commit date, otherwise by name. Every version starts selected;
untick the ones you do not want.

**Filters.** The same filters as on the dashboard, over all questions: pick a feature (model, backend or a
tag) and tick the values to keep. Each value's count is taken among the selected versions after the other
filters. Two experiment variants run on one commit are one version; a `tag:variant` filter tells them apart.

**Questions.** The filter keeps questions whose id matches (text or `/regex/`). *Main questions* keeps only
the questions with the most labeled answers among the selected versions, so the overall numbers are not
moved by questions with a handful of samples.

## Overview

With several versions selected, the page shows two tables.

- **All questions, per version**: answers, labeled answers, questions, and four numbers over every question
  shown. Click a line to look at that version alone.
- **Per question and version**: one row per question, one column per version (the 12 newest selected), and an
  *All shown questions* row at the top. Each cell shows the metric picked above the tables and the number of
  labeled answers. Its color runs from orange (bad) to blue (good). Click a cell to open that question on the
  dashboard, filtered to that version.

With one version selected, the page shows its totals as tiles and a table of every question with accuracy,
precision, recall, Brier score and ECE, sortable by any column. Sorting by a metric puts the worst questions
first.

The metrics are those of the dashboard (see [Tiles](dashboard.md#tiles)). Each answer is judged at its own
logged threshold, or 0.5 when it has none:

| metric | meaning |
| --- | --- |
| Accuracy | share of labeled answers decided correctly: yes/no questions accept when the answer is yes; choice questions trust a confident right choice and doubt an unconfident wrong one |
| Right choice | choice questions only: share of answers that chose the expected option, whatever the confidence |
| Brier | mean (p − y)²; 0 is perfect. Shown as `Brier / baseline`, where the baseline is always answering the base rate, `π(1 − π)`; over several questions each question gets its own base rate, weighted by its labeled answers. In the question table its color is the skill, `1 − Brier / baseline`: orange at or below the baseline, blue near perfect |
| ECE | how far p is from how often it is right, averaged over ten bins of p |

## Comparing two versions

*Compare two* puts version A and version B side by side. By default B is the newest selected version and A
the one before it; ⇄ swaps them. The tiles show the metric over all questions shown in A and in B and the
change. The table lists every question with its labeled answers and the metric in A and B, worst change
first. A change shown in green is an improvement, orange a regression. Click a question to compare it sample
by sample on the dashboard (see [Comparing runs](compare.md)).
