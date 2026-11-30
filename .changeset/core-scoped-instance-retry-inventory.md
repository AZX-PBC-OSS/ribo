---
"@azx/ribo-core": minor
---

`scopedInstanceExtractor` takes an opt-in `retryInventory` flag that raises the inventory phase's retries to the fill calls' budget — one malformed or transient roster reply no longer fails the whole case (the per-group anchor's rule, ADR 0052, now available to the preset's own callers). The default stays one-shot: callers that pass nothing keep today's behaviour byte for byte.
