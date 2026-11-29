---
"@azx/ribo-core": minor
---

Per-group extraction can anchor a partitioned collection group on an inventory:
the new opt-in `perGroupPlan`/`perGroupExtractor` option `anchorInventory` (the
T1 schema-driven `schemaInventory(…).inventory` composes directly) replaces a
collection group split across same-key pieces with one sub-extractor — one
inventory call interpreted for that group, then a batched fill over its pieces,
every element keyed by its roster id — so the pieces can never disagree on rows,
the failure a trial surfaced as per-group merge parse errors. The anchor's
inventory attempt is retried under the fill calls' budget, and `schemaInventory`'s
roster schema no longer rejects a later candidate whose `distinguishedBy` is
empty. Without the option, behaviour is unchanged except that a legacy merge of
same-key pieces with different row counts fails with a message naming that cause
and the option (ADR 0052).
