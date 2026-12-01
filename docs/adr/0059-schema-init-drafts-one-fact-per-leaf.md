# 0059. Schema init drafts one fact per leaf

Status: Accepted
Date: 2026-12-01

## Context

A real trial over HVAC quote cases, scored per row (ADR 0054), put the disagreement somewhere
readable — and one leaf held a disproportionate share of the wrong values:
`equipment.indoorUnitDescription`, drafted as "Model and location of the indoor unit paired with
the outdoor unit". The draft combined two facts in one field, so both sides formatted the
combination differently: extracted values read like `AC036DNZDCG/AA, Air Handler in Basement`,
while the expected values — drafted by a different model — carried the model only in some cases
and model plus location in others. A leaf that holds two facts cannot be scored reliably: there
is no single expected string for a free-form combination.

The tempting fix was ADR 0058's: mark the leaf `freeText` and judge it on presence. That would
have hidden real errors in the same leaf — the trial also caught several indoor units merged into
one row, a class of mistake presence-only scoring never sees.

## Decision

The init system prompt states that each leaf holds one fact: a value that combines an identifier,
a location, a quantity or a description becomes separate leaves — for example an indoor unit's
model number and the indoor unit's location. The repair prompt keeps the rule, since repair
rewrites under the same contract. `docs/cli/planning.md` says the same for authors hand-editing a
draft, with the same example.

`freeText` is not the answer for a combined leaf: it stays reserved for answers that are genuinely
prose, where wording varies and presence is the claim. A combination of facts is not prose — it is
a missing partition of the schema.

## Consequences

- Leaves that would have read "X and Y" now arrive as separate leaves, each with its own evidence
  quote, its own expected value and its own scored cell.
- Authors reviewing a draft must keep checking for combined leaves; the docs page names the
  pattern and the split, and the prompt reduces how often a draft arrives needing one.
- Prose answers — a finding, a remark — still belong in one leaf under `freeText`; the rule draws
  the line at combinations of facts, not at length.
