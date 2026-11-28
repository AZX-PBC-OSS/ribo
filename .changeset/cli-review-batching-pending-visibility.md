---
"@azx/ribo-cli": minor
---

`ribo corpus review`'s `--mark-absent` and `--reject` accept repeatable `--leaf`, applying every
named decision in one atomic write per case; one named leaf with no pending proposal refuses the
whole invocation with every bad leaf named and the file untouched. After any decision the command
reports to stderr how many pending cells remain in the decided case and across the corpus, and a
whole-case confirm that left entries pending names the commands that decide them and says pending
cells are excluded from every eval rate. `ribo eval`'s pending warning states the pending cell
count, the number of cases holding pending cells and the judged cell count, and says the rates
cover the reviewed cells only; after scoring, each arm prints one human-readable totals line to
stderr matching its stdout totals. The stdout JSON report and the run record format are unchanged.
