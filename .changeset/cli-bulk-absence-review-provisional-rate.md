---
"@azx/ribo-cli": minor
---

`ribo corpus review`'s whole-case `--confirm` also confirms a proposed absence when a fixed
mechanical search of the case's texts — the leaf's path segments and its schema description's
distinctive words, whole-word and case-insensitive — finds no line mentioning it; an absence
the search finds lines for stays pending. After the confirm, every entry still pending is
printed with its proposal and up to a few best-matching lines from the case's texts, each with
its capture and page, so the rest can be decided per leaf with `--mark-absent`, `--reject` or
`--confirm --leaf` in one bulk pass. The review contract bumps to version 2 (left-pending
entries carry the proposal and evidence lines). `ribo eval` prints, beside the reviewed rates,
a provisional accuracy over all that counts every pending proposal as accepted — labelled
provisional, persisted on the record as an optional `provisional` member, never replacing the
reviewed rates. The run record contract bumps to version 3 with it.
