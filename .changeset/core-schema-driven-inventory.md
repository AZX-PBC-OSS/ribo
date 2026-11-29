---
"@azx/ribo-core": minor
---

New `schemaInventory` builds a schema-driven inventory and fill instructions from an extraction
target alone, so instance-fill runs without a host adapter: a zod roster schema keyed by exactly
the target's collection groups (current/not-current candidates or the stated-empty form, empty
string for an absent span per ADR 0025), inventory instructions derived from each collection
group's description, and a plain-English `buildFillInstructions` naming the positive row, its
siblings and the excluded rows. `extractInventoryCall` is the roster-plus-usage form of
`extractInventory`, and the inventory phase (so `scopedInstanceExtractor` and `instanceLadder`)
now merges a reported `InventoryCall`'s real token usage into the run's totals — a bare-Roster
callback still reports one call and no tokens (ADR 0051).
