# 0055. A collection's rows align once, shared by its leaves

Status: Accepted
Date: 2026-12-02

## Context

Eval scored a collection leaf as one cell whose list had to match the expectation's
length and order exactly. A real trial showed what that costs: an extraction that began
with a whole-house total row and then matched every room exactly still failed every
`room_loads` leaf; extra indoor-unit rows failed equipment leaves whose outdoor rows were
right; and an expectation keyed by non-adjacent ordinals was compared positionally. One
extra, missing or reordered row failed every leaf of the collection, so the score could
not tell a near-perfect list from a wrong one.

## Decision

Each collection's rows align **once per collection**, and all of the collection's leaves
share the alignment:

- the expected rows are the instance ordinals the collection's leaves mention, in ordinal
  order — the union across the leaves, so the row set is a property of the collection, not
  of any one leaf;
- the produced rows are the run's own instances;
- the pairing maximises agreeing leaf values under the normalisation bridge, solved
  exactly by dynamic programming over the expected rows while the produced list is small,
  and by a deterministic greedy (best-agreeing pair first, ties by order) past that bound;
- ties break by order: earlier expected rows pair with earlier produced rows.

Each leaf then takes one verdict per row. A paired row is `correct` or `wrong` by the
existing per-element rule; an unpaired expected row is `missed` for each leaf asserting
it; an unpaired produced row is `hallucinated` for each leaf it fills; and an ordinal a
leaf's expectation does not mention judges that leaf not at all. Nested collections align
level by level, inside each aligned outer row. The totals and rates count the row
verdicts, so a collection contributes one judgement per leaf per row, never one
all-or-nothing cell.

Two shapes change with the semantics, and both contracts bump:

- the **run record** moves to contract version 2: a collection cell carries a `rows`
  member holding its per-row verdicts in the alignment's order (expected rows first, then
  extras), beside an aggregate `verdict` — correct when every row is correct, otherwise
  the most severe verdict present;
- the **compare report** moves to version 2 with it, because it embeds the cells.

`compare` refuses two records of different contract versions, naming both versions and
the fix — re-run the older arm's `ribo eval` — because row verdicts and whole-list
verdicts cannot line up as the same kind of measurement.

## Alternatives considered

- **Score each leaf's list independently** — each leaf aligns its own expected ordinals
  against the produced list. Rejected: the leaves of one collection describe the same
  rows, and per-leaf alignments could place the same produced row at different ordinals
  for different leaves, judging a run's row twice against expectations it did not
  jointly satisfy.
- **Keep one whole-list verdict and add a separate count.** Rejected: the totals would
  still say a near-perfect list failed, and a second, parallel count would drift from the
  verdicts it summarises.
- **Align by nearest-match heuristics only when lengths differ.** Rejected: a reordered
  list with the right length fails every leaf under positional comparison, which is the
  same failure this ADR exists to remove.

## Consequences

- The trial's failure modes read correctly: a leading total row costs one hallucinated
  row per filled leaf, not every leaf; reordered rows pair by agreement; a sparse
  expectation judges only the ordinals it mentions.
- Totals over collection-bearing corpora are not comparable across the version bump —
  that is what the compare refusal is for.
- The alignment is shared per collection, so adding a leaf to a schema cannot change how
  its collection's rows pair unless the leaf's own values change an agreement.
