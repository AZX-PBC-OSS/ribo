# 0057. A collection's items description is the shared row rule

Status: Accepted
Date: 2026-12-02

## Context

Scoring by row (ADR 0055) made absences reviewable and stopped one wrong row from failing every
leaf of a collection — but many of the remaining wrong cells were disagreements about what a
row **is**: the proposer listed outdoor units while the extractor also listed indoor units, and
an extractor kept a whole-house total in a room list. The drafted schema said only "One
equipment unit included in the scope of work" — nothing about what makes a second row separate,
or what is excluded.

Two audiences could have carried the rule and one of them is a trap. The corpus manifest's
prompt instructions reach every **eval** strategy, but `corpus/propose-prompt.ts` does not send
them to the **proposer** — the proposer reads the schema document and the case text, never the
operator's prose. A row rule written only there makes the expected rows and the extracted rows
diverge by construction, and the score measures the divergence.

Meanwhile the descriptions a schema does carry were not safe either: every rebuild on the way to
a chat call — the shape tree's zod rebuild, `enveloped()`'s walk, projection, partitioning, the
batched-fill response — constructed fresh objects and dropped the array's and the element's
descriptions silently. A row rule written in the schema could vanish from the prompts the
strategies send.

## Decision

The **items description** — the description on a collection's element object — is the one
definition of a row, and every reader of the schema sees it:

- **Schema init** states the rule in its drafting prompt: every collection's items description
  defines one row, what makes a separate row, and what is excluded (totals, subtotals, summary
  lines, and components that belong to another row).
- **The derivation preserves it.** Object and array descriptions are captured in the shape tree,
  `enveloped()`, `projectTarget` (including singleton and leaf-narrowed projections), every
  split partition path, and the batched-fill response rebuild — and re-applied with
  `.describe()` on rebuild. Nothing between a drafted schema and a chat call drops a row rule.
- **Prompt mode carries it too.** Under `fieldDescriptions: "prompt"` the guidance block gains a
  row section listing each described collection and its rule, rendered by the same
  `field-guidance.ts` placement ADR 0030 chose for leaf guidance; the wire schema stays
  stripped. ADR 0030's pairing rule is unchanged: strip without emitting loses the rule, emit
  without stripping pays both budgets.
- **The inventory and presence prompts read it.** The schema-driven inventory's per-group lines
  prefer the element description over the array's own; the presence phase's walked groups carry
  the row rule into the synthetic presence prompt; the prompt-size mirror follows so the spend
  estimate prices what is really sent.
- **Inspect reports it.** The report's contract moves to version 7 with an always-present
  `collections` list — every collection, nested included, with its row description, `null`
  where the items description is missing. The human rendering shows each rule and flags the
  missing one, without changing exit codes: a missing row description is a finding the schema
  author fixes, not a failure.

## Alternatives considered

- **Put the row rule in the manifest's prompt instructions.** Rejected outright: the proposer
  never sees them, so the rule shapes one side of the comparison only.
- **Per-strategy row hints in eval settings.** Rejected: it redefines the row per strategy
  instead of once per schema, and the definitions drift exactly as the untracked prompt
  instructions did.
- **Accept the array's own description as the row rule.** Rejected: the array's description
  describes the list, not the row — and the proposer reads the schema document's
  `items.description`, so the element's is the only text both sides already agree to read.

## Consequences

- A drafted schema now states a row rule for every collection, and a schema author writing one
  by hand has a single place the whole pipeline reads.
- The inspect report's contract bumps to 7; consumers re-pin (the script and the scratch app's
  checks do so in this change).
- `schema init`'s drafting and repair prompts change, so its spend estimates and any captured
  prompt pin change with them.
