# Architecture Decision Records

A decision with consequences, one per file, written when it is made and never rewritten
afterwards. If a later decision reverses this one, that is a **new** ADR, and this one is marked
`Superseded by NNNN` — the record of what we believed and why stays intact, because the reasoning
is the point. One exception: an ADR for a decision that has not shipped in a released version is
rewritten in place, because there is no history to preserve yet.

## What belongs here, and what does not

| Goes here                                                                          | Goes elsewhere                                                                                  |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A decision a future reader could plausibly reverse without knowing why it was made | Narrative designs — `docs/roadmap/design/*-design.md`                                           |
| A rejected alternative that will look attractive again                             | How to use a thing — `docs/guide/`                                                              |
| A constraint accepted on purpose, with its cost                                    | Implementation plans — **not committed**; they are scaffolding, stale the moment the code lands |

An ADR is short by construction. If the reasoning needs a rejected-alternative tour, an invariant
argued across three layers, or a "what this cost, stated plainly" section, that is a design doc,
and the ADR cites it rather than swallowing it.

## Format

```
# NNNN. Imperative title naming the decision

Status: Accepted | Superseded by NNNN
Date: YYYY-MM-DD

## Context
The forces. What was true that made this a decision rather than an obvious step.

## Decision
What we chose, in the active voice.

## Consequences
What this buys, and what it costs. The cost half is not optional.
```

Numbers are allocated in order and never reused. Status changes are the only edit an accepted ADR
receives.

## Records

