---
"@azx/ribo-cli": minor
---

`ribo eval`'s per-group arm always anchors a partitioned collection group on the schema-driven inventory (ADR 0053): group-scoped, so each anchored group's inventory call lists only its own rows, with an instance cap whose excess refuses the case naming the cap and the row count. The spend estimate, the prompt measurement and `ribo schema inspect`'s per-group call count include one inventory call per partitioned collection group (multiplied by the retry budget like any other call) and the anchored calls' prompt sizes; the report's JSON contract is unchanged — only the per-group count's value changes, and a schema with no partitioned collection counts and runs exactly as before.
