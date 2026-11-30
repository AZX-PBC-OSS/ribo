---
"@azx/ribo-cli": minor
---

`ribo eval` gains a fifth strategy, `--strategy per-row` (ADR 0054): one whole-schema inventory pass lists every collection's rows, then every collection group fills batched — one call per split piece covering every row, each reply element keyed by its row id — while singletons and loose leaves fill one call per piece as before. The spend estimate's per-row bound is one inventory call plus one call per split piece, times the retries, and `ribo schema inspect` reports that count (with its paired refusal reason) beside the other strategies' — report contract version 6, which also names the schema's collection groups, so the human render can point at per-row when the schema has lists to inventory. The schema-init eval handoff recommends per-row exactly when the drafted schema has collection groups.
