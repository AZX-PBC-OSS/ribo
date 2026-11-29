# 0052. Per-group anchors a partitioned collection on an inventory

Status: Accepted
Date: 2026-10-05

## Context

A real trial run of `ribo eval --strategy per-group` failed most cases with
`groupedExtractor: merged response … did not match the schema`. The cause: the
nullable-union cap partitioned a collection group — a list of equipment rows —
across two calls sharing one key, and each call decided the row count itself.
One piece answered more rows than the other, and the merge
(`mergeGroupPieces`) recombines a collection's pieces element-wise by index —
index `i` in every piece is the same instance. Unequal counts failed the second
trust-boundary parse with a message about shape, not cause; equal counts in
different order would have misaligned every row silently.

ADR 0034's rule — partition pieces share the inventory's instance list — is
what prevents exactly this, but only the scoped-instance path (ADR 0035) had an
inventory. ADR 0051 gave core a schema-driven one; wiring it into the per-group
path was left as later work.

## Decision

**Per-group anchors a partitioned collection group on an inventory, opt-in.**
`perGroupPlan` takes an `anchorInventory` provider (the T1 schema-driven
`schemaInventory(…).inventory` composes directly). When supplied, every
collection group the split partitions across more than one piece is replaced —
at `groupedExtractor`'s per-key `Extractor` slot — by one sub-extractor
(`anchorGroupExtractor`): one inventory call interpreted for that group, then a
`batchedFillPhase` over the group's pieces, each reply element keyed by its
roster id. No piece decides the row count; the roster does, and the merge
places fields by id, never by arrival order. This is ADR 0034's shared-identity
rule applied to the per-group strategy.

Singletons, the unwrapped remainder and collections that fit in one piece are
untouched and make exactly the calls they made before.

**The sub-run is one entry in the grouped run's budget, with its own deadline
inside the caller's ceiling.** `groupedExtractor` derives its retry budget from
the entry count; the anchor's sub-run — one inventory call plus one call per
piece — counts as a single entry, so a caller sizes `perCallCeilingMs` for the
pieces' calls plus the inventory call. The sub-run narrows
`min(its stepTimeoutMs, the inherited deadline)`: it may finish sooner than the
grouped run allows, never later.

**The anchor's inventory attempt is retried.** The scoped-instance inventory
phase pins zero retries — its callers have always run it one-shot, unchanged
here. One malformed roster reply failing a whole case is a different bargain
when the pass exists to absorb model inconsistency, so the anchor raises the
phase's retry ceiling to the same budget the fill calls draw on.

**The roster schema drops the non-empty-`distinguishedBy` refine.** Two
options existed: relax it to a retryable problem, or drop it. Dropped — a
refine failure is already only as retryable as the caller's budget, and under
the scoped-instance one-shot default that is zero, so the refine turned one
model-missed span into a failed case. An empty `distinguishedBy` on a later
candidate now parses; the field remains on the wire (ADR 0025's empty-string
rule) and the instructions still ask for the discipline.

**Without the option, behaviour is unchanged — except the message.** A same-key
collection merge of pieces with different row counts now fails at the merge
itself with a `SchemaParseError` naming the counts, the index-wise cause, and
the option that prevents it. The type stays `SchemaParseError` — still
transient, still recognisable to an arbiter.

## Consequences

- **One extra serial call per partitioned collection.** Each anchored group's
  sub-run runs its inventory call before any fill can fan out. A schema with no
  partitioned collection pays nothing.
- **Piece prompts stay as they were.** The batched fill's request schema is the
  piece's leaf subset with a roster-id enum prepended; the split, the partition
  labels and the field-guidance modes are unchanged.
- **An override replaces the anchor wholesale.** `overrideGroups` maps
  per piece; an anchored key's entry is the anchor sub-extractor, so an
  override on that key swaps out the anchoring with it.
