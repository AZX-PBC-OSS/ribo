# 0053. Eval's per-group arm always anchors on group-scoped inventories

Status: Accepted
Date: 2026-11-29

## Context

ADR 0052 gave `perGroupExtractor` an opt-in `anchorInventory` provider that
replaces a partitioned collection group's piece list with one inventory call
plus id-keyed batched fills. The CLI's eval runner did not pass it: a real
trial's `ribo eval --strategy per-group` still failed the same cases the option
exists to prevent, because the flagless default never anchored.

Two wiring questions came with it. First, scope: the anchor's inventory
callback took only the transcript, so a provider built once over the whole
target made every anchored group's inventory call list the rows of every
collection in the schema — paid per anchored group, and sent to the model as
prompt the call does not need. Second, the bounds: the spend estimate, the
prompt measurement and `ribo schema inspect`'s per-group call count all read
the per-group plan's piece count, which no longer covers what an anchored run
actually calls.

## Decision

**The eval per-group arm always passes the anchor — group-scoped.**
`buildStrategy`'s per-group arm supplies `anchorInventory` unconditionally, its
callback keyed by the group: each anchored group's inventory call is built over
`schemaInventory({ target, chat, model, groups: [groupKey] })`, so the prompt
and the roster schema name only that group. A whole-schema roster would make
every anchored group pay for every other collection's rows.

**The instance cap is the CLI's, and it refuses.** The arm passes an instance
cap so a group whose inventory finds more current rows than the cap allows
refuses the case — core's own message names the cap and the count — rather
than truncating a list or fanning out unbounded fills. The cap is a constant in
the eval runner, not a setting: a run record's settings stay as they were, and
the run record contract is unchanged.

**The bounds read the anchored plan, not a re-derivation.** `perGroupPlan`
reports its anchored groups (key and piece count) and core owns the call-count
arithmetic (`perGroupCallCount`: one call per piece, plus one inventory call
per anchored group). `describeCalls` builds the plan with the same anchor
option the eval arm passes and reads the count off it — inspect's per-group
field keeps its name and type, only its value changes, so the JSON contract
version does not move; the docs describe the new value. The prompt measurement
walks the anchored groups too: the inventory prompt is measured off the schema
inventory's own fields, and the batched fills' prompts off the fill phase's own
plan over a synthetic roster sized at the instance cap — the real builders,
asked for their work. The batched fill keeps the piece count, so the bound
stays independent of document content.

## Consequences

- **Per-group eval cases with partitioned collections now score.** The
  4-rows-vs-2 merge failure a trial surfaced cannot recur under the anchor: no
  piece decides the count, and a piece that misses or repeats a roster id is
  retried against the same messages.
- **One more call per anchored group, bounded as before.** The inventory call
  multiplies through the retry budget like any other call, and schemas with no
  partitioned collection estimate and run exactly as they did.
- **The anchor provider contract grew the group key.** A host supplying its own
  `inventory` callback receives the anchored group's key and may ignore it; the
  whole-schema provider remains assignable, only no longer the shape the CLI
  ships.
