---
"@azx/ribo-cli": minor
---

`ribo schema init` now asks for one fact per leaf in both its initial and repair prompts: a value
that combines an identifier, a location, a quantity or a description is drafted as separate leaves
— for example an indoor unit's model number and the indoor unit's location — and `freeText` stays
reserved for answers that are genuinely prose. The authoring docs say the same for hand-edited
drafts ([ADR 0059](../docs/adr/0059-schema-init-drafts-one-fact-per-leaf.md)).
