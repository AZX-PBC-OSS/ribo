---
"@azx/ribo-cli": patch
---

`ribo schema inspect`'s human-readable output stops reporting an unactionable granularity list over a JSON Schema document: when every group reports `"none"` — the document case, since a document cannot carry provenance envelopes — the granularity section prints one line saying provenance granularity does not apply to a JSON Schema document, that only the presence-narrowed eval strategy needs leaf granularity, and where the shipped docs explain it. A `"row"` entry, or a mix of granularities, is still listed group by group. The `--json` report and its contract version are unchanged.
