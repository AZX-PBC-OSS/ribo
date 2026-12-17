---
"@azx/ribo-core": minor
"@azx/ribo-ui-react": minor
"@azx/ribo-adapter-snuggpro": minor
"@azx/ribo-cli": minor
"@azx/ribo-extractor-ondevice": minor
"@azx/ribo-extractor-systemone": minor
---

**zod 4.4.3 → 4.6.7**, for a high-severity advisory (CVE-2023-54404) that affects every version before
4.6.6: validating a very large invalid array could exhaust memory. `@azx/ribo-ui-react` peers on zod,
so upgrade your own copy to 4.6.7 with it.

- The JSON Schema sent to the model now writes a nullable plain value as `type: ["string", "null"]`
  instead of an `anyOf`. The meaning is the same and the schema is smaller, but the request bytes
  change, so cached extractions keyed on the schema are recomputed.
- `classifyPhase` and `classifyWrappedPhase` read both forms.
- `ribo schema inspect` and the corpus loader refuse the new form by name, as they do the old one; both
  still take OpenAPI 3.0 documents, with `nullable: true`.
- Timestamps must include seconds. Ribo always writes them, but a hand-written `capturedAt` such as
  `2026-01-01T06:15Z` in a corpus case is now rejected.
