# 0051. Core owns a schema-driven inventory and fill instructions

Status: Accepted
Date: 2026-10-05

## Context

Instance-fill — tier 1 of the extraction ladder — needs two host-supplied pieces before it can
run: an `inventory` function returning the roster, and a `buildFillInstructions` callback
rendering the scope block. The only implementations lived in the Snugg Pro adapter, so a host
with no adapter (the CLI, a consumer trying the strategy on its own schema) could not offer
instance-fill at all and fell back to per-group. Per-group has no shared row list: when the
nullable-union cap partitions a collection group across two calls sharing one key, each call
decides the row count itself and the merge's index-wise zip misaligns or fails the parse —
the failure an eval run surfaced as most per-group cases erroring with "did not match the
schema". ADR 0034 already says partition pieces share the inventory's instance list; without a
generic inventory, only the adapter had one.

Separately, the inventory phase reported `{ calls: 1 }` with no token totals, because the
caller-supplied `inventory` function returns a roster, not a completion — so spend tracking
undercounted every scoped-instance run by the inventory call.

## Decision

**Core owns a schema-driven inventory and fill instructions.** `schemaInventory` takes an
extraction target and builds, from the target alone:

- a zod roster schema keyed by exactly the target's collection groups — per group, an array of
  candidates (with `mentionSpan`, `discriminator`, `distinguishedBy`, `eligibility`,
  `eligibilitySpan`) or the stated-empty form with its span. Absent spans are empty strings, per
  ADR 0025 — the roster sits at the structured-output route's depth ceiling, so no field is
  nullable;
- inventory instructions derived from each collection group's description (explicit option,
  then the group property's zod description, then the key), run through `extractInventoryCall`
  so the roster comes back wrapped with the call's real token usage;
- a `buildFillInstructions(groupKey, scope)` rendering plain English: the positive row by its
  discriminator, the sibling rows whose facts belong on their own records, and the excluded
  rows to record nowhere — including the singleton scope the fill phase hands it.

**Eligibility is a generic two-word vocabulary.** `current` — a row this document records in
this group — or `not-current` — mentioned but not recorded: an alternative, an option not
chosen, an item removed. Vendor taxonomies (Snugg Pro's decommissioned/proposed/off-property/
outside-scope) stay with the adapter; everything downstream of the roster only distinguishes
current from not.

**The inventory callback may report its usage.** `inventoryPhase` (and so
`scopedInstanceExtractor` and `instanceLadder`) accepts a callback returning a bare `Roster` —
reported as one call, no tokens, exactly as before — or an `InventoryCall` carrying the roster
and the usage actually spent, which the phase merges into the run's totals.
`extractInventoryCall` is the roster-plus-usage form of `extractInventory`.

## Non-goals

- No change to the per-group strategy, the CLI, or the Snugg adapter in this ticket; the
  adapter's host-supplied pieces behave identically and keep their vendor eligibility
  vocabulary.
- No partitioned-fill fix here. The generic inventory gives per-group a shared row list to
  draw on; wiring it into the per-group path is later work.
- No evaluation of the generic prompts against the real corpora. The eligibility vocabulary
  and instruction shape are unmeasured until a run says otherwise.