| #                                                                                                        | Decision                                                                                       | Status   |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------- |
| [0001](./0001-consensus-arbiter-returns-an-index.md)                                                     | The consensus arbiter returns an index, not an envelope                                        | Accepted |
| [0002](./0002-judging-verdicts-terminal-vs-transient.md)                                                 | A judging verdict's error class follows who failed, not how badly                              | Accepted |
| [0003](./0003-judging-combinators-refuse-row-provenance.md)                                              | Judging combinators refuse row and none provenance at construction                             | Accepted |
| [0004](./0004-judging-wrappers-emit-no-progress-units.md)                                                | A wrapper that delegates and judges emits no progress units                                    | Accepted |
| [0005](./0005-cache-key-covers-the-whole-prompt.md)                                                      | An extraction cache key covers the whole prompt, and a hit reports zero calls                  | Accepted |
| [0006](./0006-budget-is-a-detector-not-a-governor.md)                                                    | The budget combinator detects overspend; it does not prevent it                                | Accepted |
| [0007](./0007-consensus-first-survivor-is-structurally-authoritative.md)                                 | Consensus takes its structure from the first survivor and drops what only others produced      | Accepted |
| [0008](./0008-a-phase-dependency-is-a-phase-id.md)                                                       | A phase dependency is a phase id, not a note key                                               | Accepted |
| [0009](./0009-group-scoping-is-unsound-under-a-required-key-schema.md)                                   | Group scoping is unsound under a required-key schema                                           | Accepted |
| [0010](./0010-phases-and-the-chat-seam-belong-in-core.md)                                                | The chat seam and the transport-agnostic phases belong in core                                 | Accepted |
| [0011](./0011-the-agentic-layer-waits-for-a-vocabulary-worth-planning-over.md)                           | The agentic layer waits for a vocabulary worth planning over                                   | Accepted |
| [0012](./0012-a-callers-ask-rides-a-phase-at-the-callers-own-type.md)                                    | A caller's ask rides a phase at the caller's own type                                          | Accepted |
| [0013](./0013-a-leaf-that-cannot-fit-any-piece-fails-the-split.md)                                       | A leaf that cannot fit any piece fails the split at construction                               | Accepted |
| [0014](./0014-the-schema-entry-point-composes-the-presets.md)                                            | The schema entry point composes the presets; it does not widen `perGroupExtractor`             | Accepted |
| [0015](./0015-the-library-carries-no-provider-byte-cap.md)                                               | The library carries no provider byte cap                                                       | Accepted |
| [0016](./0016-shape-proposer-one-shot-with-repair.md)                                                    | The shape-operation proposer is one-shot with one repair attempt, not a multi-turn move loop   | Accepted |
| [0017](./0017-duplicate-protection-is-the-receipt-not-the-key.md)                                        | Duplicate protection is the write receipt, not the idempotency key                             | Accepted |
| [0018](./0018-write-returns-a-receipt-and-core-never-parses-it.md)                                       | `write` returns a receipt, core never parses it, and one call carries one group                | Accepted |
| [0019](./0019-a-probes-finding-and-its-code-have-different-homes.md)                                     | A probe's finding and its code have different homes                                            | Accepted |
| [0020](./0020-a-packages-second-segment-names-an-implementation.md)                                      | A package's second segment names an implementation, never a vendor                             | Accepted |
| [0021](./0021-corroboration-is-a-judging-combinator-not-a-review-flag.md)                                | Corroboration is a judging combinator, not a review flag                                       | Accepted |
| [0022](./0022-the-shape-vocabulary-gains-nest.md)                                                        | The shape vocabulary gains `nest`, an operation that creates the group                         | Accepted |
| [0023](./0023-the-empty-group-key-means-unwrapped-not-whole.md)                                          | The empty group key means unwrapped, not whole                                                 | Accepted |
| [0024](./0024-the-shape-applier-collects-refusals-and-applies-partially.md)                              | The shape applier collects every refusal and applies the surviving operations                  | Accepted |
| [0025](./0025-a-roster-candidates-absent-span-is-an-empty-string.md)                                     | A roster candidate's absent span is an empty string, not null                                  | Accepted |
| [0026](./0026-a-skip-is-reported-per-item-on-the-result.md)                                              | A skip is reported per item, on the result                                                     | Accepted |
| [0027](./0027-seeding-makes-selection-a-narrowing.md)                                                    | Seeding makes selection a narrowing                                                            | Accepted |
| [0028](./0028-transport-agnostic-extraction-lives-in-core-not-a-sibling-package.md)                      | Transport-agnostic extraction lives in core, not a sibling package                             | Accepted |
| [0029](./0029-the-skip-report-crosses-the-session-seam.md)                                               | The skip report crosses the session seam as a session field and a tree flag, not a group state | Accepted |
| [0030](./0030-field-descriptions-move-to-the-prompt-on-request.md)                                       | Field descriptions move to the prompt on request, and ribo does the strip                      | Accepted |
| [0031](./0031-a-write-that-lands-its-record-then-fails-carries-the-receipt.md)                           | A write that lands its record and then fails carries the receipt                               | Accepted |
| [0032](./0032-a-repair-resumes-from-committed-operations.md)                                             | A repair resumes from committed operations instead of re-proposing the set                     | Accepted |
| [0034](./0034-a-group-splits-for-extraction-by-partition-not-by-carving.md)                              | A group splits for extraction by partition, not by carving new groups                          | Accepted |
| [0035](./0035-collection-fill-can-batch-instances-keyed-by-roster-id.md)                                 | Collection fill can batch instances, keyed by roster id                                        | Accepted |
| [0036](./0036-a-shape-plan-lays-the-review-tree-out-by-sections.md)                                      | A shape plan lays the review tree out by sections                                              | Accepted |
| [0037](./0037-the-cli-ships-as-azx-ribo-cli-a-single-file-node-bundle.md)                                | The CLI ships as `@azx/ribo-cli`, one single-file Node bundle                                  | Accepted |
| [0038](./0038-inspect-takes-json-schema-in-openapi-3-0-form-and-nothing-else.md)                         | The inspect command takes JSON Schema in OpenAPI 3.0 form, and nothing else                    | Accepted |
| [0039](./0039-the-snugg-adapter-generates-its-json-schema-document-in-its-own-build.md)                  | The Snugg adapter generates its JSON Schema document in its own build                          | Accepted |
| [0040](./0040-the-presence-narrowed-fill-honours-the-same-split-caps-as-per-group.md)                    | The presence-narrowed fill honours the same split caps as per-group                            | Accepted |
| [0041](./0041-eval-run-record-keys-freshness-on-backend-model-settings-fingerprint.md)                   | The eval run record keys freshness on backend, model, settings, fingerprint                    | Accepted |
| [0042](./0042-join-corpus-case-inputs-with-the-core-combiner.md)                                         | A corpus case reads several input files, joined by the core combiner                           | Accepted |
| [0043](./0043-a-schema-plan-is-a-reviewed-core-owned-partition.md)                                       | A schema plan is a reviewed core-owned partition                                               | Accepted |
| [0044](./0044-planned-eval-freshness-includes-the-semantic-plan.md)                                      | Planned eval freshness includes the semantic plan                                              | Accepted |
| [0045](./0045-schema-init-drafts-only-evidence-linked-declarations.md)                                   | Schema init drafts only evidence-linked declarations                                           | Accepted |
| [0046](./0046-schema-init-reads-a-cases-ordered-inputs.md)                                               | Schema init reads a case's ordered inputs                                                      | Accepted |
| [0047](./0047-a-bare-pdfs-capture-block-is-measured-and-ingestion-stamped.md)                            | A bare PDF's capture block is measured and ingestion-stamped                                   | Accepted |
| [0048](./0048-schema-init-reads-a-plain-folder-as-one-ordered-sample.md)                                 | Schema init reads a plain folder as one ordered sample                                         | Accepted |
| [0049](./0049-expectations-may-be-proposed-and-are-scored-only-once-reviewed.md)                         | Expectations may be proposed and are scored only once reviewed                                 | Accepted |
| [0050](./0050-rejecting-a-proposal-removes-the-entry-and-nothing-else.md)                                | Rejecting a proposal removes the entry and nothing else                                        | Accepted |
| [0051](./0051-core-owns-a-schema-driven-inventory-and-fill-instructions.md)                              | Core owns a schema-driven inventory and fill instructions                                      | Accepted |
| [0052](./0052-per-group-anchors-a-partitioned-collection-on-an-inventory.md)                             | Per-group anchors a partitioned collection on an inventory                                     | Accepted |
| [0053](./0053-eval-per-group-always-anchors-on-group-scoped-inventories.md)                              | Eval's per-group arm always anchors on group-scoped inventories                                | Accepted |
| [0054](./0054-eval-gains-a-per-row-strategy-that-inventories-every-list-first.md)                        | Eval gains a per-row strategy that inventories every list first                                | Accepted |
| [0055](./0055-a-collections-rows-align-once-shared-by-its-leaves.md)                                     | A collection's rows align once, shared by its leaves                                           | Accepted |
| [0056](./0056-a-no-match-text-search-confirms-a-proposed-absence.md)                                     | A no-match text search confirms a proposed absence                                             | Accepted |
| [0057](./0057-a-collections-items-description-is-the-shared-row-rule.md)                                 | A collection's items description is the shared row rule                                        | Accepted |
| [0058](./0058-a-date-compares-as-a-date-and-free-text-is-presence-only.md)                               | A date compares as a date and free text is judged on presence only                             | Accepted |
| [0059](./0059-schema-init-drafts-one-fact-per-leaf.md)                                                   | Schema init drafts one fact per leaf                                                           | Accepted |
| [0060](./0060-schema-init-drafts-in-a-flat-wire-format-and-the-cli-backends-pass-the-schema-natively.md) | Schema init drafts in a flat wire format, and the CLI backends pass the schema natively        | Accepted |
| [0061](./0061-oxlint-replaces-eslint.md)                                                                 | oxlint replaces ESLint                                                                         | Accepted |
