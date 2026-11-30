---
"@azx/ribo-cli": minor
---

Schema init's drafting prompt requires every collection's items description to define one row —
what makes a separate row, and what is excluded (totals, subtotals, summary lines, components of
another row). `ribo schema inspect` reports every collection with its row description in a new
always-present `collections` list, flagging a collection whose items have no description; the
report contract bumps to version 7. The docs gain a prompt-instructions section (the proposer
never sees them; row rules belong in the schema's items descriptions) and a good row-description
example.
