---
"@azx/ribo-cli": minor
---

Eval scores a collection by row, not as one all-or-nothing list: each collection's rows
align once — expected ordinals paired with the run's instances to maximise agreeing leaf
values under the bridge, deterministically, ties broken by order — and every leaf of the
collection takes one verdict per row (`correct`, `wrong`, `missed`, `hallucinated`), with
nested collections aligning level by level. The totals and rates count these row verdicts,
so a leading total row or a reordered list no longer fails every leaf. The run record
contract bumps to version 2 (collection cells carry a `rows` member of per-row verdicts)
and the compare report to version 2 with it; `ribo compare` refuses two records of
different contract versions, naming the re-run fix, and its human difference lines show
matched, wrong, extra and missing row counts for collection cells.
