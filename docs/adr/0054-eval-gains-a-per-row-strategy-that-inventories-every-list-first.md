# 0054 — Eval gains a per-row strategy that inventories every list first

Date: 2026-11-29

## Status

Accepted. Implements T4 of the anchor series; depends on ADR 0051 (the schema-driven
inventory), ADR 0052 (the per-group anchor) and ADR 0053 (the eval arm's always-on,
group-scoped anchor).

## Context

A real trial's `--strategy per-group` run failed on partitioned collections: the
nullable-union cap cut a list across two calls sharing one key, each call decided the
row count itself, and `mergeGroupPieces` recombines by index (ADR 0052). ADRs 0052 and
0053 fixed that for per-group by anchoring every **partitioned** collection group on one
inventory pass. But a user whose lists must not mix at all — several mechanical systems
_and_ several priced line items in one document — still had no CLI strategy that
inventories rows first for _every_ list: per-group anchors only the lists the split cuts
across, and an unpartitioned collection's single call still decides its own rows.

## Decision

`ribo eval --strategy per-row` is a fifth strategy id. It builds core's
`scopedInstanceExtractor` — the ADR 0051 preset — over the schema-driven inventory and
fill instructions, with three settings the eval arm fixes:

- **`fill: "batched"`** — every collection group fills as one call per split piece
  covering every current row, each reply element keyed by its roster id
  (ADR 0035), so a list's rows are placed by identity, never by arrival order.
- **`instanceCap: 40`** — the same ceiling the per-group anchor enforces; the refusal
  is core's own and names the cap and the count.
- **`retryInventory: true`** — a new opt-in on the scoped-instance preset that raises
  the inventory phase's retries to the fill calls' budget, the per-group anchor's rule
  (ADR 0052): one malformed roster reply must not fail the whole case. The default
  stays one-shot, byte-identical for the preset's existing callers.

Singletons and loose top-level leaves are not batched — the per-instance fill phase
handles them as it always has, one call per piece.

## Consequences

- `EvalStrategyId`, `EVAL_STRATEGY_IDS` and every per-strategy switch (build, spend
  bound, prompt measurement, group walk) gain an explicit arm; an unknown id is
  refused, never run or priced as another strategy. An exhaustive coverage test fails
  when a future strategy id is missing from any of them.
- The per-row call bound is **one inventory call plus one call per split piece**, read
  off `splitExtractionSchema` under the run's caps — the same split the extractor
  itself makes, never a CLI-side re-derivation. The inspect report's JSON contract
  bumps to **v6** for the new count (with its paired reason, per the v5 rule) and the
  schema's collection groups, which the human render's per-row guidance names. The
  eval run record's contract does not change: the strategies enum widens, and a
  per-row arm's identity key is distinct because its settings echo differs.
- The spend estimate and the per-call prompt bound cover the whole-schema inventory
  prompt and the cap-sized fill prompts, measured off the phases the run really builds.
- The schema-init eval handoff recommends per-row exactly when the drafted schema has
  collection groups; a flat draft still names single-shot.
