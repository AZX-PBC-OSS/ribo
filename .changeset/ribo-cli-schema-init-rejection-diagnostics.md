---
"@azx/ribo-cli": minor
---

`ribo schema init` keeps every rejected model reply when a run fails. A run whose every attempt
fails saves each rejected reply verbatim — the CLI backend's shape attempts and the semantic
repairs alike — outside the corpus folder: beside `--out`, or in a temp directory when there is
none, one file per attempt, and the failure message names the directory; nothing is written when
the draft succeeds, and no credential or environment value is ever saved. On a CLI backend, a
retry prompt for a reply that broke mid-JSON now also quotes a marked window of the previous reply
around the reported parse position, in addition to the beginning-only excerpt, so a break past the
excerpt — a malformed array element thousands of characters in — is visible to the repair.
