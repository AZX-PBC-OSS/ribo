---
"@azx/ribo-core": minor
---

A collection's items description — the row rule on the array's element object — survives every
rebuild on the way to a chat call: the shape tree's derivation, `enveloped()`, `projectTarget`
(leaf-narrowed and singleton), every split partition path and the batched-fill response keep the
array's and the element's descriptions instead of dropping them. Under `fieldDescriptions:
"prompt"` the guidance block gains a collection-rows section rendering each described
collection's rule, while the wire schema stays stripped (ADR 0030's pairing, unchanged). The
schema-driven inventory prefers the element description for its per-group row lines, and the
presence phase's walked groups carry the row rule into the presence prompt. A new
`walkCollectionRows` barrel export lists every collection (nested included) with its row
description.
