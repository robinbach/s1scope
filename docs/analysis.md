# The Analysis view

*Analysis* is the second tab above the charts of a question. It shows one question from more angles than the
Overview: how well `p` ranks answers, what each threshold costs, how sure the numbers are, how groups differ,
and how stable and fast the calls are. Every chart follows the threshold slider and the sidebar; *Split by*
draws one curve per group where a chart can hold several.

Throughout, a **positive** is an answer whose label is yes (yes/no questions) or a right choice (choice
questions), and an answer is **accepted** when `p ≥ t`. The confusion matrix and the ROC curve are explained in
[ROC curve and confusion matrix](dashboard.md#roc-curve-and-confusion-matrix); this guide builds on them.

Charts with a threshold on the x axis, and curves drawn point by point per threshold, move `t` when clicked.

## Which chart answers which question

| question | chart | needs |
| --- | --- | --- |
| Does `p` put positives first? | [PR curve](#pr-curve-and-auprc), [Gain and lift](#gain-and-lift), [Separation and KS](#separation-and-ks) | one group |
| If I accept fewer answers, how many errors are left? | [Risk–coverage](#risk-coverage) | one group |
| Which threshold should the app use? | [Scores at every threshold](#scores-at-every-threshold), [Cost curve](#cost-curve) | one group |
| Is a difference real or noise? | [Bootstrap intervals](#bootstrap-intervals) | one group; most useful with a split |
| Which group is better? | [Metrics per group](#metrics-per-group) | a split |
| Which options get mixed up? | [Choice confusion](#choice-confusion) | a choice question |
| Does the same input get the same answer? | [Stability](#stability) | items asked more than once |
| How fast are the calls? | [Latency](#latency) | `ms` in the log; no labels |

## PR curve and AUPRC

Precision (of the accepted, the share that are positive) against recall (of the positives, the share
accepted), one point per threshold. High thresholds sit on the left: few answers accepted, mostly right. Lowering
`t` moves right: more positives found, usually with more mistakes mixed in.

The dashed line is the **base rate**, the share of positives. A model that ranks at random has that precision at
every recall, so it is the baseline here, not 0.5. **AUPRC** (average precision) is the area under the curve:
the base rate for a random ranking, 1 for a perfect one.

Use it instead of the ROC curve when positives are rare. With 2% positives, ROC treats a false positive rate of
1% as nearly perfect, even though 1% of the negatives can outnumber all the positives. Precision counts those
false positives directly, so the PR curve drops where the ROC curve stays flat. Two versions with AUROC 0.999
can still differ clearly in AUPRC.

## Gain and lift

Sort the answers by `p`, highest first, and take them one by one. The **cumulative gain** curve shows the share
of all positives found after taking a given share of all answers. Picking at random finds positives at the base
rate, the dashed diagonal. A perfect ranking (dotted) finds every positive first and reaches 1 after taking just
the base rate of answers.

**Lift** is gain divided by the share taken: "the top 2% of answers by `p` hold 40 times more positives than a
random 2% would". It is the same information as the PR curve, phrased as "how much better than random".

## Separation and KS

Two cumulative distributions of `p`: for each `p` on the x axis, the share of negatives (and, separately, of
positives) with that `p` or lower. When the model separates the classes, the negative curve rises early (most
negatives have low `p`) and the positive curve rises late.

The **KS statistic** (Kolmogorov–Smirnov) is the largest vertical gap between the two curves, drawn as a thick
line. 0 means both classes get the same `p`; 1 means every negative is below every positive. The `p` where the
gap is largest is the threshold that maximizes TPR − FPR (also called Youden's J): the point of the ROC curve
furthest above the diagonal.

## Risk–coverage

**Coverage** is the share of answers accepted; **risk** is the share of the accepted that are wrong (1 −
precision). Moving `t` up trades coverage for lower risk. For choice questions it reads naturally: "if the app
only trusts choices with confidence above `t`, it acts on this share of the calls, and this share of those are
wrong". The dot is the current threshold.

A good model has a curve that stays near zero risk for a long stretch before it rises. A curve that is flat at
a high risk means confidence does not tell right from wrong.

## Scores at every threshold

Five single-number scores at every threshold:

| score | formula | reads |
| --- | --- | --- |
| precision | TP / (TP + FP) | of the accepted, share right |
| recall | TP / (TP + FN) | of the positives, share accepted |
| accuracy | (TP + TN) / all | share on the right side of `t` |
| F1 | 2·TP / (2·TP + FP + FN) | balance of precision and recall; ignores TN |
| MCC | (TP·TN − FP·FN) / √((TP+FP)(TP+FN)(TN+FP)(TN+FN)) | correlation between decision and label: 1 perfect, 0 chance, −1 always wrong |

Accuracy is misleading on unbalanced questions: with 2% positives, accepting nothing scores 98%. F1 and MCC do
not reward that, which is why they are drawn thicker. The open dot is the threshold with the highest F1;
*use it* moves `t` there. F1 treats a false accept and a false reject as equally bad; when they are not, use the
cost curve.

## Cost curve

Give each kind of error a cost: a false accept (or trusting a wrong choice) and a false reject (or doubting a
right one). The curve is the expected cost per answer at every threshold, and the open dot its minimum. Only the
ratio of the two costs matters: 1 and 5 gives the same best threshold as 2 and 10.

Try a few ratios to see how far the best threshold moves. If the dot barely moves between 1:1 and 1:10, the
choice of `t` is robust; if it jumps, the threshold depends on a judgment about costs that should be made
explicitly. The costs are not part of the page link.

## Bootstrap intervals

A metric computed on a sample would come out differently on another sample. The **bootstrap** estimates by how
much: draw as many answers as there are, at random with replacement, recompute the metric, repeat 200 times
(fewer for large samples), and take the middle 95% of the results. The line is that interval, the dot the
value on the real data.

Read it as "with other samples like these, the metric would likely land in this range". A narrow interval means
the number is solid. A wide one, typical when there are few positives, means a small difference between two
groups or versions may be noise: if their intervals overlap a lot, do not conclude that one is better.

The resampling is seeded, so the same data always gives the same interval.

## Metrics per group

With *Split by* set, AUROC, AUPRC, and precision, recall and F1 at `t`, one bar per group. It shows at a glance
which tag value, run, model or version is weaker. Without a split there is nothing to compare, so the chart asks
for one. Check the intervals beside it before trusting a small gap.

## Choice confusion

For choice questions: each row is the expected option, each column the option chosen, and the color the share of
that row. The diagonal is right; outlined cells off the diagonal are mix-ups, with their count. A bright cell
far from the diagonal is a specific confusion worth reading the calls for, for example one room that is often
answered as another.

## Stability

When the same item is asked the same question more than once (in several runs, or repeated within one), its `p`
should not move much. For every such item the chart takes the standard deviation of its `p` values; the
histogram shows how many items have each spread. Items whose answers fall on both sides of `t` get a different
decision on different calls: they are counted and colored as *decision flips*.

The table lists the items with the widest spread; click one to open a call. Large spreads point at inputs where
the model is unsure, or at a nondeterministic setup.

## Latency

A histogram of the latency of each call (`ms` in the log), with p50, p95 and p99: half of the calls are faster
than p50, 95% faster than p95. With a split, groups overlap in different colors and the table lists each
group's percentiles. The slowest 0.5% are left out of the histogram so they do not squeeze it, but they count
in the table. Latency needs no labels.
